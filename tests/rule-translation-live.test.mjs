// Live check against the real local model (Ollama on 127.0.0.1). Runs only with PORTAL_LIVE_MODEL=1, because it needs
// qwen2.5:14b and takes a few minutes: npm run test:live. It then fails when Ollama is unreachable.
import { beforeAll, expect, it } from "vitest";
import * as localModels from "../src/server/ollama-local.mjs";
import { createRuleService } from "../src/server/rule-service.ts";
import { isLive, requireLiveModel } from "./live-model.mjs";

const liveTimeoutMs = 300_000;
const unusedStore = new Proxy({}, { get: () => () => { throw new Error("The live check doesn't use the store."); } });
const service = () => createRuleService(unusedStore, localModels, (name) => name);

beforeAll(async () => {
  if (isLive) await requireLiveModel();
});

it.skipIf(!isLive)("translates a non-date rule into checked steps, keeping the quoted reply word for word", async () => {
  const translation = await service().translate("PoD card renewal",
    'If no PoD card is found, reply "We couldn\'t find a PoD card. Please apply for one."');
  console.log(JSON.stringify(translation));
  expect(translation.unsupported).toEqual([]);
  expect(translation.dateQuestion).toEqual([]);
  expect(translation.steps).toEqual([expect.objectContaining({
    when: [{ kind: "found", source: "pod", value: false }],
    reply: "We couldn't find a PoD card. Please apply for one.",
    replySource: "quoted",
  })]);
}, liveTimeoutMs);

it.skipIf(!isLive)("translates a non-date rule with an Otherwise step", async () => {
  const translation = await service().translate("Permit renewal",
    'If the permit can be renewed, reply "You can renew your permit online." Otherwise, reply "Please contact the service centre."');
  console.log(JSON.stringify(translation));
  expect(translation.unsupported).toEqual([]);
  expect(translation.dateQuestion).toEqual([]);
  expect(translation.steps.map(({ when, reply }) => ({ when, reply }))).toEqual([
    { when: [{ kind: "equals", field: "permit.isRenewable", value: true }], reply: "You can renew your permit online." },
    { when: [], reply: "Please contact the service centre." },
  ]);
}, liveTimeoutMs);

it.skipIf(!isLive)("lists every sentence code and the local AI both find a date in, and shows no steps", async () => {
  for (const text of ['If the PoD card expired more than 90 days ago, reply "Apply for a new card instead of renewing."',
    'If the permit does not expire within 30 days, reply "No renewal is needed yet."',
    'إذا انتهت صلاحية البطاقة منذ أكثر من ٩٠ يومًا، قل "قدّم طلبًا جديدًا."']) {
    const translation = await service().translate("Renewal", text);
    console.log(JSON.stringify(translation));
    expect(translation).toMatchObject({ steps: [], unsupported: [text], dateQuestion: [] });
  }
}, liveTimeoutMs);

it.skipIf(!isLive)("still lists a sentence whose condition can't be checked", async () => {
  const translation = await service().translate("Angry customers",
    'If the customer is angry, reply "We are sorry for the trouble."');
  console.log(JSON.stringify(translation));
  expect(translation.steps).toEqual([]);
  expect(translation.unsupported).toEqual(['If the customer is angry, reply "We are sorry for the trouble."']);
}, liveTimeoutMs);
