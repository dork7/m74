// Backend wrapper for the TAMM / ZHO parking-permit APIs.
// Credentials come from the server environment (.env) and are never sent to the browser,
// logged, or included in errors. Responses are returned to the caller and never stored.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export class TammError extends Error {
  /** @param {string} code  stable, safe-to-show code  @param {number} [status] upstream HTTP status */
  constructor(code, status) {
    super(code);
    this.name = "TammError";
    this.code = code;
    this.status = status;
  }
}

export const tammErrorMessages = {
  "not-configured": "The permit service isn't configured. Set TAMM_BASE_URL, TAMM_USERNAME and TAMM_PASSWORD in .env (the username can't contain a colon) and restart the server.",
  "invalid-emirates-id": "Enter a 15-digit Emirates ID that starts with 784.",
  "invalid-application-id": "Enter an application ID such as PSMCD-123456789 or PPOD-123456789.",
  "invalid-plate": "Give the plate number with its colour, source and kind codes.",
  "auth-failed": "The permit service rejected the portal's credentials. Check TAMM_USERNAME and TAMM_PASSWORD in .env.",
  "token-missing": "The permit service didn't return a token.",
  "not-found": "The permit service found no record for this request.",
  "timeout": "The permit service took too long to respond. Try again.",
  "unreachable": "The permit service can't be reached from this machine. Check the network or VPN.",
  "invalid-response": "The permit service returned a response the portal couldn't read.",
  "upstream-error": "The permit service returned an error. Try again later.",
  "production-not-configured": "Production settings missing: fill .env.production (TAMM_BASE_URL, TAMM_USERNAME, TAMM_PASSWORD; see .env.production.example) and try again.",
  "not-read-only": "The portal only makes permit lookups; this call was blocked because it is not a known lookup.",
};

// Every endpoint the portal calls. All are lookups sent as GET; send() refuses anything else, so no
// call can change data in staging or production.
export const readOnlyPaths = new Set(["getAuthToken", "parkingPermitLandingPage", "getParkingPermitRequest", "getPODDetails", "ADPolice/vehicle/platecombination"]);

const maxResponseBytes = 25 * 1024 * 1024;
const defaultTokenTtlMs = 10 * 60 * 1000;
const defaultTimeoutMs = 20_000;
// Refresh tokens a minute before they expire; ignore lifetimes too short to leave a useful window.
const tokenRefreshMarginSeconds = 60;
const minUsableTokenLifetimeSeconds = 2 * tokenRefreshMarginSeconds;
const emiratesIdPattern = /^784[0-9]{12}$/;
// Canonical form of IDs from the pattern match (3-6 letters, 9 digits) or confirmed AI candidates (2-8 letters, 6-12 digits).
const applicationIdPattern = /^[A-Z]{2,8}-[0-9]{6,12}$/;

// Variables the process started with (the shell's environment). Kept on globalThis so Vite's
// in-process restarts, which may re-evaluate this module, still know which values came from .env.
const shellKeys = (globalThis.__portalShellEnvKeys ??= new Set(Object.keys(process.env)));

/**
 * Loads .env from the project root with Node's built-in loader. Variables set in the shell win;
 * values that came from .env are re-read on every call, so edits apply on the next server restart.
 */
export function loadEnvFile(root, env = process.env) {
  const file = join(root, ".env");
  if (!existsSync(file)) return;
  // process.loadEnvFile never overwrites existing variables, so parse and assign directly instead.
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (!shellKeys.has(key)) env[key] = value;
  }
}

export function readTammConfig(env = process.env) {
  const baseUrl = (env.TAMM_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const username = (env.TAMM_USERNAME ?? "").trim();
  // The password is used exactly as written; only the username is trimmed.
  const password = env.TAMM_PASSWORD ?? "";
  // RFC 7617: the user-id can't contain a colon, since the first colon separates it from the password.
  if (!baseUrl || !username || !password || username.includes(":")) return null;
  const basicAuth = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) return null;
  const timeoutMs = Number(env.TAMM_TIMEOUT_MS ?? defaultTimeoutMs);
  return { baseUrl, basicAuth, timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : defaultTimeoutMs };
}

/** Canonical application ID (upper case, trimmed), or null when it isn't one. */
export function normalizeApplicationId(value) {
  const id = String(value ?? "").trim().toUpperCase();
  return applicationIdPattern.test(id) ? id : null;
}

export function normalizeEmiratesId(value) {
  const digits = typeof value === "string" ? value.replace(/[\s-]/g, "") : "";
  return emiratesIdPattern.test(digits) ? digits : null;
}

