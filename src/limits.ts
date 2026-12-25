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
  ruleTitle: 120,
  ruleAppliesWhen: 4000,
  ruleMessage: 2000,
  /** One Source resolution entry, after masking and boilerplate removal. */
  sourceResolution: 4000,
  /** Text pasted into Import resolutions: many Source resolutions at once. */
  resolutionImport: 100000,
} as const;

/** Most rules shown for one issue from the text match. */
export const maxRuleMatches = 5;

/** Most Emirates IDs in one pasted issue that are looked up in the permit service. */
export const maxIssueLookups = 3;

/** Most references sent to the local model for an "Explain with local AI" summary. */
export const maxExplainReferences = 3;

/** Largest accepted JSON request body per API route, in characters; other routes get the default. */
export const requestBodyLimits: Readonly<Record<string, number>> = {
  "/api/chat": 4096,
  "/api/resolutions": 16384,
  "/api/permits": 16384,
  // Rule AI checks carry the customer's permit and PoD records (attachments removed in the browser).
  "/api/rules": 65536,
  // Pasted resolutions, with room for JSON escaping of quotes and line breaks.
  "/api/source-resolutions": 2 * inputLimits.resolutionImport + 1024,
};
export const defaultRequestBodyLimit = 8192;

/** Applies `inputLimits` to form fields by id: `{ "finder-issue": "issue" }` sets maxLength 4000. */
export function applyInputLimits(root: ParentNode, fields: Record<string, keyof typeof inputLimits>) {
  for (const [id, limit] of Object.entries(fields)) {
    const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
    if (field) field.maxLength = inputLimits[limit];
  }
}
