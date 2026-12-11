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
import { openRuleStore } from "./src/server/rule-store.mjs";
import { openSourceResolutionStore } from "./src/server/source-resolution-store.mjs";
import { previewResolutions } from "./src/server/resolution-import.ts";
import { createRuleService, readCheckRecords, ruleProblem } from "./src/server/rule-service.ts";
import { lookupRecords } from "./src/rules.ts";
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
    const ruleStore = openRuleStore(join(dataDirectory, "rules.sqlite"));
    opened.push(ruleStore);
    const sourceResolutionStore = openSourceResolutionStore(join(dataDirectory, "source-resolutions.sqlite"));
    opened.push(sourceResolutionStore);
    return { rules, resolutionStore, auth, ruleStore, sourceResolutionStore, all: opened };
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

const protectedRoutes = new Set(["/api/resolutions", "/api/users", "/api/permits", "/api/rules", "/api/source-resolutions"]);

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
  const rules = createRuleService(stores.ruleStore, searchModels, personLabel);
  const services = {
    auth,
    rules,
    tamm: createTammClient(readTammConfig()),
    reply: createTriageService(stores.rules, chatProviderAdapters),
    resolutions: withRuleMatches(createResolutionService(stores.resolutionStore, searchModels, personLabel), rules),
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

/** Adds the matching rules to every resolution search; a rule failure never fails the search. */
function withRuleMatches(resolutions, rules) {
  return {
    ...resolutions,
    async find(issue, service) {
      const [result, matches] = await Promise.all([
        resolutions.find(issue, service),
        rules.match(issue, service).catch(() => null),
      ]);
      return { ...result, rules: matches };
    },
  };
}

function routeRequest(request, response, next, { auth, tamm, reply, resolutions, rules, sourceResolutions, personLabel }, ready) {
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
  if (request.url === "/api/rules") {
    if (request.method === "GET") return handleRead(request, response, rules.list, "Rules unavailable");
    return void handleRequest(request, response, "GET, POST", (payload) => handleRules(response, payload, rules, user.username, tamm));
  }
  if (request.url === "/api/source-resolutions") {
    if (request.method === "GET") return handleRead(request, response, () => ({ resolutions: sourceResolutions.list().map((entry) => ({ ...entry, createdBy: personLabel(entry.createdBy), deactivatedBy: entry.deactivatedBy ? personLabel(entry.deactivatedBy) : null })) }), "Source resolutions unavailable");
    return void handleRequest(request, response, "GET, POST", (payload) => handleSourceResolutions(response, payload, sourceResolutions, user.username));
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


/** Permit lookup through the TAMM/ZHO wrapper. Results go to the signed-in agent only and are never stored or logged. */
async function handlePermits(response, payload, tamm) {
  if (payload?.action === "lookupIssue") {
    // Emirates IDs and application IDs in a customer issue: look each one up (up to three of each).
    // Results go back to the signed-in agent only; the issue text is masked wherever it is stored, searched or sent to a model.
    const issue = boundedText(payload.issue, inputLimits.issue);
    if (!issue) return sendJson(response, 400, { error: `Paste the customer issue (up to ${inputLimits.issue.toLocaleString("en")} characters).` });
    const ids = findEmiratesIds(issue);
    const plates = findPlateQueries(issue);
    const options = { attachments: payload.attachments !== false };
    // The AI check runs only when there's a permit service to ask, alongside the Emirates ID lookups.
    const [lookups, { found: applicationIds, aiCheck }, vehicles] = await Promise.all([
      tamm.configured ? Promise.all(ids.slice(0, maxIssueLookups).map((emiratesId) => settleLookup(tamm.lookup(emiratesId, options), { emiratesId }))) : [],
      issueApplicationIds(issue, tamm.configured),
      // Plate combinations written in the issue: the vehicle's AD Police registration.
      tamm.configured ? Promise.all(plates.map((plate) => tamm.lookupVehicle(plate))) : [],
    ]);
    if ((ids.length || applicationIds.length || plates.length) && !tamm.configured) {
      return sendJson(response, 503, { error: tammErrorMessages["not-configured"], code: "not-configured" });
    }
    // An application already returned by an Emirates ID lookup isn't fetched twice.
    const covered = new Set(lookups.flatMap((lookup) => lookup.result?.permits.map((permit) => permit.zhoApplicationId.toUpperCase()) ?? []));
    const pending = applicationIds.filter(({ applicationId }) => !covered.has(applicationId)).slice(0, maxIssueLookups);
    const applications = await Promise.all(pending.map(({ applicationId, source }) =>
      settleLookup(tamm.lookupApplication(applicationId, options), { applicationId, source })));
    return sendJson(response, 200, { found: ids.length, lookups, applicationsFound: applicationIds.length, applications, vehicles, aiCheck });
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

const ruleIdPattern = /^RULE-[0-9]{4,}$/;

/** The rule fields of a request, or a fixed message describing what's wrong. */
function readRule(payload) {
  const rule = {
    title: payload.title, appliesWhen: payload.appliesWhen || undefined, message: payload.message,
    service: payload.service || undefined, aiData: payload.aiData,
    ...(payload.steps !== undefined ? { topic: payload.topic, steps: payload.steps } : {}),
  };
  return { rule, problem: ruleProblem(rule) };
}

/** Any signed-in agent can add, edit and deactivate rules; `by` is recorded for attribution. */
const ruleActions = {
  /** Translates a draft into steps for the agent to confirm; nothing is stored. Only masked rule text reaches the model. */
  async translate(response, payload, rules) {
    const title = boundedText(payload.title, inputLimits.ruleTitle);
    const appliesWhen = boundedText(payload.appliesWhen, inputLimits.ruleDescription);
    if (!title || !appliesWhen) return sendJson(response, 400, { error: "Enter a title and a rule description first." });
    try {
      return sendJson(response, 200, await rules.translate(title, appliesWhen));
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "timeout") return sendJson(response, 504, { error: "The local AI is busy with other checks, such as a search in the finder, and didn't get to this rule in time. Wait for them to finish, then translate again.", code });
      if (code === "invalid-response") {
        return sendJson(response, 502, { error: "The local AI's translation didn't fit the allowed checks. Try rewording the rule, then translate again.", code });
      }
      return sendJson(response, 503, { error: "Rules can't be translated while the local AI is unavailable. Saved rules keep working. Start Ollama with the summary model and try again.", code: "model-unavailable" });
    }
  },
  /** Rewrites a draft in the local model; the draft and result are not saved. */
  async rephraseDescription(response, payload) {
    const description = typeof payload.description === "string" ? payload.description.trim() : "";
    if (!description) return sendJson(response, 400, { error: "Enter a rule description first." });
    try {
      return sendJson(response, 200, await localModels.rephraseRuleDescription(description));
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "timeout") return sendJson(response, 504, { error: "The local AI took too long to rephrase the rule. Try again." });
      if (code === "invalid-response") return sendJson(response, 502, { error: "The local AI didn't return a usable prompt. Try again." });
      return sendJson(response, 503, { error: "The local AI couldn't rephrase the rule. Is Ollama running with the summary model?" });
    }
  },
  async add(response, payload, rules, by) {
    const { rule, problem } = readRule(payload);
    if (problem) return sendJson(response, 400, { error: problem });
    return sendJson(response, 201, await rules.add(rule, by));
  },
  async edit(response, payload, rules, by) {
    if (typeof payload.id !== "string" || !ruleIdPattern.test(payload.id)) return sendJson(response, 400, { error: "Invalid rule ID" });
    const { rule, problem } = readRule(payload);
    if (problem) return sendJson(response, 400, { error: problem });
    const updated = await rules.edit(payload.id, rule, by);
    return updated
      ? sendJson(response, 200, updated)
      : sendJson(response, 404, { error: "Rule unavailable or inactive. Reload to see the current list." });
  },
  /** Runs an unsaved description against one live lookup; test input and upstream data are not persisted. */
  async test(response, payload, rules, _by, tamm) {
    const { rule, problem } = readRule(payload);
    if (problem) return sendJson(response, 400, { error: problem });
    const issue = boundedText(payload.issue, inputLimits.issue);
    if (!issue) return sendJson(response, 400, { error: resolutionMessages.issue });
    if (payload.emiratesId !== undefined || payload.applicationId !== undefined) {
      return sendJson(response, 400, { error: "Put the Emirates ID or permit application ID in the sample issue." });
    }
    const emiratesIds = findEmiratesIds(issue);
    const applicationIds = findApplicationIds(issue);
    if (emiratesIds.length + applicationIds.length !== 1) {
      return sendJson(response, 400, { error: "Include exactly one Emirates ID or permit application ID in the sample issue." });
    }
    const [emiratesId] = emiratesIds;
    const [applicationId] = applicationIds;
    try {
      const lookup = emiratesId
        ? { found: 1, lookups: [{ emiratesId, result: await tamm.lookup(emiratesId, { attachments: false }) }], applicationsFound: 0, applications: [] }
        : { found: 0, lookups: [], applicationsFound: 1,
          applications: [{ applicationId, result: await tamm.lookupApplication(applicationId, { attachments: false }) }] };
      return sendJson(response, 200, await rules.test(issue, rule, lookupRecords(lookup)));
    } catch (error) {
      const code = error instanceof TammError ? error.code : null;
      if (code) return sendJson(response, 503, { error: tammErrorMessages[code] });
      if (error instanceof Error && error.message === "data-too-large") {
        return sendJson(response, 413, { error: "The selected permit data is too large for one AI check." });
      }
      const noData = error instanceof Error && error.message === "no-data";
      return sendJson(response, noData ? 400 : 503, { error: noData
        ? "No permit or PoD data was found for the selected source." : "The local AI couldn't test this rule. Is Ollama running with the summary model?" });
    }
  },
  /** The local AI checks one rule against the customer data the agent's browser already has. Nothing is stored or logged. */
  async check(response, payload, rules) {
    const issue = boundedText(payload.issue, inputLimits.issue);
    const records = readCheckRecords(payload.records);
    if (!issue) return sendJson(response, 400, { error: resolutionMessages.issue });
    if (typeof payload.ruleId !== "string" || !ruleIdPattern.test(payload.ruleId)) return sendJson(response, 400, { error: "Invalid rule ID" });
    if (!records) return sendJson(response, 400, { error: "Invalid customer data" });
    try {
      const verdict = await rules.check(issue, payload.ruleId, records);
      return verdict
        ? sendJson(response, 200, verdict)
        : sendJson(response, 404, { error: "Rule unavailable, inactive, or without an AI check" });
    } catch (error) {
      if (error instanceof Error && error.message === "data-too-large") {
        return sendJson(response, 413, { error: "The selected permit data is too large for one AI check." });
      }
      const noData = error instanceof Error && error.message === "no-data";
      return sendJson(response, noData ? 400 : 503, noData
        ? { error: "No customer data of the kind this rule's AI check reads." }
        : { error: "The local AI couldn't check this rule. Is Ollama running with the summary model?" });
    }
  },
  deactivate(response, payload, rules, by) {
    if (typeof payload.id !== "string" || !ruleIdPattern.test(payload.id)) return sendJson(response, 400, { error: "Invalid rule ID" });
    return rules.deactivate(payload.id, by)
      ? sendJson(response, 200, { id: payload.id })
      : sendJson(response, 404, { error: "Rule unavailable or already inactive" });
  },
};

function handleRules(response, payload, rules, by, tamm) {
  const handler = Object.hasOwn(ruleActions, payload?.action) ? ruleActions[payload.action] : undefined;
  if (!handler) return sendJson(response, 400, { error: "Invalid rule action" });
  return handler(response, payload, rules, by, tamm);
}

function handleResolution(response, payload, resolutions, by) {
  const handler = Object.hasOwn(resolutionActions, payload?.action) ? resolutionActions[payload.action] : undefined;
  if (!handler) return sendJson(response, 400, { error: "Invalid resolution action" });
  return handler(response, payload, resolutions, by);
}

const sourceImportMessage = `Paste resolutions (up to ${inputLimits.resolutionImport.toLocaleString("en")} characters).`;
function handleSourceResolutions(response, payload, store, by) {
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
  const excluded = new Set(payload.excluded);
  const entries = result.entries.filter((entry) => entry.status === "save" && !excluded.has(entry.index));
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
