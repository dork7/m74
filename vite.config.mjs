import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import { isChatProvider } from "./src/chat-providers.ts";
import { defaultAdminPassword, openAuthStore, sessionIdleMs, temporaryPassword } from "./src/server/auth-store.mjs";
import { chatProviderAdapters } from "./src/server/chat-provider-adapters.mjs";
import { openDemoRuleStore } from "./src/server/demo-rule-store.mjs";
import * as localModels from "./src/server/ollama-local.mjs";
import { createResolutionService } from "./src/server/resolution-service.ts";
import { openResolutionStore } from "./src/server/resolution-store.mjs";
import { defaultRequestBodyLimit, inputLimits, maxExplainReferences, maxIssueLookups, requestBodyLimits } from "./src/limits.ts";
import { findEmiratesIds } from "./src/server/issue-text.ts";
import { createTammClient, loadEnvFile, readTammConfig, TammError, tammErrorMessages } from "./src/server/tamm-client.mjs";
import { createTriageService } from "./src/server/triage.ts";
import { syntheticProfiles } from "./src/workspace-demo.ts";

const localHostPattern = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/;
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function installLocalApi(server) {
  loadEnvFile(server.config.root);
  const tamm = createTammClient(readTammConfig());
  const dataDirectory = process.env.PORTAL_DATA_DIR ?? join(server.config.root, ".local-data");
  mkdirSync(dataDirectory, { recursive: true });
  const rules = openDemoRuleStore(join(dataDirectory, "demo-rules.sqlite"));
  let resolutionStore;
  let auth;
  try {
    resolutionStore = openResolutionStore(join(dataDirectory, "resolved-issues.sqlite"));
    auth = openAuthStore(join(dataDirectory, "portal-users.sqlite"));
  } catch (error) {
    rules.close();
    resolutionStore?.close();
    throw error;
  }
  const reply = createTriageService(rules, chatProviderAdapters);
  const personLabel = (username) => {
    if (username === "csv-import") return "CSV import";
    const person = auth.user(username);
    return person ? `${person.displayName} (${person.username})` : username;
  };
  const resolutions = createResolutionService(resolutionStore, localModels, personLabel);

  auth.purgeExpiredSessions();
  const logger = server.config.logger ?? console;
  const ready = auth.ensureDefaultAdmin(process.env.PORTAL_ADMIN_PASSWORD).then((password) => {
    if (!password) return;
    logger.warn(password === defaultAdminPassword
      ? `\n  Portal: created the Admin account with the default password "${defaultAdminPassword}".\n  Change it from the header (Change password) before anyone else can reach this machine.\n`
      : "\n  Portal: created the Admin account with the password from PORTAL_ADMIN_PASSWORD. Change it after signing in.\n");
  });

  // Close the stores only after startup work (creating the default Admin) has finished, so a
  // server that stops during startup can't write to a closed database.
  server.httpServer?.once("close", () => {
    void ready.catch(() => undefined).finally(() => {
      for (const store of [rules, resolutionStore, auth]) store.close();
    });
  });

  const protectedRoutes = new Set(["/api/resolutions", "/api/users", "/api/permits"]);

  server.middlewares.use((request, response, next) => {
    if (request.url === "/api/auth") {
      return void ready.then(() => handleAuth(request, response, auth));
    }
    let user;
    if (protectedRoutes.has(request.url)) {
      user = auth.sessionUser(readSessionCookie(request));
      if (!user) return sendJson(response, 401, { error: "Sign in to use Agent workspace." });
      if (user.mustChangePassword) return sendJson(response, 403, { error: "Choose a new password before continuing." });
      if (request.url === "/api/users" && user.role !== "admin") return sendJson(response, 403, { error: "Only admins can manage users." });
    }

    if (request.url === "/api/users") {
      if (request.method === "GET") return handleRead(request, response, () => ({ users: auth.list() }), "Users unavailable");
      void handleRequest(request, response, "GET, POST", (payload) => handleUsers(response, payload, auth, user));
    } else if (request.url === "/api/chat") {
      void handleRequest(request, response, "POST", (payload) => handleChat(response, payload, reply));
    } else if (request.url === "/api/permits") {
      void handleRequest(request, response, "POST", (payload) => handlePermits(response, payload, tamm));
    } else if (request.url === "/api/resolutions") {
      if (request.method === "GET") {
        return handleRead(request, response, resolutions.list, "Resolved issues unavailable");
      }
      void handleRequest(request, response, "GET, POST", (payload) => handleResolution(response, payload, resolutions, user.username));
    } else {
      next();
    }
  });
  return { ready };
}

const sessionCookie = "portal_session";

function readSessionCookie(request) {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === sessionCookie) return value.join("=");
  }
  return undefined;
}

