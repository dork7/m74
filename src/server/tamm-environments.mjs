// Permit-service (TAMM/ZHO and AD Police) settings per environment, and one client per environment.
//
// staging:    .env.staging when it exists (TAMM_* variables set in the shell still win). Without it, the
//             process environment after .env is loaded: exactly the settings that worked before.
// production: .env.production only. The shell and .env never fill it in, so staging values can't leak
//             into a production call.
//
// Each environment gets its own client, so tokens are cached per environment and never mixed.
// Settings files are re-read on every clientFor() call; a client is kept while its settings are unchanged.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export const environments = ["staging", "production"];
export const defaultEnvironment = "staging";
export const environmentLabels = { staging: "Staging", production: "Production" };
// Error code for a production call without settings; its message is tammErrorMessages[code] in the client.
export const productionNotConfiguredCode = "production-not-configured";
// Every key the client reads. The owner fills these in .env.production.
export const tammSettingKeys = ["TAMM_BASE_URL", "TAMM_USERNAME", "TAMM_PASSWORD", "TAMM_TIMEOUT_MS"];

// Same set tamm-client.mjs keeps: variables the process started with, before any .env was loaded.
const shellKeys = (globalThis.__portalShellEnvKeys ??= new Set(Object.keys(process.env)));

/** "staging" or "production"; anything else (unset, typo) falls back to staging. */
export function startingEnvironment(value) {
  const name = String(value ?? "").trim().toLowerCase();
  return environments.includes(name) ? name : defaultEnvironment;
}

export const isEnvironment = (value) => environments.includes(value);

// Values copied unchanged from the .example files: such an environment counts as not configured.
const placeholderValue = /-here$/;
const placeholderHost = /\.example$/;

function isPlaceholder(key, value) {
  if (key === "TAMM_BASE_URL") {
    try {
      return placeholderHost.test(new URL(String(value).trim()).hostname);
    } catch {
      return false;
    }
  }
  return placeholderValue.test(String(value).trim());
}

function readFile(path) {
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : null;
}

/**
 * The TAMM_* settings of one environment, as an env-like object for readTammConfig.
 * `env` and `shell` are the process environment and the keys that came from the shell.
 */
export function readEnvironmentSettings(root, name, { env = process.env, shell = shellKeys } = {}) {
  if (!isEnvironment(name)) throw new Error(`Unknown environment: ${name}`);
  const pick = (source, keep = () => true) =>
    Object.fromEntries(tammSettingKeys.filter((key) => source[key] !== undefined && keep(key) && !isPlaceholder(key, source[key]))
      .map((key) => [key, source[key]]));
  if (name === "production") return pick(readFile(join(root, ".env.production")) ?? {});
  const staging = readFile(join(root, ".env.staging"));
  return staging ? { ...pick(staging), ...pick(env, (key) => shell.has(key)) } : pick(env);
}

/**
 * One client per environment, built with the given readTammConfig/createTammClient pair (the Triage POC
 * and Rules portal share poc-rules/tamm-client.mjs; the main portal has src/server/tamm-client.mjs).
 */
export function createEnvironmentClients({ root, readConfig, createClient, env = process.env, shell = shellKeys, clientOptions = {} }) {
  const clients = new Map();
  const configOf = (name) => readConfig(readEnvironmentSettings(root, name, { env, shell }));

  function clientFor(name) {
    if (!isEnvironment(name)) throw new Error(`Unknown environment: ${name}`);
    const config = configOf(name);
    const key = config ? JSON.stringify(config) : "";
    const kept = clients.get(name);
    if (kept && kept.key === key) return kept.client;
    const notConfiguredCode = name === "production" ? productionNotConfiguredCode : undefined;
    const client = withEnvironment(createClient(config, { ...clientOptions, notConfiguredCode }), name);
    clients.set(name, { key, client });
    return client;
  }

  /** Whether each environment has usable settings. Never returns the settings themselves. */
  function status() {
    return Object.fromEntries(environments.map((name) => [name, { configured: Boolean(configOf(name)) }]));
  }

  return { clientFor, status };
}

const withEnvironment = (client, environment) => ({ ...client, environment });
