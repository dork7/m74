import { expect, it } from "vitest";
import { detectTopic } from "../src/rule-topic";

it.each([
  ["I want to renew my parking permit", "permit-renew"],
  ["Please change the vehicle on my permit", "permit-modify"],
  ["My PoD card renewal fails", "pod-renew"],
  ["I want to apply for a People of Determination parking permit", "permit-apply"],
  ["The page shows an error", null],
])("%s → %s", (text, topic) => {
  expect(detectTopic(text)).toBe(topic);
});
