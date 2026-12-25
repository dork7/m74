#!/usr/bin/env node
// Runs the permit lookup chain against the configured TAMM/ZHO API and prints the *structure* of
// each response (field names, types, array sizes) with personal values masked, so responses can be
// analysed without copying citizen data into terminals, logs or chats. Credentials and tokens are never printed.
// The output holds no values, so it can be pasted into an issue (check it first). See `usage` for the options;
// TAMM_ENV=production probes production, which only allows lookups (readOnlyPaths).
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  createTammClient, field, findVehicles, loadEnvFile, normalizeApplicationId, normalizeEmiratesId, plateQuery,
  readTammConfig, TammError, tammErrorMessages,
} from "../src/server/tamm-client.mjs";
import { createEnvironmentClients, productionNotConfiguredCode, startingEnvironment } from "../src/server/tamm-environments.mjs";

// Values of these keys are short, non-personal codes worth seeing (e.g. "Approved").
const showValueKeys = /(status|stage|state|result|success|statuscode|responsecode|errorcode|message_?code)$/i;
// Plate source, kind and colour codes and their names (e.g. plateColorCode, plateKindNameEn) are not personal.
const plateCodeKeys = /^plate_?(source|kind|colou?r)(_?code)?(_?(name|desc(ription)?)(_?(en|ar))?)?$/i;
// Personal values printed as type and presence only, without even their length: traffic, TC and plate numbers
// (also written "No"), Emirates IDs and names, with an optional language suffix (plateNumberEn, ownerNameEnglish).
const presenceOnlyKeys = /(traffic_?(number|no)|tc_?(number|no)|plate_?(number|no)|emirates_?id|name)(_?(en|ar|english|arabic))?$/i;

const shownKey = (key) => showValueKeys.test(key) || plateCodeKeys.test(key);

const isBlank = (value) => value === null || value === undefined || value === "";

/** All keys of the items; each key keeps a non-empty value when any item has one, so "present" wins over "". */
function mergeItems(items) {
  return items.reduce((merged, item) => ({
    ...merged,
    ...Object.fromEntries(Object.entries(item).filter(([key, value]) => !(key in merged) || (isBlank(merged[key]) && !isBlank(value)))),
  }), {});
}

export function describe(value, key = "", depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (!value.length) return "[] (empty)";
    // Merge the keys of all items so optional fields show up too.
    const sample = value.every((item) => item && typeof item === "object" && !Array.isArray(item))
      ? mergeItems(value) : value[0];
    return `array(${value.length}) of ${describe(sample, key, depth + 1)}`;
  }
  if (typeof value === "object") {
    if (depth > 7) return "{…}";
    const pad = "  ".repeat(depth + 1);
    const entries = Object.entries(value).map(([inner, innerValue]) => `${pad}${inner}: ${describe(innerValue, inner, depth + 1)}`);
    return entries.length ? `{\n${entries.join("\n")}\n${"  ".repeat(depth)}}` : "{}";
  }
  if (typeof value === "boolean") return `boolean (${value})`;
  if (typeof value === "number") return shownKey(key) ? `number (${value})` : "number";
  const text = String(value);
  if (shownKey(key) && text.length <= 40 && !/[0-9]{5,}|@/.test(text)) return `string ("${text}")`;
  if (/^784[0-9]{12}$/.test(text.replace(/-/g, ""))) return "string <Emirates ID>";
  if (presenceOnlyKeys.test(key)) return text ? "string (present)" : 'string ""';
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?/.test(text) || /^\d{2}[/-]\d{2}[/-]\d{4}/.test(text)) return "string <date>";
  if (/^https?:\/\//i.test(text)) return "string <URL>";
  if (/@/.test(text) && /\.[a-z]{2,}$/i.test(text)) return "string <email>";
  if (/^(\+?971|0)\d{8,9}$/.test(text.replace(/[\s-]/g, ""))) return "string <phone>";
  if (text.length > 200 && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) return `string <base64, ${text.length} chars>`;
  if (!text) return 'string ""';
  return `string (${text.length} chars)`;
}

export const usage = [
  "Usage: npm run tamm:probe -- <emiratesId> [--no-attachments]",
  "       npm run tamm:probe -- --application <id> [--no-attachments]",
  "       npm run tamm:probe -- --plate <number> --source <code> --kind <code> --color <code>",
].join("\n");

const probeOptions = {
  application: { type: "string" },
  plate: { type: "string" },
  source: { type: "string" },
  kind: { type: "string" },
  color: { type: "string" },
  "no-attachments": { type: "boolean" },
};

