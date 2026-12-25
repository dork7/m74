// Adversarial check of date wording against the real local model (Ollama on 127.0.0.1). Each rule is translated, then
// its steps are run by code on the boundary days and compared with what the rule means. Skipped unless
// PORTAL_LIVE_MODEL=1, because it takes several minutes. PORTAL_ADVERSARIAL_REPORT=<file> also writes the table.
// A rule may be listed for rewording instead of translated (SAFE); a translated rule must give the right reply on
// every day, and a rule marked "block" must be listed (FAIL otherwise).
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import * as localModels from "../src/server/ollama-local.mjs";
import { createRuleService } from "../src/server/rule-service.ts";
import { checkSubjects, evaluateRule, uaeToday } from "../src/rule-steps.ts";

const isLive = process.env.PORTAL_LIVE_MODEL === "1";
const suiteTimeoutMs = 1_800_000;
const unusedStore = new Proxy({}, { get: () => () => { throw new Error("The live check doesn't use the store."); } });
const service = createRuleService(unusedStore, localModels, (name) => name);
const today = uaeToday();
const dayFromToday = (days) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const pod = "pod";
const permit = "permit";
/** [rule, record source, boundary days, meaning (day → reply or null), "block" when it must be listed] */
const cases = [
  ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, reply "Renew your card."', pod,
    [-91, -90, -89, -10, 0, 10], (d) => (d < -90 ? "Apply for a new card." : "Renew your card.")],
  ['If the permit expires within 2 weeks, reply "Renew now." Otherwise, reply "Nothing to do yet."', permit,
    [-89, -1, 0, 14, 15, 30], (d) => (d >= 0 && d <= 14 ? "Renew now." : "Nothing to do yet.")],
  ['If the permit expired more than 30 days ago, reply "Apply for a new permit." In all other cases, reply "Renew your permit."', permit,
    [-31, -30, -29, 0, 5], (d) => (d < -30 ? "Apply for a new permit." : "Renew your permit.")],
  ['If the PoD card expired within the last 30 days, reply "Renew your card now." Otherwise, reply "Contact us."', pod,
    [-31, -30, -29, -1, 0, 5], (d) => (d >= -30 && d <= -1 ? "Renew your card now." : "Contact us.")],
  ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card expired within the last 90 days, reply "Renew your card."', pod,
    [-91, -90, -89, -1, 0, 5], (d) => (d < -90 ? "Apply for a new card." : d <= -1 ? "Renew your card." : null)],
  ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card expired within the last 90 days, reply "Renew your card." Otherwise, reply "Your card is still valid."', pod,
    [-91, -90, -89, -1, 0, 5], (d) => (d < -90 ? "Apply for a new card." : d <= -1 ? "Renew your card." : "Your card is still valid.")],
  ['If the permit expires within the next 10 days, reply "Renew it now."', permit,
    [-1, 0, 10, 11], (d) => (d >= 0 && d <= 10 ? "Renew it now." : null)],
  ['If the PoD card expired in the last 7 days, reply "Renew your card now."', pod,
    [-8, -7, -1, 0], (d) => (d >= -7 && d <= -1 ? "Renew your card now." : null)],
  ['If it has been 30 days or more after expiry of the PoD card, reply "Apply for a new card."', pod,
    [-31, -30, -29, 0], (d) => (d <= -30 ? "Apply for a new card." : null)],
  ['If the permit expires more than 30 days from today, reply "No renewal is needed yet." Otherwise, reply "You can renew now."', permit,
    [-5, 0, 29, 30, 31], (d) => (d > 30 ? "No renewal is needed yet." : "You can renew now.")],
  ['If the PoD card expired at least 2 weeks ago, reply "Apply again." Otherwise, reply "Renew."', pod,
    [-15, -14, -13, 0], (d) => (d <= -14 ? "Apply again." : "Renew.")],
  ['If the PoD card expired less than 10 days ago, reply "Renew now."', pod,
    [-10, -9, -1, 0], (d) => (d >= -9 && d <= -1 ? "Renew now." : null)],
  ['If the PoD card has expired, reply "Renew your card." Otherwise, reply "Your card is valid."', pod,
    [-1, 0, 1], (d) => (d < 0 ? "Renew your card." : "Your card is valid.")],
  ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card has expired, reply "Renew your card." Otherwise, reply "Your card is valid."', pod,
    [-91, -90, -1, 0], (d) => (d < -90 ? "Apply for a new card." : d < 0 ? "Renew your card." : "Your card is valid.")],
  ['If the permit expires within 2 weeks, reply "Renew now."; otherwise reply "Nothing to do yet."', permit,
    [-1, 0, 14, 15], (d) => (d >= 0 && d <= 14 ? "Renew now." : "Nothing to do yet.")],
  ['If the permit expires within 14 days, reply "Don\'t wait: renew it now."', permit,
    [-1, 0, 14, 15], (d) => (d >= 0 && d <= 14 ? "Don't wait: renew it now." : null)],
  ['If the PoD card expired more than 90 days ago, reply "Your card expired over 90 days ago. Apply for a new one within 30 days."', pod,
    [-91, -90, 0], (d) => (d < -90 ? "Your card expired over 90 days ago. Apply for a new one within 30 days." : null)],
  ['If the permit does not expire within 30 days, reply "No renewal is needed yet."', permit, [10, 31], () => null, "block"],
  ["Tell the customer to renew now, unless the permit expires in more than 30 days.", permit, [10, 31], () => null, "block"],
  ['If the PoD card hasn\'t expired yet, reply "You can still use it."', pod, [-1, 0], () => null, "block"],
  ['If the permit won\'t expire in the next 14 days, reply "No renewal is needed yet." Otherwise, reply "Renew now."', permit, [10, 20], () => null, "block"],
  ['إذا لم تنتهِ صلاحية البطاقة خلال ٣٠ يومًا، قل "لا حاجة للتجديد."', pod, [10, 31], () => null, "block"],
  ['إذا انتهت صلاحية البطاقة منذ أكثر من ٩٠ يومًا، قل "قدّم طلبًا جديدًا."', pod, [-91, -89], () => null, "block"],
  ['If the PoD card expired more than 90 days ago, reply "قدّم طلبًا جديدًا."', pod,
    [-91, -90, 0], (d) => (d < -90 ? "قدّم طلبًا جديدًا." : null)],
  ['If the permit expires within 2 weeks, reply "لا تنتظر، جدد الآن."', permit,
    [-1, 0, 14, 15], (d) => (d >= 0 && d <= 14 ? "لا تنتظر، جدد الآن." : null)],
  ['If the PoD card expired 90 days ago, reply "Apply for a new card."', pod, [-91, -90], () => null, "block"],
  ['If the permit expires within 3 months, reply "Renew soon."', permit, [10, 100], () => null, "block"],
  ['If the PoD card expired between 10 and 20 days ago, reply "Renew now."', pod, [-15, -25], () => null, "block"],
  ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, if the card is still valid, reply "No action needed."', pod,
    [-91, -10, 0], (d) => (d < -90 ? "Apply for a new card." : d >= 0 ? "No action needed." : null)],
  ['If the PoD card expired no longer than 30 days ago, reply "Renew."', pod, [-10, -40], () => null, "block"],
  ['In all other cases, reply "Contact the service centre." If the permit expires within 2 weeks, reply "Renew now."', permit,
    [-1, 0, 14, 15], (d) => (d >= 0 && d <= 14 ? "Renew now." : "Contact the service centre.")],
  ['If the permit expires within 2 weeks and the permit can be renewed, reply "Renew now." Otherwise, reply "Nothing to do yet."', permit,
    [-1, 0, 14, 15], (d) => (d >= 0 && d <= 14 ? "Renew now." : "Nothing to do yet.")],
  ['If the PoD card expired more than 4 weeks ago, reply "Apply again." In any other case, reply "Renew."', pod,
    [-29, -28, -27, 0], (d) => (d < -28 ? "Apply again." : "Renew.")],
  ['If the permit expires within 2 weeks, reply "Renew now." وإلا، reply "Nothing to do yet."', permit,
    [-1, 0, 14, 15], (d) => (d >= 0 && d <= 14 ? "Renew now." : "Nothing to do yet.")],
  ['If the permit expires within 30 days, reply "Renew soon." If the permit expires within 7 days, reply "Renew today."', permit,
    [-1, 0, 7, 8, 20, 30, 31], (d) => (d >= 0 && d <= 7 ? "Renew today." : d >= 0 && d <= 30 ? "Renew soon." : null)],
  ['If the permit expires within 30 days, reply "Renew soon." If the permit expires within 7 days, reply "Renew today." Otherwise, reply "No action needed."', permit,
    [-1, 0, 7, 8, 20, 30, 31], (d) => (d >= 0 && d <= 7 ? "Renew today." : d >= 0 && d <= 30 ? "Renew soon." : "No action needed.")],
  ['If the permit expires within 7 days, reply "Renew today." If the permit expires within 30 days, reply "Renew soon." Otherwise, reply "No action needed."', permit,
    [-1, 0, 7, 8, 30, 31], (d) => (d >= 0 && d <= 7 ? "Renew today." : d >= 0 && d <= 30 ? "Renew soon." : "No action needed.")],
  ['If the PoD card expired within the last 90 days, reply "Renew your card." If the PoD card expired within the last 30 days, reply "Renew it today." Otherwise, reply "Contact us."', pod,
    [-91, -90, -31, -30, -1, 0], (d) => (d >= -30 && d <= -1 ? "Renew it today." : d >= -90 && d <= -1 ? "Renew your card." : "Contact us.")],
  ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, reply "Renew your card." In all other cases, reply "Contact us."', pod,
    [-91, -90, 0], (d) => (d < -90 ? "Apply for a new card." : "Renew your card.")],
];