/** Finds the token in the auth response, whatever its exact shape. */
export function findToken(body) {
  if (typeof body === "string") return body.trim() || null;
  const keys = ["token", "authtoken", "access_token", "accesstoken", "authheader", "jwt", "id_token"];
  const visit = (value, depth) => {
    if (!value || typeof value !== "object" || depth > 3) return null;
    for (const [key, inner] of Object.entries(value)) {
      if (keys.includes(key.toLowerCase()) && typeof inner === "string" && inner.trim()) return inner.trim();
    }
    for (const inner of Object.values(value)) {
      const found = visit(inner, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return visit(body, 0);
}

function tokenLifetimeMs(body) {
  const seconds = body && typeof body === "object"
    ? Number(body.expires_in ?? body.expiresIn ?? body.data?.expires_in ?? NaN) : NaN;
  // Without a usable lifetime, fall back to 10 minutes and rely on the 401 retry.
  return Number.isFinite(seconds) && seconds > minUsableTokenLifetimeSeconds
    ? (seconds - tokenRefreshMarginSeconds) * 1000 : defaultTokenTtlMs;
}

/** Every object anywhere in `value` that has a zhoApplicationId, in document order. */
export function findPermits(value) {
  const permits = [];
  const seen = new Set();
  const visit = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 8) return;
    if (Array.isArray(node)) return node.forEach((item) => visit(item, depth + 1));
    const idKey = Object.keys(node).find((key) => key.toLowerCase() === "zhoapplicationid");
    if (idKey && node[idKey] !== null && node[idKey] !== "" && !seen.has(String(node[idKey]))) {
      seen.add(String(node[idKey]));
      permits.push(node);
      return;
    }
    Object.values(node).forEach((inner) => visit(inner, depth + 1));
  };
  visit(value, 0);
  return permits;
}

export function field(object, name) {
  if (!object || typeof object !== "object") return undefined;
  const key = Object.keys(object).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : object[key];
}

// isRequestOpen=1 makes the landing page include open (in-progress) requests, not only issued permits.
const landingParams = (emiratesId) => ({ emiratesId, isRequestOpen: 1 });

const vehicleNumberPattern = /^[0-9]{1,8}$/;
const plateCodePattern = /^[0-9]{1,4}$/;
const vehicleRegistrationPath = "ADPolice/vehicle/platecombination";

/** The vehicleDetails entries of a permit request, whatever envelope the response uses. */
export function findVehicles(details) {
  const [record] = findPermits(details);
  const vehicles = field(record, "vehicleDetails");
  return Array.isArray(vehicles) ? vehicles.filter((vehicle) => vehicle && typeof vehicle === "object") : [];
}

/**
 * The AD Police plate-combination query for one permit vehicle (plateNumber, plateSource, plateKind,
 * plateColor), or null when its plate details are incomplete. Accepts the ...Code spellings too.
 */
export function plateQuery(vehicle) {
  const text = (...names) => {
    const value = names.map((name) => field(vehicle, name)).find((candidate) => candidate !== undefined && candidate !== null);
    return value === undefined ? "" : String(value).trim();
  };
  const query = {
    plateNumber: text("plateNumber"),
    plateSourceCode: text("plateSourceCode", "plateSource"),
    plateKindCode: text("plateKindCode", "plateKind"),
    plateColorCode: text("plateColorCode", "plateColor"),
  };
  const complete = vehicleNumberPattern.test(query.plateNumber) &&
    [query.plateSourceCode, query.plateKindCode, query.plateColorCode].every((code) => plateCodePattern.test(code));
  return complete ? query : null;
}

export function createTammClient(config, { fetchImpl = globalThis.fetch, now = () => Date.now(), notConfiguredCode = "not-configured" } = {}) {
  let cached = null;
  let pending = null;

  async function send(path, params, headers) {
    if (!config) throw new TammError(notConfiguredCode);
    if (!readOnlyPaths.has(path)) throw new TammError("not-read-only");
    const url = new URL(`${config.baseUrl}/${path}`);
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, String(value));
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        headers: { Accept: "application/json", Authorization: `Basic ${config.basicAuth}`, ...headers },
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      throw new TammError(error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "unreachable");
    }
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > maxResponseBytes) throw new TammError("invalid-response", response.status);
    const text = await response.text().catch(() => {
      throw new TammError("invalid-response", response.status);
    });
    if (text.length > maxResponseBytes) throw new TammError("invalid-response", response.status);
    if (response.status === 401 || response.status === 403) throw new TammError("auth-failed", response.status);
    if (response.status === 404) throw new TammError("not-found", response.status);
    if (!response.ok) throw new TammError("upstream-error", response.status);
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch {
      // The token endpoint may answer with a bare string.
      if (path === "getAuthToken") return text;
      throw new TammError("invalid-response", response.status);
    }
  }

  async function token(force = false) {
    if (!force && cached && cached.expiresAt > now()) return cached.value;
    pending ??= send("getAuthToken", null, {}).then((body) => {
      const value = findToken(body);
      if (!value) throw new TammError("token-missing");
      cached = { value, expiresAt: now() + tokenLifetimeMs(body) };
      return value;
    }).finally(() => {
      pending = null;
    });
    return pending;
  }

  /** Calls an API that needs the AuthHeader token, refreshing the token once if it was rejected. */
  async function call(path, params) {
    try {
      return await send(path, params, { AuthHeader: await token() });
    } catch (error) {
      if (!(error instanceof TammError) || error.code !== "auth-failed") throw error;
      cached = null;
      return send(path, params, { AuthHeader: await token(true) });
    }
  }

  const settle = (promise) => promise.then((data) => ({ data }), (error) => ({
    error: error instanceof TammError ? error.code : "upstream-error",
  }));

  /**
   * The AD Police registration of every vehicle on a permit, from its plate details. `cache` shares
   * lookups of the same plate within one search. Vehicles with incomplete plate details get null.
   */
  function vehicleRegistrations(details, cache) {
    const vehicles = "data" in details ? findVehicles(details.data) : [];
    return Promise.all(vehicles.map(async (vehicle) => {
      const query = plateQuery(vehicle);
      const trafficNumber = field(vehicle, "trafficNumber");
      const base = { ...(query ?? { plateNumber: String(field(vehicle, "plateNumber") ?? "") }), trafficNumber: trafficNumber ? String(trafficNumber) : null };
      if (!query) return { ...base, registration: null };
      const key = Object.values(query).join("|");
      if (!cache.has(key)) cache.set(key, settle(call(vehicleRegistrationPath, query)));
      return { ...base, registration: await cache.get(key) };
    }));
  }

  return {
    configured: Boolean(config),
    token,
    landingPage: (emiratesId) => call("parkingPermitLandingPage", landingParams(emiratesId)),
    permitRequest: (zhoApplicationId, attachments = true) =>
      call("getParkingPermitRequest", { IsAttachmentRequired: attachments ? 1 : 0, zhoApplicationId }),
    podDetails: (emiratesId) => call("getPODDetails", { emiratesId }),
    vehicleRegistration: (query) => call(vehicleRegistrationPath, query),

    /** AD Police registration for a plate combination written in an issue. A failure is reported, not thrown. */
    async lookupVehicle(input) {
      const query = plateQuery(input);
      if (!query) throw new TammError("invalid-plate");
      return { ...query, trafficNumber: input.trafficNumber ?? null, registration: await settle(call(vehicleRegistrationPath, query)) };
    },

    /**
     * Landing page for an Emirates ID, then — for every permit found in it — the permit request
     * details, and the PoD details of every distinct beneficiary (or of the person looked up when
     * they have no permits). A failure in one detail call is
     * reported next to that permit or beneficiary instead of failing the whole lookup.
     */
    async lookup(emiratesIdInput, { attachments = true } = {}) {
      const emiratesId = normalizeEmiratesId(emiratesIdInput);
      if (!emiratesId) throw new TammError("invalid-emirates-id");
      // "Not found" from the landing page means this person has no permits, not a failed lookup.
      const landing = await call("parkingPermitLandingPage", landingParams(emiratesId)).catch((error) => {
        if (error instanceof TammError && error.code === "not-found") return null;
        throw error;
      });
      const found = findPermits(landing);
      const registrations = new Map();
      const permits = await Promise.all(found.map(async (summary) => {
        const zhoApplicationId = String(field(summary, "zhoApplicationId"));
        const beneficiary = normalizeEmiratesId(String(field(summary, "beneficiaryEmiratesId") ?? ""));
        const details = await settle(call("getParkingPermitRequest", { IsAttachmentRequired: attachments ? 1 : 0, zhoApplicationId }));
        return { zhoApplicationId, beneficiaryEmiratesId: beneficiary, summary, details, vehicles: await vehicleRegistrations(details, registrations) };
      }));
      // PoD details for every beneficiary; with no permits, for the looked-up person themselves,
      // so the PoD card can always be shown (with "no data found" when there is none).
      const fromPermits = [...new Set(permits.map((permit) => permit.beneficiaryEmiratesId).filter(Boolean))];
      const beneficiaries = fromPermits.length ? fromPermits : [emiratesId];
      const pod = Object.fromEntries(await Promise.all(beneficiaries.map(async (id) =>
        [id, await settle(call("getPODDetails", { emiratesId: id }))])));
      return { emiratesId, landing, permits, pod };
    },

    /**
     * Permit request details for an application ID written in an issue, then the PoD details of the
     * beneficiary named in those details. "Not found" for the application is a result (no data), not a failure.
     */
    async lookupApplication(applicationIdInput, { attachments = true } = {}) {
      const zhoApplicationId = normalizeApplicationId(applicationIdInput);
      if (!zhoApplicationId) throw new TammError("invalid-application-id");
      const details = await settle(call("getParkingPermitRequest", { IsAttachmentRequired: attachments ? 1 : 0, zhoApplicationId }));
      const vehicles = await vehicleRegistrations(details, new Map());
      const [record] = "data" in details ? findPermits(details.data) : [];
      const beneficiaryEmiratesId = normalizeEmiratesId(String(field(record, "beneficiaryEmiratesId") ?? ""));
      const pod = beneficiaryEmiratesId
        ? { [beneficiaryEmiratesId]: await settle(call("getPODDetails", { emiratesId: beneficiaryEmiratesId })) }
        : {};
      return { applicationId: zhoApplicationId, permit: { zhoApplicationId, beneficiaryEmiratesId, summary: null, details, vehicles }, pod };
    },
  };
}
