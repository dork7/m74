import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import { isChatProvider } from "./src/chat-providers.ts";
import { defaultAdminPassword, openAuthStore, sessionIdleMs, temporaryPassword } from "./src/server/auth-store.mjs";
import { chatProviderAdapters } from "./src/server/chat-provider-adapters.mjs";
import { openDemoRuleStore } from "./src/server/demo-rule-store.mjs";
import * as localModels from "./src/server/ollama-local.mjs";
import { createIdentifyService } from "./src/server/identify-service.ts";
import { createResolutionService } from "./src/server/resolution-service.ts";
import { openResolutionStore } from "./src/server/resolution-store.mjs";
import { openSourceResolutionStore } from "./src/server/source-resolution-store.mjs";
import { previewResolutions } from "./src/server/resolution-import.ts";
import { withSearchTerms } from "./src/server/text-scoring.ts";
import { defaultRequestBodyLimit, inputLimits, maxExplainReferences, maxIssueLookups, requestBodyLimits } from "./src/limits.ts";
import { confirmApplicationIds, findApplicationIds, findEmiratesIds, findPlateQueries, maskIdentifiers } from "./src/server/issue-text.ts";
import { createTammClient, loadEnvFile, readTammConfig, TammError, tammErrorMessages } from "./src/server/tamm-client.mjs";
import { createTriageService } from "./src/server/triage.ts";
import { syntheticProfiles } from "./src/workspace-demo.ts";

const localHostPattern = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/;
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Opens every SQLite store, closing the ones already open if a later one fails. */
function openStores(dataDirectory) {
  const opened = [];
  try {
    const rules = openDemoRuleStore(join(dataDirectory, "demo-rules.sqlite"));
    opened.push(rules);
    const resolutionStore = openResolutionStore(join(dataDirectory, "resolved-issues.sqlite"));
    opened.push(resolutionStore);
    const auth = openAuthStore(join(dataDirectory, "portal-users.sqlite"));
    opened.push(auth);
    const sourceResolutionStore = openSourceResolutionStore(join(dataDirectory, "source-resolutions.sqlite"));
    opened.push(sourceResolutionStore);
    return { rules, resolutionStore, auth, sourceResolutionStore, all: opened };
  } catch (error) {
    for (const store of opened) store.close();
    throw error;
  }
}

function createDefaultAdmin(auth, logger) {
  return auth.ensureDefaultAdmin(process.env.PORTAL_ADMIN_PASSWORD).then((password) => {
    if (!password) return;
    logger.warn(password === defaultAdminPassword
      ? `\n  Portal: created the Admin account with the default password "${defaultAdminPassword}".\n  Change it from the header (Change password) before anyone else can reach this machine.\n`
      : "\n  Portal: created the Admin account with the password from PORTAL_ADMIN_PASSWORD. Change it after signing in.\n");
  });
}

const protectedRoutes = new Set(["/api/resolutions", "/api/users", "/api/permits", "/api/identify", "/api/source-resolutions"]);

/** The signed-in user allowed to call a protected route, or the error response to send instead. */
function authorize(request, auth) {
  const user = auth.sessionUser(readSessionCookie(request));
  if (!user) return { status: 401, error: "Sign in to use Agent workspace." };
  if (user.mustChangePassword) return { status: 403, error: "Choose a new password before continuing." };
  if (request.url === "/api/users" && user.role !== "admin") return { status: 403, error: "Only admins can manage users." };
  return { user };
}

