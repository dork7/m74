/**
 * One date format for the whole workspace: day first, 24-hour, in the agent's own time zone
 * ("18/12/2026, 10:46:46"), so 8 December never reads as 12 August on a US-locale browser.
 */
const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Shown instead of a date that is missing, empty or unreadable. */
export const missingDate = "—";

/** Formats a stored timestamp; never throws, and never turns a missing value into 1 January 1970. */
export function formatDateTime(iso: string | null | undefined) {
  if (typeof iso !== "string" || !iso.trim()) return missingDate;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? missingDate : dateTimeFormat.format(date);
}