function sessionCookieHeader(token) {
  return token
    ? `${sessionCookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionIdleMs / 1000)}`
    : `${sessionCookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

async function handleAuth(request, response, auth) {
  if (request.method === "GET") {
    return handleRead(request, response, () => ({ user: auth.sessionUser(readSessionCookie(request)) ?? null }), "Sign-in unavailable");
  }
  return handleRequest(request, response, "GET, POST", async (payload) => {
    const token = readSessionCookie(request);
    const { action } = payload ?? {};
    if (action === "signIn") {
      const result = await auth.signIn(payload.username, payload.password);
      if (result.error === "locked") return sendJson(response, 429, { error: "Too many failed attempts. Wait a minute and try again." });
      if (result.error) return sendJson(response, 401, { error: "Incorrect username or password." });
      auth.signOut(token);
      return sendJson(response, 200, { user: result.user }, { "Set-Cookie": sessionCookieHeader(result.token) });
    }
    if (action === "signOut") {
      auth.signOut(token);
      return sendJson(response, 200, { user: null }, { "Set-Cookie": sessionCookieHeader(null) });
    }
    if (action === "changePassword") {
      const user = auth.sessionUser(token);
      if (!user) return sendJson(response, 401, { error: "Sign in again to change your password." });
      const result = await auth.changePassword(user.username, payload.currentPassword, payload.newPassword, token);
      return result.error ? sendJson(response, 400, { error: result.error }) : sendJson(response, 200, { user: result.user });
    }
    return sendJson(response, 400, { error: "Invalid sign-in action" });
  });
}

async function handleUsers(response, payload, auth, admin) {
  const { action, username } = payload ?? {};
  const self = typeof username === "string" && username.toLowerCase() === admin.username.toLowerCase();
  let result;
  if (action === "create") {
    // A blank password means "generate one"; either way the user must change it at first sign-in.
    const temporary = payload.password ? null : temporaryPassword();
    result = await auth.createUser({
      username: payload.username, displayName: payload.displayName, role: payload.role, password: temporary ?? payload.password,
    }, admin.username);
    if (!result.error) return sendJson(response, 201, { user: result.user, temporaryPassword: temporary });
  } else if (action === "resetPassword") {
    result = await auth.resetPassword(username);
    if (!result.error) return sendJson(response, 200, { user: result.user, temporaryPassword: result.password });
  } else if (action === "setDisabled") {
    result = self && payload.disabled ? { error: "You can't disable your own account." } : auth.setDisabled(username, Boolean(payload.disabled));
  } else if (action === "setRole") {
    result = self ? { error: "You can't change your own role." } : auth.setRole(username, payload.role);
  } else {
    return sendJson(response, 400, { error: "Invalid user action" });
  }
  return result.error ? sendJson(response, 400, { error: result.error }) : sendJson(response, 200, result.user);
}

function handleRead(request, response, read, error) {
  if (!localHostPattern.test(request.headers.host ?? "")) {
    return sendJson(response, 403, { error: "Use the local portal" });
  }
  try {
    return sendJson(response, 200, read());
  } catch {
    return sendJson(response, 500, { error });
  }
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function handleRequest(request, response, allowedMethods, handlePayload) {
  if (request.method !== "POST") {
    response.setHeader("Allow", allowedMethods);
    return sendJson(response, 405, { error: "Use POST" });
  }
  const host = request.headers.host;
  if (!host || !localHostPattern.test(host) || request.headers.origin !== `http://${host}`) {
    return sendJson(response, 403, { error: "Use the local portal" });
  }
  if (request.headers["content-type"] !== "application/json") {
    return sendJson(response, 415, { error: "Send JSON" });
  }

  let payload;
  try {
    let body = "";
    const maxLength = requestBodyLimits[request.url] ?? defaultRequestBodyLimit;
    request.setEncoding("utf8");
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      body += chunk;
      if (body.length > maxLength) {
        request.resume();
        return sendJson(response, 413, { error: "Message too long" });
      }
    }
    payload = JSON.parse(body);
  } catch {
    return sendJson(response, 400, { error: "Invalid JSON" });
  }

  try {
    await handlePayload(payload);
  } catch {
    return sendJson(response, 500, { error: "Demo request unavailable" });
  }
}

async function handleChat(response, payload, reply) {
  const { message, sessionId, profileId, provider } = payload ?? {};
  if (typeof message !== "string" || !message.trim() || message.length > inputLimits.chatMessage ||
      typeof sessionId !== "string" || !sessionIdPattern.test(sessionId) ||
      (profileId !== undefined && !syntheticProfiles.some(({ id }) => id === profileId)) ||
      (provider !== undefined && !isChatProvider(provider))) {
    return sendJson(response, 400, { error: "Invalid chat request" });
  }

  const result = await reply(message, sessionId, profileId, provider);
  return sendJson(response, 200, result);
}