export function installLocalApi(server) {
  loadEnvFile(server.config.root);
  const dataDirectory = process.env.PORTAL_DATA_DIR ?? join(server.config.root, ".local-data");
  mkdirSync(dataDirectory, { recursive: true });
  const stores = openStores(dataDirectory);
  const { auth } = stores;
  const personLabel = (username) => {
    if (username === "csv-import") return "CSV import";
    const person = auth.user(username);
    return person ? `${person.displayName} (${person.username})` : username;
  };
  const searchModels = withSearchTerms(localModels);
  const services = {
    auth,
    tamm: createTammClient(readTammConfig()),
    reply: createTriageService(stores.rules, chatProviderAdapters),
    resolutions: createResolutionService(stores.resolutionStore, searchModels, personLabel),
    identify: createIdentifyService(stores.sourceResolutionStore, searchModels),
    sourceResolutions: stores.sourceResolutionStore,
    personLabel,
  };

  auth.purgeExpiredSessions();
  const ready = createDefaultAdmin(auth, server.config.logger ?? console);
  // Close the stores only after startup work (creating the default Admin) has finished, so a
  // server that stops during startup can't write to a closed database.
  server.httpServer?.once("close", () => {
    void ready.catch(() => undefined).finally(() => {
      for (const store of stores.all) store.close();
    });
  });

  server.middlewares.use((request, response, next) => routeRequest(request, response, next, services, ready));
  return { ready };
}

