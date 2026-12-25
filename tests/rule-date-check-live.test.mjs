// The date check alone against the real local model (Ollama on 127.0.0.1): code's reading plus the separate date call,
// over the fresh wordings in both directions. A date rule must be blocked or asked about, never allowed; an ordinary
// rule must be allowed or asked about, never blocked. One short call per rule, no translation. Runs only with
// PORTAL_LIVE_MODEL=1 (npm run test:live), and then fails when Ollama is unreachable. PORTAL_DATE_CHECK_REPORT=<file>
// also writes the table.
import { writeFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import * as localModels from "../src/server/ollama-local.mjs";
import { createRuleService } from "../src/server/rule-service.ts";
import { freshDateRules, freshOrdinaryRules } from "./date-fresh-wordings.ts";
import { isLive, requireLiveModel } from "./live-model.mjs";

const suiteTimeoutMs = 1_200_000;
const unusedStore = new Proxy({}, { get: () => () => { throw new Error("The live check doesn't use the store."); } });
const service = createRuleService(unusedStore, localModels, (name) => name);
const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");

beforeAll(async () => {
  if (isLive) await requireLiveModel();
});

it.skipIf(!isLive)("never allows a date rule and never blocks an ordinary one", async () => {
  const rows = [];
  for (const [list, isDated] of [[freshDateRules, true], [freshOrdinaryRules, false]]) {
    for (const text of list) {
      const dates = await service.checkDates("Rule", text);
      const question = dates.asked.find(({ sentence }) => sentence === text);
      const kind = dates.blocked.includes(text) ? "blocked" : question ? "asked" : "allowed";
      const wrong = isDated ? kind === "allowed" : kind === "blocked";
      rows.push({ text, isDated, kind, wrong, reason: question?.reason ?? "", reached: dates.modelReached });
    }
  }
  const count = (isDated, kind) => rows.filter((row) => row.isDated === isDated && row.kind === kind).length;
  const summary = `Date rules: ${count(true, "blocked")} blocked, ${count(true, "asked")} asked, ${count(true, "allowed")} allowed. ` +
    `Ordinary rules: ${count(false, "allowed")} allowed, ${count(false, "asked")} asked, ${count(false, "blocked")} blocked.`;
  const table = [summary, "", "| Rule | Expected | Result | Why asked |", "|---|---|---|---|",
    ...rows.map((row) => `| ${cell(row.text)} | ${row.isDated ? "dated" : "ordinary"} | ${row.wrong ? "FAIL " : ""}${row.kind} | ${cell(row.reason)} |`)].join("\n");
  if (process.env.PORTAL_DATE_CHECK_REPORT) writeFileSync(process.env.PORTAL_DATE_CHECK_REPORT, `${table}\n`);
  console.log(table);
  expect(rows.filter((row) => !row.reached).map(({ text }) => text)).toEqual([]);
  expect(rows.filter((row) => row.wrong).map(({ text, kind }) => `${kind}: ${text}`)).toEqual([]);
}, suiteTimeoutMs);