/** Permit lookup through the TAMM/ZHO wrapper. Results go to the signed-in agent only and are never stored or logged. */
async function handlePermits(response, payload, tamm) {
  if (payload?.action === "lookupIssue") {
    // Emirates IDs pasted into a customer issue: look each one up (up to three). The IDs and results
    // go back to the signed-in agent only; the issue text itself is masked wherever it is stored or searched.
    const issue = boundedText(payload.issue, inputLimits.issue);
    if (!issue) return sendJson(response, 400, { error: `Paste the customer issue (up to ${inputLimits.issue.toLocaleString("en")} characters).` });
    const ids = findEmiratesIds(issue);
    if (ids.length && !tamm.configured) {
      return sendJson(response, 503, { error: tammErrorMessages["not-configured"], code: "not-configured" });
    }
    const lookups = await Promise.all(ids.slice(0, maxIssueLookups).map((emiratesId) => tamm.lookup(emiratesId, {
      attachments: payload.attachments !== false,
    }).then((result) => ({ emiratesId, result }), (error) => {
      const code = error instanceof TammError ? error.code : "upstream-error";
      return { emiratesId, code, error: tammErrorMessages[code] };
    })));
    return sendJson(response, 200, { found: ids.length, lookups });
  }
  if (payload?.action !== "lookup") return sendJson(response, 400, { error: "Invalid permit action" });
  try {
    const result = await tamm.lookup(payload.emiratesId, { attachments: payload.attachments !== false });
    return sendJson(response, 200, result);
  } catch (error) {
    const code = error instanceof TammError ? error.code : "upstream-error";
    const status = { "invalid-emirates-id": 400, "not-configured": 503, "not-found": 404, timeout: 504 }[code] ?? 502;
    return sendJson(response, status, { error: tammErrorMessages[code], code });
  }
}

function boundedText(value, limit, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) return null;
  return typeof value === "string" && value.trim() && value.length <= limit ? value.trim() : undefined;
}

async function handleResolution(response, payload, resolutions, by) {
  const { action } = payload ?? {};
  if (action === "deactivate") {
    const { id } = payload;
    if (typeof id !== "string" || !/^RES-[0-9]{4,}$/.test(id)) return sendJson(response, 400, { error: "Invalid resolution ID" });
    return resolutions.deactivate(id, by)
      ? sendJson(response, 200, { id })
      : sendJson(response, 404, { error: "Resolved issue unavailable or already inactive" });
  }
  if (action === "edit") {
    const { id } = payload;
    const resolution = boundedText(payload.resolution, inputLimits.resolution);
    if (typeof id !== "string" || !/^RES-[0-9]{4,}$/.test(id)) return sendJson(response, 400, { error: "Invalid resolution ID" });
    if (!resolution) return sendJson(response, 400, { error: `Enter the resolution (up to ${inputLimits.resolution.toLocaleString("en")} characters).` });
    const edited = await resolutions.editResolution(id, resolution, by);
    return edited
      ? sendJson(response, 200, edited)
      : sendJson(response, 404, { error: "Resolved issue unavailable or inactive. Reload to see the current list." });
  }
  const issue = boundedText(payload?.issue, inputLimits.issue);
  if (!issue) {
    return sendJson(response, 400, { error: `Paste the customer issue (up to ${inputLimits.issue.toLocaleString("en")} characters).` });
  }

  if (action === "find" || action === "add") {
    const service = boundedText(payload.service, inputLimits.service, true);
    if (service === undefined) return sendJson(response, 400, { error: `Enter a service name of up to ${inputLimits.service} characters.` });
    if (action === "find") return sendJson(response, 200, await resolutions.find(issue, service ?? undefined));

    const resolution = boundedText(payload.resolution, inputLimits.resolution);
    const sourceCase = boundedText(payload.sourceCase, inputLimits.caseNumber, true);
    if (!resolution) return sendJson(response, 400, { error: `Enter the resolution (up to ${inputLimits.resolution.toLocaleString("en")} characters).` });
    if (sourceCase === undefined || (sourceCase && !/^[A-Za-z]{2,4}[0-9]{6,}$/.test(sourceCase))) {
      return sendJson(response, 400, { error: "Enter a case number such as CD0878112, or leave it blank." });
    }
    return sendJson(response, 201, await resolutions.add({
      issue, resolution, service: service ?? undefined, sourceCase: sourceCase ?? undefined,
    }, by));
  }

  if (action === "explain") {
    const { referenceIds } = payload;
    if (!Array.isArray(referenceIds) || !referenceIds.length || referenceIds.length > maxExplainReferences ||
        !referenceIds.every((id) => typeof id === "string" && /^RES-[0-9]{4,}$/.test(id))) {
      return sendJson(response, 400, { error: "Invalid references" });
    }
    try {
      return sendJson(response, 200, await resolutions.explain(issue, referenceIds));
    } catch {
      return sendJson(response, 503, { error: "The local AI summary is unavailable. The references and evidence above still apply." });
    }
  }

  return sendJson(response, 400, { error: "Invalid resolution action" });
}

export default defineConfig({
  server: {
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**", "**/.local-data/**"],
    },
    watch: { ignored: "**/.local-data/**" },
  },
  plugins: [{
    name: "local-demo-api",
    // Vitest loads this config too; tests call installLocalApi with their own temporary data directory.
    // Return nothing: Vite treats a value returned from these hooks as a post-middleware function.
    configureServer(server) {
      if (!process.env.VITEST) installLocalApi(server);
    },
    configurePreviewServer(server) {
      if (!process.env.VITEST) installLocalApi(server);
    },
  }],
});