function routeRequest(request, response, next, { auth, tamm, reply, resolutions, identify, sourceResolutions, personLabel }, ready) {
  if (request.url === "/api/auth") return void ready.then(() => handleAuth(request, response, auth));
  if (request.url === "/api/chat") {
    return void handleRequest(request, response, "POST", (payload) => handleChat(response, payload, reply));
  }
  if (!protectedRoutes.has(request.url)) return next();

  const { user, status, error } = authorize(request, auth);
  if (!user) return sendJson(response, status, { error });
  if (request.url === "/api/users") {
    if (request.method === "GET") return handleRead(request, response, () => ({ users: auth.list() }), "Users unavailable");
    return void handleRequest(request, response, "GET, POST", (payload) => handleUsers(response, payload, auth, user));
  }
  if (request.url === "/api/permits") {
    return void handleRequest(request, response, "POST", (payload) => handlePermits(response, payload, tamm));
  }
  if (request.url === "/api/identify") {
    return void handleRequest(request, response, "POST", (payload) => handleIdentify(response, payload, identify, tamm));
  }
  if (request.url === "/api/source-resolutions") {
    if (request.method === "GET") return handleRead(request, response, () => ({ resolutions: sourceResolutions.list().map((entry) => ({ ...entry, createdBy: personLabel(entry.createdBy), deactivatedBy: entry.deactivatedBy ? personLabel(entry.deactivatedBy) : null })) }), "Source resolutions unavailable");
    return void handleRequest(request, response, "GET, POST", (payload) => handleSourceResolutions(response, payload, sourceResolutions, identify, user.username));
  }
  if (request.method === "GET") return handleRead(request, response, resolutions.list, "Resolved issues unavailable");
  return void handleRequest(request, response, "GET, POST", (payload) => handleResolution(response, payload, resolutions, user.username));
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

/**
 * Sends every API response in one envelope: { success: true, data } for 2xx/3xx, and
 * { success: false, error, code? } for errors. Handlers pass the payload or { error, code }.
 */
function sendJson(response, status, body, headers = {}) {
  const envelope = status < 400
    ? { success: true, data: body }
    : { success: false, error: body?.error ?? "Request failed", ...(body?.code ? { code: body.code } : {}) };
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(JSON.stringify(envelope));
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


/**
 * Looks up every Emirates ID, application ID and plate written in an issue. Returns null when the issue
 * names something to look up but the permit service isn't configured.
 */
async function lookupIssueData(issue, tamm, options) {
  const ids = findEmiratesIds(issue);
  const plates = findPlateQueries(issue);
  // The AI check runs only when there's a permit service to ask, alongside the Emirates ID lookups.
  const [lookups, { found: applicationIds, aiCheck }, vehicles] = await Promise.all([
    tamm.configured ? Promise.all(ids.slice(0, maxIssueLookups).map((emiratesId) => settleLookup(tamm.lookup(emiratesId, options), { emiratesId }))) : [],
    issueApplicationIds(issue, tamm.configured),
    // Plate combinations written in the issue: the vehicle's AD Police registration.
    tamm.configured ? Promise.all(plates.map((plate) => tamm.lookupVehicle(plate))) : [],
  ]);
  if ((ids.length || applicationIds.length || plates.length) && !tamm.configured) return null;
  // An application already returned by an Emirates ID lookup isn't fetched twice.
  const covered = new Set(lookups.flatMap((lookup) => lookup.result?.permits.map((permit) => permit.zhoApplicationId.toUpperCase()) ?? []));
  const pending = applicationIds.filter(({ applicationId }) => !covered.has(applicationId)).slice(0, maxIssueLookups);
  const applications = await Promise.all(pending.map(({ applicationId, source }) =>
    settleLookup(tamm.lookupApplication(applicationId, options), { applicationId, source })));
  return { found: ids.length, lookups, applicationsFound: applicationIds.length, applications, vehicles, aiCheck };
}

/** Permit lookup through the TAMM/ZHO wrapper. Results go to the signed-in agent only and are never stored or logged. */
async function handlePermits(response, payload, tamm) {
  if (payload?.action === "lookupIssue") {
    // Emirates IDs and application IDs in a customer issue: look each one up (up to three of each).
    // Results go back to the signed-in agent only; the issue text is masked wherever it is stored, searched or sent to a model.
    const issue = boundedText(payload.issue, inputLimits.issue);
    if (!issue) return sendJson(response, 400, { error: `Paste the customer issue (up to ${inputLimits.issue.toLocaleString("en")} characters).` });
    const result = await lookupIssueData(issue, tamm, { attachments: payload.attachments !== false });
    if (!result) return sendJson(response, 503, { error: tammErrorMessages["not-configured"], code: "not-configured" });
    return sendJson(response, 200, result);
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

/**
 * Application IDs in an issue: the pattern match, plus IDs the local model finds in the masked text
 * that are confirmed to be written there. `aiCheck` says whether the model was used.
 */
async function issueApplicationIds(issue, useAi) {
  const { masked } = maskIdentifiers(issue);
  const found = findApplicationIds(masked).map((applicationId) => ({ applicationId, source: "pattern" }));
  if (!useAi) return { found, aiCheck: "skipped" };
  try {
    const known = new Set(found.map(({ applicationId }) => applicationId));
    const confirmed = confirmApplicationIds(masked, await localModels.extractApplicationIds(masked));
    const added = confirmed.filter((applicationId) => !known.has(applicationId)).map((applicationId) => ({ applicationId, source: "ai" }));
    return { found: [...found, ...added], aiCheck: "used" };
  } catch {
    return { found, aiCheck: "unavailable" };
  }
}

/** One lookup's result, or its fixed error message, next to the identifier it was for. */
function settleLookup(promise, identifier) {
  return promise.then((result) => ({ ...identifier, result }), (error) => {
    const code = error instanceof TammError ? error.code : "upstream-error";
    return { ...identifier, code, error: tammErrorMessages[code] };
  });
}

function boundedText(value, limit, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) return null;
  return typeof value === "string" && value.trim() && value.length <= limit ? value.trim() : undefined;
}

const resolutionIdPattern = /^RES-[0-9]{4,}$/;
const caseNumberPattern = /^[A-Za-z]{2,4}[0-9]{6,}$/;
const incidentPattern = /^INC[0-9]{4,12}$/i;
const isResolutionId = (id) => typeof id === "string" && resolutionIdPattern.test(id);
const resolutionMessages = {
  issue: `Paste the customer issue (up to ${inputLimits.issue.toLocaleString("en")} characters).`,
  resolution: `Enter the resolution (up to ${inputLimits.resolution.toLocaleString("en")} characters).`,
  service: `Enter a service name of up to ${inputLimits.service} characters.`,
  caseNumber: "Enter a case number such as CD0878112, or leave it blank.",
  incident: "Enter an incident number such as INC33234, or leave it blank.",
  id: "Invalid resolution ID",
};

/** Suggested wording failures: fixed messages by code, with the status each one is sent with. */
const wordingErrors = {
  "suggestion-added-details": [422, "The suggestion added details that aren't in your text, so it wasn't shown. Try again or edit your text."],
  "wording-timeout": [504, "The local AI took too long to suggest wording. Try again."],
  "wording-invalid": [502, "The local AI didn't return usable wording. Try again."],
  "wording-unavailable": [503, "The local AI rewrite is unavailable. The writing-guideline checks and Fix buttons still work."],
};
const wordingErrorCode = (error) => ({
  "added-details": "suggestion-added-details", timeout: "wording-timeout", "invalid-response": "wording-invalid",
})[error instanceof Error ? error.message : ""] ?? "wording-unavailable";

/** Each resolution action validates its own input; `by` is the signed-in username for attribution. */
const resolutionActions = {
  deactivate(response, payload, resolutions, by) {
    if (!isResolutionId(payload.id)) return sendJson(response, 400, { error: resolutionMessages.id });
    return resolutions.deactivate(payload.id, by)
      ? sendJson(response, 200, { id: payload.id })
      : sendJson(response, 404, { error: "Resolved issue unavailable or already inactive" });
  },

  async edit(response, payload, resolutions, by) {
    const resolution = boundedText(payload.resolution, inputLimits.resolution);
    if (!isResolutionId(payload.id)) return sendJson(response, 400, { error: resolutionMessages.id });
    if (!resolution) return sendJson(response, 400, { error: resolutionMessages.resolution });
    const edited = await resolutions.editResolution(payload.id, resolution, by);
    return edited
      ? sendJson(response, 200, edited)
      : sendJson(response, 404, { error: "Resolved issue unavailable or inactive. Reload to see the current list." });
  },

  async find(response, payload, resolutions) {
    const issue = boundedText(payload.issue, inputLimits.issue);
    const service = boundedText(payload.service, inputLimits.service, true);
    if (!issue) return sendJson(response, 400, { error: resolutionMessages.issue });
    if (service === undefined) return sendJson(response, 400, { error: resolutionMessages.service });
    return sendJson(response, 200, await resolutions.find(issue, service ?? undefined));
  },

  async add(response, payload, resolutions, by) {
    const issue = boundedText(payload.issue, inputLimits.issue);
    const service = boundedText(payload.service, inputLimits.service, true);
    const resolution = boundedText(payload.resolution, inputLimits.resolution);
    const sourceCase = boundedText(payload.sourceCase, inputLimits.caseNumber, true);
    const incident = boundedText(payload.incident, inputLimits.incident, true);
    if (!issue) return sendJson(response, 400, { error: resolutionMessages.issue });
    if (service === undefined) return sendJson(response, 400, { error: resolutionMessages.service });
    if (!resolution) return sendJson(response, 400, { error: resolutionMessages.resolution });
    if (sourceCase === undefined || (sourceCase && !caseNumberPattern.test(sourceCase))) {
      return sendJson(response, 400, { error: resolutionMessages.caseNumber });
    }
    if (incident === undefined || (incident && !incidentPattern.test(incident))) {
      return sendJson(response, 400, { error: resolutionMessages.incident });
    }
    const entry = { issue, resolution, service: service ?? undefined, sourceCase: sourceCase ?? undefined, incident: incident ?? undefined };
    return sendJson(response, 201, await resolutions.add(entry, by));
  },

  async explain(response, payload, resolutions) {
    const issue = boundedText(payload.issue, inputLimits.issue);
    const { referenceIds } = payload;
    if (!issue) return sendJson(response, 400, { error: resolutionMessages.issue });
    const validReferences = Array.isArray(referenceIds) && referenceIds.length > 0 &&
      referenceIds.length <= maxExplainReferences && referenceIds.every(isResolutionId);
    if (!validReferences) return sendJson(response, 400, { error: "Invalid references" });
    try {
      return sendJson(response, 200, await resolutions.explain(issue, referenceIds));
    } catch {
      return sendJson(response, 503, { error: "The local AI summary is unavailable. The references and evidence above still apply." });
    }
  },

  /** The local model's check of whether one saved resolution answers the issue. Advisory: nothing is stored. */
  async checkFit(response, payload, resolutions) {
    const issue = boundedText(payload.issue, inputLimits.issue);
    if (!issue) return sendJson(response, 400, { error: resolutionMessages.issue });
    if (!isResolutionId(payload.id)) return sendJson(response, 400, { error: resolutionMessages.id });
    try {
      return sendJson(response, 200, await resolutions.checkFit(issue, payload.id));
    } catch (error) {
      if (error instanceof Error && error.message === "no-references") return sendJson(response, 404, { error: "Resolved issue unavailable" });
      return sendJson(response, 503, { error: "The AI check is unavailable." });
    }
  },

  /** Suggested wording for a resolution or rule message draft. Nothing is stored; the agent decides whether to use it. */
  async suggestWording(response, payload, resolutions) {
    const text = boundedText(payload.text, inputLimits.resolution);
    if (!text) return sendJson(response, 400, { error: resolutionMessages.resolution });
    try {
      return sendJson(response, 200, await resolutions.suggestWording(text));
    } catch (error) {
      const code = wordingErrorCode(error);
      const [status, message] = wordingErrors[code];
      return sendJson(response, status, { error: message, code });
    }
  },
};

const maxAnalysedCandidates = 4;
const maxVerdictReasonChars = 400;
const verdictFits = new Set(["yes", "no", "unclear", "unavailable"]);
/** The per-card verdicts sent for analysis, or undefined when malformed. */
function readVerdicts(value) {
  if (!Array.isArray(value) || !value.length || value.length > maxAnalysedCandidates) return undefined;
  const verdicts = value.map((item) => ({ id: item?.id, fits: item?.fits, reason: typeof item?.reason === "string" ? item.reason : "" }));
  const valid = verdicts.every((item) => typeof item.id === "string" && sourceIdPattern.test(item.id) && verdictFits.has(item.fits) &&
    item.reason.length <= maxVerdictReasonChars) && new Set(verdicts.map((item) => item.id)).size === verdicts.length;
  return valid ? verdicts : undefined;
}

const dataCheckMessages = {
  "data-too-large": "The customer's records are too large to check with the local AI. Review them in the Resolution finder.",
  unavailable: "The local AI couldn't check this resolution against the customer's data. Review the records yourself.",
};

/** Looks the customer up and checks one resolution against their records (ADR 0007). Results go to the agent only. */
async function handleCheckData(response, issue, id, identify, tamm) {
  if (typeof id !== "string" || !sourceIdPattern.test(id)) return sendJson(response, 400, { error: "Invalid source resolution ID." });
  const lookup = await lookupIssueData(issue, tamm, { attachments: false });
  if (!lookup) return sendJson(response, 503, { error: tammErrorMessages["not-configured"], code: "not-configured" });
  try {
    return sendJson(response, 200, await identify.checkWithData(issue, id, lookup));
  } catch (error) {
    if (error instanceof Error && error.message === "no-resolution") return sendJson(response, 404, { error: "Source resolution unavailable." });
    const code = error instanceof Error && error.message === "data-too-large" ? "data-too-large" : "unavailable";
    return sendJson(response, code === "data-too-large" ? 413 : 503, { error: dataCheckMessages[code], code });
  }
}

async function handleIdentify(response, payload, identify, tamm) {
  const issue = boundedText(payload?.issue, inputLimits.issue);
  if (!issue) return sendJson(response, 400, { error: "Paste the customer issue to identify." });
  try {
    if (payload.action === "find") return sendJson(response, 200, await identify.find(issue));
    if (payload.action === "checkFit") {
      if (typeof payload.id !== "string" || !/^SRC-[0-9]{4,}$/.test(payload.id)) return sendJson(response, 400, { error: "Invalid source resolution ID." });
      return sendJson(response, 200, await identify.checkFit(issue, payload.id));
    }
    if (payload.action === "checkData") return await handleCheckData(response, issue, payload.id, identify, tamm);
    if (payload.action === "analyze") {
      const verdicts = readVerdicts(payload.verdicts);
      if (!verdicts) return sendJson(response, 400, { error: "Send the checked Source resolutions to analyse." });
      return sendJson(response, 200, await identify.analyze(issue, verdicts));
    }
    return sendJson(response, 400, { error: "Invalid identify action." });
  } catch (error) {
    if (error instanceof Error && error.message === "no-resolution") return sendJson(response, 404, { error: "Source resolution unavailable." });
    return sendJson(response, 503, { error: "The local AI check is unavailable." });
  }
}

function handleResolution(response, payload, resolutions, by) {
  const handler = Object.hasOwn(resolutionActions, payload?.action) ? resolutionActions[payload.action] : undefined;
  if (!handler) return sendJson(response, 400, { error: "Invalid resolution action" });
  return handler(response, payload, resolutions, by);
}

const sourceImportMessage = `Paste resolutions (up to ${inputLimits.resolutionImport.toLocaleString("en")} characters).`;
const sourceIdPattern = /^SRC-[0-9]{4,}$/;
const simplifyUnavailable = "The local AI couldn't simplify this resolution. You can type the problem yourself, or save without it.";

/** Simplifies one pasted entry (`simplify`) or a saved resolution (`simplifySaved`) with the local model. */
async function handleSimplify(response, payload, identify) {
  try {
    if (payload.action === "simplifySaved") {
      if (typeof payload.id !== "string" || !sourceIdPattern.test(payload.id)) return sendJson(response, 400, { error: "Invalid source resolution ID." });
      return sendJson(response, 200, await identify.simplifySaved(payload.id));
    }
    const text = boundedText(payload.text, inputLimits.resolutionImport);
    if (!text) return sendJson(response, 400, { error: sourceImportMessage });
    return sendJson(response, 200, await identify.simplify(text));
  } catch (error) {
    if (error instanceof Error && error.message === "no-resolution") return sendJson(response, 404, { error: "Source resolution unavailable." });
    return sendJson(response, 503, { error: simplifyUnavailable, code: "model-unavailable" });
  }
}

/** The agent-reviewed match texts sent with save, by entry index, masked; undefined when malformed. */
function readMatchTexts(value, entryCount) {
  if (value === undefined) return new Map();
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const texts = new Map();
  for (const [key, text] of Object.entries(value)) {
    const index = Number(key);
    if (!Number.isSafeInteger(index) || index < 0 || index >= entryCount) return undefined;
    if (text === "" || text === null) continue;
    const bounded = boundedText(text, inputLimits.matchText);
    if (!bounded) return undefined;
    texts.set(index, maskIdentifiers(bounded.replace(/\s+/g, " ")).masked);
  }
  return texts;
}

function handleSourceResolutions(response, payload, store, identify, by) {
  if (payload?.action === "simplify" || payload?.action === "simplifySaved") return handleSimplify(response, payload, identify);
  if (payload?.action === "deactivate") {
    if (typeof payload.id !== "string" || !/^SRC-[0-9]{4,}$/.test(payload.id)) return sendJson(response, 400, { error: "Invalid source resolution ID." });
    return store.deactivate(payload.id, by)
      ? sendJson(response, 200, { id: payload.id })
      : sendJson(response, 404, { error: "Source resolution unavailable or already inactive." });
  }
  if (payload?.action !== "preview" && payload?.action !== "save") return sendJson(response, 400, { error: "Invalid source resolution action." });
  if (typeof payload.text !== "string" || !payload.text.trim() || payload.text.length > inputLimits.resolutionImport)
    return sendJson(response, 400, { error: sourceImportMessage });
  const result = previewResolutions(payload.text, store.activeTexts());
  if (payload.action === "preview") return sendJson(response, 200, result);
  if (!Array.isArray(payload.excluded) || payload.excluded.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= result.entries.length))
    return sendJson(response, 400, { error: "Choose valid entries to exclude." });
  const matchTexts = readMatchTexts(payload.matchTexts, result.entries.length);
  if (!matchTexts) return sendJson(response, 400, { error: `Keep each simplified problem under ${inputLimits.matchText} characters.` });
  const excluded = new Set(payload.excluded);
  const entries = result.entries.filter((entry) => entry.status === "save" && !excluded.has(entry.index))
    .map((entry) => ({ ...entry, matchText: matchTexts.get(entry.index) ?? null }));
  if (!entries.length) return sendJson(response, 400, { error: "No resolutions are selected to save." });
  return sendJson(response, 201, { ids: store.save(entries, by) });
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
