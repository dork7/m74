import { expect, it } from "vitest";
import { detectTopic, intent, subject } from "../src/rule-topic.ts";

it.each([
  ["I want to renew my parking permit", "permit-renew"],
  ["Please change the vehicle on my permit", "permit-modify"],
  ["My PoD card renewal fails", "pod-renew"],
  ["I want to apply for a People of Determination parking permit", "permit-apply"],
  ["The page shows an error", null],
  ["Please renew my card", "pod-renew"],
  ["Please renew my permit and PoD card", null],
  ["I want to apply for a PoD card", null],
  ["My PoD card application ID [APPLICATION_ID] shows an error", null],
  ["The application crashes on login", null],
  ["Please change my vehicle", null],
  ["Please update my PoD card", null],
])("detects the topic of %s as %s", (text, topic) => {
  expect(detectTopic(text)).toBe(topic);
});

it("keeps the existing first-action and subject patterns", () => {
  expect(intent("Apply for a permit, then renew it")).toBe("apply");
  expect(intent("I need a replacement card")).toBe("modify");
  expect(subject("PoD card parking permit")).toBeNull();
  expect(subject("People of Determination parking permit")).toBe("permit");
  expect(subject("No service was named")).toBeNull();
});