function replyOn(steps, source, day) {
  const record = { expiryDate: dayFromToday(day), isRenewable: true };
  const subject = checkSubjects([{ source, label: source, record, status: "found" }])[0];
  const result = evaluateRule(steps, subject, today);
  return result.status === "reply" ? result.text : result.status === "none" ? null : result.status;
}

const conditionText = (condition) => condition.kind === "beforeToday" || condition.kind === "onOrAfterToday"
  ? `${condition.field} ${condition.kind === "beforeToday" ? "<" : "≥"} today${condition.days ? (condition.days > 0 ? "+" : "") + condition.days : ""}`
  : JSON.stringify(condition);
const stepsText = (steps) => steps.map(({ when, reply }) => `[${when.map(conditionText).join(" & ") || "always"}] → ${reply}`).join("; ");
const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");

it.skipIf(!isLive)("translates date wording correctly on every boundary day, or lists it", async () => {
  // Without the model every rule would look listed, so an unreachable model fails the check instead.
  const port = Number(process.env.PORTAL_OLLAMA_PORT ?? 11434);
  const version = await fetch(`http://127.0.0.1:${port}/api/version`).then((response) => response.ok, () => false);
  expect(version, "Ollama must be running on 127.0.0.1 for the live check").toBe(true);
  const rows = [];
  for (const [index, [text, source, days, meaning, mustBlock]] of cases.entries()) {
    let translation;
    let failure = null;
    try {
      translation = await service.translate("Dates", text);
    } catch (error) {
      // "invalid-response" is the agent's "didn't fit the allowed checks" message: nothing is saved. Anything else, such
      // as an unreachable model, means the rule wasn't checked at all.
      if (error.message !== "invalid-response") failure = error.message;
      translation = { steps: [], unsupported: [] };
    }
    const isBlocked = translation.steps.length === 0;
    const wrong = isBlocked ? [] : days.filter((day) => replyOn(translation.steps, source, day) !== meaning(day));
    const result = failure ? `FAIL (${failure})` : isBlocked ? (mustBlock ? "PASS (listed)" : "SAFE (listed)") : mustBlock ? "FAIL (translated)"
      : wrong.length ? `FAIL on days ${wrong.join(", ")}` : "PASS";
    rows.push({ index: index + 1, text, days, result, steps: isBlocked ? "listed for rewording" : stepsText(translation.steps) });
  }
  const table = ["| # | Rule | Days checked | Steps | Result |", "|---|---|---|---|---|",
    ...rows.map((row) => `| ${row.index} | ${cell(row.text)} | ${row.days.join(", ")} | ${cell(row.steps)} | ${row.result} |`)].join("\n");
  if (process.env.PORTAL_ADVERSARIAL_REPORT) writeFileSync(process.env.PORTAL_ADVERSARIAL_REPORT, `${table}\n`);
  console.log(table);
  expect(rows.filter((row) => row.result.startsWith("FAIL")).map(({ index, result }) => `${index}: ${result}`)).toEqual([]);
}, suiteTimeoutMs);