/** What to probe, from the command line; null for anything unknown, missing, mixed or malformed. */
export function parseProbeArgs(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, options: probeOptions, allowPositionals: true, strict: true });
  } catch {
    return null;
  }
  const { values, positionals } = parsed;
  const attachments = !values["no-attachments"];
  const plateFlags = ["plate", "source", "kind", "color"].filter((name) => values[name] !== undefined);
  const modes = [positionals.length > 0, values.application !== undefined, plateFlags.length > 0].filter(Boolean).length;
  if (modes !== 1 || positionals.length > 1) return null;
  if (plateFlags.length) {
    if (values["no-attachments"]) return null;
    const query = plateQuery({ plateNumber: values.plate, plateSource: values.source, plateKind: values.kind, plateColor: values.color });
    return query ? { mode: "plate", query } : null;
  }
  if (values.application !== undefined) {
    const applicationId = normalizeApplicationId(values.application);
    return applicationId ? { mode: "application", applicationId, attachments } : null;
  }
  const emiratesId = normalizeEmiratesId(positionals[0]);
  return emiratesId ? { mode: "emirates-id", emiratesId, attachments } : null;
}

const settle = (promise) => promise.then((data) => ({ data }), (error) => ({
  error: error instanceof TammError ? error.code : "upstream-error",
}));

const showResult = (result) => result.error ? `ERROR ${result.error}: ${tammErrorMessages[result.error]}` : describe(result.data);

/** Each vehicle's trafficNumber presence (never its value) and the structure of its AD Police registration. */
function printVehicles(vehicles, out) {
  if (!vehicles.length) {
    out("-- No vehicles in this permit request --\n");
    return;
  }
  vehicles.forEach((vehicle, index) => {
    out(`-- Vehicle ${index + 1}: trafficNumber ${vehicle.trafficNumber ? "present" : "missing"} --`);
    out(`ADPolice/vehicle/platecombination: ${vehicle.registration
      ? showResult(vehicle.registration) : "not called (plate details incomplete)"}\n`);
  });
}

/** The AD Police registration of each vehicle in a permit request; the same plate is looked up once. */
function vehicleRegistrations(client, details) {
  const cache = new Map();
  const vehicles = "data" in details ? findVehicles(details.data) : [];
  return Promise.all(vehicles.map(async (vehicle) => {
    const trafficNumber = Boolean(field(vehicle, "trafficNumber"));
    const query = plateQuery(vehicle);
    if (!query) return { trafficNumber, registration: null };
    const key = Object.values(query).join("|");
    if (!cache.has(key)) cache.set(key, settle(client.vehicleRegistration(query)));
    return { trafficNumber, registration: await cache.get(key) };
  }));
}

async function probeEmiratesId(client, { emiratesId, attachments }, out) {
  const result = await client.lookup(emiratesId, { attachments });
  out(`== parkingPermitLandingPage: ${result.permits.length} permit(s) found ==\n${describe(result.landing)}\n`);
  result.permits.forEach((permit, index) => {
    out(`== Permit ${index + 1}: beneficiary EID ${permit.beneficiaryEmiratesId ? "present" : "missing"} ==`);
    out(`-- getParkingPermitRequest --\n${showResult(permit.details)}\n`);
    printVehicles(permit.vehicles, out);
  });
  Object.values(result.pod).forEach((pod, index) => {
    out(`== getPODDetails for beneficiary ${index + 1} ==\n${showResult(pod)}\n`);
  });
}

async function probeApplication(client, { applicationId, attachments }, out) {
  const details = await settle(client.permitRequest(applicationId, attachments));
  out(`== getParkingPermitRequest for the application ==\n${showResult(details)}\n`);
  printVehicles(await vehicleRegistrations(client, details), out);
}

async function probePlate(client, { query }, out) {
  const registration = await settle(client.vehicleRegistration(query));
  out(`== ADPolice/vehicle/platecombination ==\n${showResult(registration)}\n`);
}

const probes = { "emirates-id": probeEmiratesId, application: probeApplication, plate: probePlate };

/** Runs one probe and returns the exit code. Tokens and credentials are never passed to `out` or `err`. */
export async function runProbe(options, { client, environment, out = console.log, err = console.error, now = Date.now }) {
  out(`Environment: ${environment}`);
  if (!client.configured) {
    err(tammErrorMessages[environment === "production" ? productionNotConfiguredCode : "not-configured"]);
    return 2;
  }
  const started = now();
  try {
    await client.token();
    out(`Token: received (${now() - started} ms)\n`);
    await probes[options.mode](client, options, out);
    out(`Done in ${now() - started} ms.`);
    return 0;
  } catch (error) {
    const code = error instanceof TammError ? error.code : "upstream-error";
    err(`ERROR ${code}${error?.status ? ` (HTTP ${error.status})` : ""}: ${tammErrorMessages[code]}`);
    return 1;
  }
}

async function main() {
  const options = parseProbeArgs(process.argv.slice(2));
  if (!options) {
    console.error(usage);
    process.exit(2);
  }
  const root = join(import.meta.dirname, "..");
  loadEnvFile(root);
  const environment = startingEnvironment(process.env.TAMM_ENV);
  const client = createEnvironmentClients({ root, readConfig: readTammConfig, createClient: createTammClient }).clientFor(environment);
  process.exitCode = await runProbe(options, { client, environment });
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await main();
