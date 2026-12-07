import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import { isChatProvider } from "./src/chat-providers.ts";
import { chatProviderAdapters } from "./src/server/chat-provider-adapters.mjs";
import { openDemoRuleStore } from "./src/server/demo-rule-store.mjs";
import * as localModels from "./src/server/ollama-local.mjs";
import { createResolutionService } from "./src/server/resolution-service.ts";
import { openResolutionStore } from "./src/server/resolution-store.mjs";
import { containsEmiratesId } from "./src/server/privacy.ts";
import { createTriageService } from "./src/server/triage.ts";
import { createReceiptProof, openVerificationStore } from "./src/server/verification-store.mjs";
import { humanDispositions } from "./src/verification.ts";
import { demoProfileFacts, syntheticProfiles } from "./src/workspace-demo.ts";

const localHostPattern = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/;
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function installLocalApi(server) {
  const dataDirectory = process.env.PORTAL_DATA_DIR ?? join(server.config.root, ".local-data");
  mkdirSync(dataDirectory, { recursive: true });
  const rules = openDemoRuleStore(join(dataDirectory, "demo-rules.sqlite"));
  let verification;
  let resolutionStore;
  try {
    verification = openVerificationStore(join(dataDirectory, "demo-verification.sqlite"));
    resolutionStore = openResolutionStore(join(dataDirectory, "resolved-issues.sqlite"));
  } catch (error) {
    rules.close();
    verification?.close();
    throw error;
  }
  const receiptProof = createReceiptProof();
  const reply = createTriageService(rules, chatProviderAdapters);
  const resolutions = createResolutionService(resolutionStore, localModels);
  server.httpServer?.once("close", rules.close);
  server.httpServer?.once("close", verification.close);
  server.httpServer?.once("close", resolutionStore.close);

  server.middlewares.use((request, response, next) => {
    if (request.url === "/api/chat") {
      void handleRequest(request, response, "POST", (payload) => handleChat(response, payload, reply, receiptProof));
    } else if (request.url === "/api/demo-rules") {
      if (request.method === "GET") {
        return handleRead(request, response, () => ({ rules: rules.list() }), "Demo rules unavailable");
      }
      void handleRequest(request, response, "GET, POST", (payload) => handleRuleChange(response, payload, rules));
    } else if (request.url === "/api/demo-verification") {
      if (request.method === "GET") {
        return handleRead(request, response, verification.list, "Demo verification history unavailable");
      }
      void handleRequest(request, response, "GET, POST", (payload) =>
        handleVerificationAction(response, payload, verification, receiptProof));
    } else if (request.url === "/api/resolutions") {
      if (request.method === "GET") {
        return handleRead(request, response, resolutions.list, "Resolved issues unavailable");
      }
      void handleRequest(request, response, "GET, POST", (payload) => handleResolution(response, payload, resolutions));
    } else {
      next();
    }
  });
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

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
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
    const maxLength = { "/api/chat": 4096, "/api/resolutions": 16384 }[request.url] ?? 8192;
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

async function handleChat(response, payload, reply, receiptProof) {
  const { message, sessionId, profileId, provider } = payload ?? {};
  if (typeof message !== "string" || !message.trim() || message.length > 300 ||
      typeof sessionId !== "string" || !sessionIdPattern.test(sessionId) ||
      (profileId !== undefined && !syntheticProfiles.some(({ id }) => id === profileId)) ||
      (provider !== undefined && !isChatProvider(provider))) {
    return sendJson(response, 400, { error: "Invalid chat request" });
  }

  const result = await reply(message, sessionId, profileId, provider);
  return sendJson(response, 200, { ...result, receiptProof: receiptProof.sign(sessionId, result.receipt) });
}

function fictionalText(value, limit) {
  return typeof value === "string" && value.length <= limit && !containsEmiratesId(value)
    ? value.trim() || undefined : undefined;
}

function handleVerificationAction(response, payload, store, receiptProof) {
  const { action, sessionId, receipt, proof, disposition, note, polarity, example, expectedHandling } = payload ?? {};
  if (typeof sessionId !== "string" || !sessionIdPattern.test(sessionId) ||
      !receiptProof.verifies(sessionId, receipt, proof)) {
    return sendJson(response, 400, { error: "This receipt could not be verified. Send a new sample question to get a current receipt." });
  }

  let record;
  if (action === "review") {
    const reviewNote = fictionalText(note, 500);
    if (typeof disposition !== "string" || !Object.hasOwn(humanDispositions, disposition) ||
        disposition === `OVERRIDE_${receipt.outcome}` || !reviewNote) {
      return sendJson(response, 400, { error: "Choose a new disposition and enter a fictional review note without Emirates ID values." });
    }
    record = store.review(receipt, disposition, reviewNote);
  } else if (action === "approveExample") {
    const exampleText = fictionalText(example, 300);
    const handlingText = fictionalText(expectedHandling, 500);
    if ((polarity !== "POSITIVE" && polarity !== "NEGATIVE") || !exampleText || !handlingText) {
      return sendJson(response, 400, { error: "Choose an example type and enter fictional details without Emirates ID values." });
    }
    record = store.approveExample(receipt, polarity, exampleText, handlingText);
  } else {
    return sendJson(response, 400, { error: "Invalid verification action" });
  }

  return record ? sendJson(response, 200, record) : sendJson(response, 409, {
    error: "This receipt already has a record for that action. Reload to see the saved record.",
  });
}

function boundedText(value, limit, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) return null;
  return typeof value === "string" && value.trim() && value.length <= limit ? value.trim() : undefined;
}

