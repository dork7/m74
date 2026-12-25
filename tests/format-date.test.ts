import { expect, it } from "vitest";
import { formatDateTime, missingDate } from "../src/format-date";

/** Local time, so the expectation holds in any time zone the tests run in. */
const local = (...parts: [number, number, number, number, number, number]) => new Date(...parts).toISOString();

it("writes dates day first with a 24-hour time, whatever the browser locale (E2E case M10)", () => {
  expect(formatDateTime(local(2026, 11, 8, 9, 5, 7))).toBe("08/12/2026, 09:05:07");
  expect(formatDateTime(local(2026, 11, 18, 22, 46, 46))).toBe("18/12/2026, 22:46:46");
  expect(formatDateTime(local(2026, 0, 1, 0, 0, 0))).toBe("01/01/2026, 00:00:00");
});

it("shows a dash for a missing, empty or unreadable date instead of throwing or writing 1970", () => {
  for (const value of [null, undefined, "", "   ", "not a date", "2026-13-45T99:00:00Z"]) {
    expect(formatDateTime(value)).toBe(missingDate);
  }
  expect(missingDate).toBe("—");
});
