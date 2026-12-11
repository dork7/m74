/**
 * Input limits shared by the server's validation and the browser's form fields, so the two can't drift.
 * Values are character counts unless the name says otherwise.
 */
export const inputLimits = {
  chatMessage: 300,
  issue: 4000,
  resolution: 2000,
  service: 200,
  caseNumber: 20,
  incident: 16,
  username: 32,
  displayName: 80,
  passwordMin: 10,
  passwordMax: 200,
  resolutionImport: 200000,
  matchText: 600,
} as const;

/** Most Emirates IDs in one pasted issue that are looked up in the permit service. */
export const maxIssueLookups = 3;

/** Most references sent to the local model for an "Explain with local AI" summary. */
export const maxExplainReferences = 3;

/** Largest accepted JSON request body per API route, in characters; other routes get the default. */
export const requestBodyLimits: Readonly<Record<string, number>> = {
  "/api/chat": 4096,
  "/api/resolutions": 16384,
  "/api/permits": 16384,
  "/api/identify": 16384,
  // The pasted text plus one simplified problem (up to inputLimits.matchText) per entry.
  "/api/source-resolutions": 600000,
};
export const defaultRequestBodyLimit = 8192;

/** Applies `inputLimits` to form fields by id: `{ "finder-issue": "issue" }` sets maxLength 4000. */
export function applyInputLimits(root: ParentNode, fields: Record<string, keyof typeof inputLimits>) {
  for (const [id, limit] of Object.entries(fields)) {
    const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
    if (field) field.maxLength = inputLimits[limit];
  }
}