async function handleResolution(response, payload, resolutions) {
  const { action } = payload ?? {};
  if (action === "deactivate") {
    const { id } = payload;
    if (typeof id !== "string" || !/^RES-[0-9]{4,}$/.test(id)) return sendJson(response, 400, { error: "Invalid resolution ID" });
    return resolutions.deactivate(id)
      ? sendJson(response, 200, { id })
      : sendJson(response, 404, { error: "Resolved issue unavailable or already inactive" });
  }
  if (action === "edit") {
    const { id } = payload;
    const resolution = boundedText(payload.resolution, 2000);
    if (typeof id !== "string" || !/^RES-[0-9]{4,}$/.test(id)) return sendJson(response, 400, { error: "Invalid resolution ID" });
    if (!resolution) return sendJson(response, 400, { error: "Enter the resolution (up to 2,000 characters)." });
    const edited = await resolutions.editResolution(id, resolution);
    return edited
      ? sendJson(response, 200, edited)
      : sendJson(response, 404, { error: "Resolved issue unavailable or inactive. Reload to see the current list." });
  }
  const issue = boundedText(payload?.issue, 4000);
  if (!issue) {
    return sendJson(response, 400, { error: "Paste the customer issue (up to 4,000 characters)." });
  }

  if (action === "find" || action === "add") {
    const service = boundedText(payload.service, 200, true);
    if (service === undefined) return sendJson(response, 400, { error: "Enter a service name of up to 200 characters." });
    if (action === "find") return sendJson(response, 200, await resolutions.find(issue, service ?? undefined));

    const resolution = boundedText(payload.resolution, 2000);
    const sourceCase = boundedText(payload.sourceCase, 20, true);
    if (!resolution) return sendJson(response, 400, { error: "Enter the resolution (up to 2,000 characters)." });
    if (sourceCase === undefined || (sourceCase && !/^[A-Za-z]{2,4}[0-9]{6,}$/.test(sourceCase))) {
      return sendJson(response, 400, { error: "Enter a case number such as CD0878112, or leave it blank." });
    }
    return sendJson(response, 201, await resolutions.add({
      issue, resolution, service: service ?? undefined, sourceCase: sourceCase ?? undefined,
    }));
  }

  if (action === "explain") {
    const { referenceIds } = payload;
    if (!Array.isArray(referenceIds) || !referenceIds.length || referenceIds.length > 3 ||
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

function readRuleFields(fields) {
  const { title, scenario, guidance, requiredFact } = fields ?? {};
  if (requiredFact !== null && (typeof requiredFact !== "string" || !Object.hasOwn(demoProfileFacts, requiredFact))) {
    return undefined;
  }
  if (![title, scenario, guidance].every((value, index) =>
    typeof value === "string" && value.trim() && value.length <= [80, 300, 500][index] && !containsEmiratesId(value),
  )) return undefined;
  return { title: title.trim().normalize("NFC"), scenario: scenario.trim(), guidance: guidance.trim(), requiredFact };
}

function handleRuleChange(response, payload, rules) {
  const { action, fields, id } = payload ?? {};
  if (action !== "create" && action !== "edit" && action !== "deactivate") {
    return sendJson(response, 400, { error: "Invalid rule action" });
  }
  const ruleFields = action === "deactivate" ? undefined : readRuleFields(fields);
  if (action !== "deactivate" && !ruleFields) {
    return sendJson(response, 400, { error: "Enter fictional rule details without Emirates ID values." });
  }
  if (action === "create") {
    return sendJson(response, 201, { id: rules.create(ruleFields) });
  }

  const ruleNumber = typeof id === "string" && /^DEMO-RULE-[0-9]{2,}$/.test(id) ? Number(id.slice(10)) : NaN;
  if (!Number.isSafeInteger(ruleNumber) || ruleNumber < 1) {
    return sendJson(response, 400, { error: "Invalid rule ID" });
  }
  const changed = action === "edit" ? rules.edit(ruleNumber, ruleFields) : rules.deactivate(ruleNumber);
  return changed ? sendJson(response, 200, { id }) : sendJson(response, 404, { error: "Demo rule unavailable" });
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
    configureServer: (server) => process.env.VITEST ? undefined : installLocalApi(server),
    configurePreviewServer: (server) => process.env.VITEST ? undefined : installLocalApi(server),
  }],
});
