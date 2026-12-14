// The action and subject in a masked issue, used to select rules for a request type.
export type RuleIntent = "modify" | "renew" | "apply";
export type RuleTopic = "permit-apply" | "permit-renew" | "permit-modify" | "pod-renew";

type IntentPatterns = readonly (readonly [RuleIntent, RegExp])[];

// Words that name an action outright.
const specificIntents: IntentPatterns = [
  ["modify", /\b(?:modify|modification|edit|replace|replacement|change)\b/i],
  ["renew", /\b(?:renew|renewal|renewing)\b/i],
  ["apply", /\b(?:apply|applies|applying|submit)\b/i],
];
// Words that often mean something else: "any update on my renewal?", "application [APPLICATION_ID]".
const genericIntents: IntentPatterns = [
  ["modify", /\bupdate\b/i],
  ["apply", /\bapplication\b/i],
];

function firstIntent(text: string, patterns: IntentPatterns): RuleIntent | null {
  return patterns.map(([kind, pattern]) => ({ kind, index: text.search(pattern) }))
    .filter(({ index }) => index >= 0)
    .sort((a, b) => a.index - b.index)[0]?.kind ?? null;
}

/** The first action named in the text. A generic word ("update", "application") counts only when no specific one is named. */
export function intent(text: string): RuleIntent | null {
  return firstIntent(text, specificIntents) ?? firstIntent(text, genericIntents);
}

export function subject(text: string): "permit" | "pod" | null {
  // "People of Determination parking permit" names a permit, not two services.
  const namedService = text.replace(/\b(?:PoD|People of Determination)\s+(?=parking\s+permit\b)/gi, "");
  const permit = /\b(?:parking|permit)\b/i.test(text);
  const pod = /\b(?:PoD|People of Determination|card)\b/i.test(namedService);
  return permit === pod ? null : permit ? "permit" : "pod";
}

/** Detects the supported request type, leaving uncertain cases for the agent to choose. */
export function detectTopic(text: string): RuleTopic | null {
  const action = intent(text);
  const service = subject(text);
  if (action === "apply") return service === "permit" ? "permit-apply" : null;
  if (action === "renew") return service === "permit" ? "permit-renew" : service === "pod" ? "pod-renew" : null;
  if (action === "modify") return service === "permit" ? "permit-modify" : null;
  return null;
}
