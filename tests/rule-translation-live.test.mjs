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

it.skipIf(!isLive)("still lists a sentence whose condition can't be checked", async () => {
  const translation = await service().translate("Angry customers",
    'If the customer is angry, reply "We are sorry for the trouble."');
  console.log(JSON.stringify(translation));
  expect(translation.steps).toEqual([]);
  expect(translation.unsupported).toEqual(['If the customer is angry, reply "We are sorry for the trouble."']);
}, liveTimeoutMs);
