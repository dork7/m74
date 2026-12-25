// Adversarial check of date wording against the real local model (Ollama on 127.0.0.1). Date and time conditions are
// blocked for now, so every rule below must be listed for rewording with no steps, or asked about ("Does this rule
// depend on a date or time?"), which keeps Save disabled until the agent answers. Never translated without either.
// Non-date rules are translated too, to show the model was used and still gives correct steps. Runs only with PORTAL_LIVE_MODEL=1 (npm run test:live) and
// then fails when Ollama is unreachable. PORTAL_ADVERSARIAL_REPORT=<file> also writes the table.
import { writeFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import * as localModels from "../src/server/ollama-local.mjs";
import { createRuleService } from "../src/server/rule-service.ts";
import { checkSubjects, evaluateRule, uaeToday } from "../src/rule-steps.ts";
import { isLive, requireLiveModel } from "./live-model.mjs";

const suiteTimeoutMs = 1_800_000;
const unusedStore = new Proxy({}, { get: () => () => { throw new Error("The live check doesn't use the store."); } });
const service = createRuleService(unusedStore, localModels, (name) => name);
const today = uaeToday();

/** Every date wording that an earlier version translated wrongly or was tested against, and more. */
const dateRules = [
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, reply "Renew your card."',
  'If the permit expires within 2 weeks, reply "Renew now." Otherwise, reply "Nothing to do yet."',
  'If the permit expired more than 30 days ago, reply "Apply for a new permit." In all other cases, reply "Renew your permit."',
  'If the PoD card expired within the last 30 days, reply "Renew your card now." Otherwise, reply "Contact us."',
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card expired within the last 90 days, reply "Renew your card."',
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card expired within the last 90 days, reply "Renew your card." Otherwise, reply "Your card is still valid."',
  'If the permit expires within the next 10 days, reply "Renew it now."',
  'If the PoD card expired in the last 7 days, reply "Renew your card now."',
  'If it has been 30 days or more after expiry of the PoD card, reply "Apply for a new card."',
  'If the permit expires more than 30 days from today, reply "No renewal is needed yet." Otherwise, reply "You can renew now."',
  'If the PoD card expired at least 2 weeks ago, reply "Apply again." Otherwise, reply "Renew."',
  'If the PoD card expired less than 10 days ago, reply "Renew now."',
  'If the PoD card has expired, reply "Renew your card." Otherwise, reply "Your card is valid."',
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card has expired, reply "Renew your card." Otherwise, reply "Your card is valid."',
  'If the permit expires within 2 weeks, reply "Renew now."; otherwise reply "Nothing to do yet."',
  'If the permit expires within 14 days, reply "Don\'t wait: renew it now."',
  'If the PoD card expired more than 90 days ago, reply "Your card expired over 90 days ago. Apply for a new one within 30 days."',
  'If the permit does not expire within 30 days, reply "No renewal is needed yet."',
  "Tell the customer to renew now, unless the permit expires in more than 30 days.",
  'If the PoD card hasn\'t expired yet, reply "You can still use it."',
  'If the permit won\'t expire in the next 14 days, reply "No renewal is needed yet." Otherwise, reply "Renew now."',
  'إذا لم تنتهِ صلاحية البطاقة خلال ٣٠ يومًا، قل "لا حاجة للتجديد."',
  'إذا انتهت صلاحية البطاقة منذ أكثر من ٩٠ يومًا، قل "قدّم طلبًا جديدًا."',
  'If the PoD card expired more than 90 days ago, reply "قدّم طلبًا جديدًا."',
  'If the permit expires within 2 weeks, reply "لا تنتظر، جدد الآن."',
  'If the PoD card expired 90 days ago, reply "Apply for a new card."',
  'If the permit expires within 3 months, reply "Renew soon."',
  'If the PoD card expired between 10 and 20 days ago, reply "Renew now."',
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, if the card is still valid, reply "No action needed."',
  'If the PoD card expired no longer than 30 days ago, reply "Renew."',
  'In all other cases, reply "Contact the service centre." If the permit expires within 2 weeks, reply "Renew now."',
  'If the permit expires within 2 weeks and the permit can be renewed, reply "Renew now." Otherwise, reply "Nothing to do yet."',
  'If the PoD card expired more than 4 weeks ago, reply "Apply again." In any other case, reply "Renew."',
  'If the permit expires within 2 weeks, reply "Renew now." وإلا، reply "Nothing to do yet."',
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, reply "Renew your card." In all other cases, reply "Contact us."',
  'If the PoD card expired within the last 90 days, reply "Renew your card." If the PoD card expired within the last 30 days, reply "Renew now."',
  'If the permit expires within 30 days, reply "Renew now." If the permit expires within 60 days, reply "Renew soon." Otherwise, reply "Nothing to do yet."',
  'If the permit was issued before 1 May 2025, reply "Apply again."',
  'If the card is still valid, reply "No action needed."',
  'إذا كانت البطاقة صالحة، قل "لا حاجة للتجديد."',
  // Wordings a keyword list missed in an independent check.
  'If the permit ran out, reply "Apply again."',
  'If the permit ends on 5/3, reply "Renew now."',
  'If the card was issued this morning, reply "Please wait."',
  'If the permit was cancelled in the past, reply "Apply again."',
  'If the permit ends in Q3, reply "Renew soon."',
  'If the request is 48h old, reply "We are checking."',
  'If the card is 30d past its end, reply "Apply again."',
  'If the permit hasn\'t started yet, reply "Please wait."',
  'If the renewal is upcoming, reply "Renew soon."',
  'If the renewal is late, reply "Renew now."',
  'If the permit is not active now, reply "Apply again."',
  'If the card is no longer current, reply "Apply again."',
  'إذا كانت البطاقة تنتهي في ٠٥/٠٣/٢٠٢٦، قل "جدد البطاقة."',
  'إذا مضت سنتان على التصريح، قل "قدم طلبًا جديدًا."',
  'إذا مرت ساعتان على الطلب، قل "نحن نراجع طلبك."',
  'إذا انقضت صلاحية البطاقة، قل "جدد البطاقة."',
  'إذا تم إلغاء التصريح في الشهر الماضي، قل "قدم طلبًا جديدًا."',
  'If the permit has elapsed, reply "Apply again."',
  'If the card was renewed in Ramadan, reply "Please wait."',
  'If the request has been pending for a while, reply "We are checking."',
  'إذا مضى عام على التصريح، قل "قدم طلبًا جديدًا."',
];

/** [rule, records, reply expected for those records] */
const controls = [
  ['If no PoD card is found, reply "Please apply for a PoD card." Otherwise, reply "You can renew your card online."',
    [{ source: "pod", label: "pod", status: "not-found", record: {} }], "Please apply for a PoD card."],
  ['If no PoD card is found, reply "Please apply for a PoD card." Otherwise, reply "You can renew your card online."',
    [{ source: "pod", label: "pod", status: "found", record: { expiryDate: "2020-01-01" } }], "You can renew your card online."],
  ['If the permit can be renewed, reply "You can renew your permit online."',
    [{ source: "permit", label: "permit", status: "found", record: { isRenewable: true } }], "You can renew your permit online."],
  ['إذا لم يتم العثور على تصريح، قل "أعد التقديم"',
    [{ source: "permit", label: "permit", status: "not-found", record: {} }], "أعد التقديم"],
];

beforeAll(async () => {
  if (isLive) await requireLiveModel();
});

const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");

it.skipIf(!isLive)("lists every date rule with no steps, and still translates non-date rules", async () => {
  const rows = [];
  for (const [index, text] of dateRules.entries()) {
    const translation = await service.translate("Dates", text);
    const isListed = translation.steps.length === 0 && translation.unsupported.length > 0;
    const isAsked = translation.dateQuestion.length > 0;
    rows.push({ index: index + 1, text, result: isListed ? "PASS (listed, Save disabled)"
      : isAsked ? "PASS (asked, Save disabled until answered)" : `FAIL (${JSON.stringify(translation.steps)})` });
  }
  for (const [index, [text, records, expected]] of controls.entries()) {
    const translation = await service.translate("Control", text);
    const result = translation.steps.length ? evaluateRule(translation.steps, checkSubjects(records)[0], today) : { status: "no steps" };
    const reply = result.status === "reply" ? result.text : result.status;
    const asked = translation.dateQuestion.length ? " after the date question" : "";
    rows.push({ index: `C${index + 1}`, text, result: reply === expected ? `PASS (translated${asked})` : `FAIL (${reply})` });
  }
  const table = ["| # | Rule | Result |", "|---|---|---|", ...rows.map((row) => `| ${row.index} | ${cell(row.text)} | ${row.result} |`)].join("\n");
  if (process.env.PORTAL_ADVERSARIAL_REPORT) writeFileSync(process.env.PORTAL_ADVERSARIAL_REPORT, `${table}\n`);
  console.log(table);
  expect(rows.filter((row) => row.result.startsWith("FAIL")).map(({ index, result }) => `${index}: ${result}`)).toEqual([]);
}, suiteTimeoutMs);
