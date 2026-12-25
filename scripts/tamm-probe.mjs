#!/usr/bin/env node
// Runs the permit lookup chain against the configured TAMM/ZHO API and prints the *structure* of
// each response (field names, types, array sizes) with personal values masked, so responses can be
// analysed without copying citizen data into terminals, logs or chats. Credentials and tokens are never printed.
// Usage: npm run tamm:probe -- <emiratesId> [--no-attachments]   (TAMM_ENV=production probes production)
import { join } from "node:path";
import { createTammClient, loadEnvFile, normalizeEmiratesId, readTammConfig, TammError, tammErrorMessages } from "../src/server/tamm-client.mjs";
import { createEnvironmentClients, productionNotConfiguredCode, startingEnvironment } from "../src/server/tamm-environments.mjs";

// Values of these keys are short, non-personal codes worth seeing (e.g. "Approved").
const showValueKeys = /(status|stage|state|result|success|statuscode|responsecode|errorcode|message_?code)$/i;

export function describe(value, key = "", depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (!value.length) return "[] (empty)";
    // Merge the keys of all items so optional fields show up too.
    const sample = value.every((item) => item && typeof item === "object" && !Array.isArray(item))
      ? Object.assign({}, ...value) : value[0];
    return `array(${value.length}) of ${describe(sample, key, depth + 1)}`;
  }
  if (typeof value === "object") {
    if (depth > 7) return "{…}";
    const pad = "  ".repeat(depth + 1);
    const entries = Object.entries(value).map(([inner, innerValue]) => `${pad}${inner}: ${describe(innerValue, inner, depth + 1)}`);
    return entries.length ? `{\n${entries.join("\n")}\n${"  ".repeat(depth)}}` : "{}";
  }
  if (typeof value === "boolean") return `boolean (${value})`;
  if (typeof value === "number") return showValueKeys.test(key) ? `number (${value})` : "number";
  const text = String(value);
  if (showValueKeys.test(key) && text.length <= 40 && !/[0-9]{5,}|@/.test(text)) return `string ("${text}")`;
  if (/^784[0-9]{12}$/.test(text.replace(/-/g, ""))) return "string <Emirates ID>";
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?/.test(text) || /^\d{2}[/-]\d{2}[/-]\d{4}/.test(text)) return "string <date>";
  if (/^https?:\/\//i.test(text)) return "string <URL>";
  if (/@/.test(text) && /\.[a-z]{2,}$/i.test(text)) return "string <email>";
  if (/^(\+?971|0)\d{8,9}$/.test(text.replace(/[\s-]/g, ""))) return "string <phone>";
  if (text.length > 200 && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) return `string <base64, ${text.length} chars>`;
  if (!text) return 'string ""';
  return `string (${text.length} chars)`;
}

async function main() {
  const args = process.argv.slice(2);
  const emiratesId = normalizeEmiratesId(args.find((arg) => !arg.startsWith("--")) ?? "");
  if (!emiratesId) {
    console.error("Usage: npm run tamm:probe -- <emiratesId> [--no-attachments]");
    process.exit(2);
  }
  const root = join(import.meta.dirname, "..");
  loadEnvFile(root);
  const environment = startingEnvironment(process.env.TAMM_ENV);
  const client = createEnvironmentClients({ root, readConfig: readTammConfig, createClient: createTammClient }).clientFor(environment);
  console.log(`Environment: ${environment}`);
  if (!client.configured) {
    console.error(tammErrorMessages[environment === "production" ? productionNotConfiguredCode : "not-configured"]);
    process.exit(2);
  }
  const started = Date.now();
  try {
    await client.token();
    console.log(`Token: received (${Date.now() - started} ms)\n`);
    const result = await client.lookup(emiratesId, { attachments: !args.includes("--no-attachments") });
    console.log(`== parkingPermitLandingPage: ${result.permits.length} permit(s) found ==\n${describe(result.landing)}\n`);
    result.permits.forEach((permit, index) => {
      console.log(`== Permit ${index + 1}: beneficiary EID ${permit.beneficiaryEmiratesId ? "present" : "missing"} ==`);
      console.log(`-- getParkingPermitRequest --\n${permit.details.error
        ? `ERROR ${permit.details.error}: ${tammErrorMessages[permit.details.error]}` : describe(permit.details.data)}\n`);
    });
    Object.values(result.pod).forEach((pod, index) => {
      console.log(`== getPODDetails for beneficiary ${index + 1} ==\n${pod.error
        ? `ERROR ${pod.error}: ${tammErrorMessages[pod.error]}` : describe(pod.data)}\n`);
    });
    console.log(`Done in ${Date.now() - started} ms.`);
  } catch (error) {
    const code = error instanceof TammError ? error.code : "upstream-error";
    console.error(`ERROR ${code}${error?.status ? ` (HTTP ${error.status})` : ""}: ${tammErrorMessages[code]}`);
    process.exitCode = 1;
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await main();
