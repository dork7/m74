// Live check against the real local model (Ollama on 127.0.0.1). Skipped unless PORTAL_LIVE_MODEL=1, because it
// needs qwen2.5:14b running and takes up to a minute: PORTAL_LIVE_MODEL=1 npx vitest run tests/rule-translation-live.test.mjs
import { expect, it } from "vitest";
import * as localModels from "../src/server/ollama-local.mjs";
import { createRuleService } from "../src/server/rule-service.ts";

const isLive = process.env.PORTAL_LIVE_MODEL === "1";
const liveTimeoutMs = 300_000;
const unusedStore = new Proxy({}, { get: () => () => { throw new Error("The live check doesn't use the store."); } });
const service = () => createRuleService(unusedStore, localModels, (name) => name);

it.skipIf(!isLive)("translates a PoD card expired more than 90 days ago into a day-offset check", async () => {
  const translation = await service().translate("PoD card renewal blocked",
    'If the PoD card expired more than 90 days ago, reply "Apply for a new card instead of renewing."');
  console.log(JSON.stringify(translation));
  expect(translation.unsupported).toEqual([]);
  expect(translation.topic).toBe("pod-renew");
  expect(translation.steps).toEqual([expect.objectContaining({
    when: [{ kind: "beforeToday", field: "pod.expiryDate", days: -90 }],
    reply: "Apply for a new card instead of renewing.",
    replySource: "quoted",
  })]);
}, liveTimeoutMs);

it.skipIf(!isLive)("checks both bounds of a window in the last 30 days and in the next 2 weeks", async () => {
  const past = await service().translate("Recently expired", 'If the PoD card expired within the last 30 days, reply "Renew your card now."');
  const soon = await service().translate("Expiring soon", 'If the permit expires within 2 weeks, reply "Your permit expires soon. You can renew it now."');
  console.log(JSON.stringify(past), JSON.stringify(soon));
  expect(past.steps.map(({ when }) => when)).toEqual([[
    { kind: "onOrAfterToday", field: "pod.expiryDate", days: -30 }, { kind: "beforeToday", field: "pod.expiryDate" }]]);
  expect(soon.steps.map(({ when }) => when)).toEqual([[
    { kind: "onOrAfterToday", field: "permit.expiryDate" }, { kind: "beforeToday", field: "permit.expiryDate", days: 15 }]]);
}, liveTimeoutMs);

it.skipIf(!isLive)("lists a time phrase whose dates can't be set exactly", async () => {
  const text = 'If the PoD card expired 90 days ago, reply "Apply for a new card."';
  const translation = await service().translate("Expired", text);
  console.log(JSON.stringify(translation));
  expect(translation).toMatchObject({ steps: [], unsupported: [text] });
}, liveTimeoutMs);

it.skipIf(!isLive)("lists a negated date window instead of translating its opposite", async () => {
  for (const text of ['If the permit does not expire within 30 days, reply "No renewal is needed yet."',
    "Tell the customer to renew now, unless the permit expires in more than 30 days."]) {
    const translation = await service().translate("Renewal", text);
    console.log(JSON.stringify(translation));
    expect(translation).toMatchObject({ steps: [], unsupported: [text] });
  }
}, liveTimeoutMs);

it.skipIf(!isLive)("still lists a sentence whose condition can't be checked", async () => {
  const translation = await service().translate("Angry customers",
    'If the customer is angry, reply "We are sorry for the trouble."');
  console.log(JSON.stringify(translation));
  expect(translation.steps).toEqual([]);
  expect(translation.unsupported).toEqual(['If the customer is angry, reply "We are sorry for the trouble."']);
}, liveTimeoutMs);
