// The action and subject in a masked issue, used to select rules for a request type.
export type RuleIntent = "modify" | "renew" | "apply";
export type RuleTopic = "permit-apply" | "permit-renew" | "permit-modify" | "pod-renew";

type IntentPatterns = readonly (readonly [RuleIntent, RegExp])[];

// Intent words in order of precedence. Within a tier the word that comes first wins; a later tier
// counts only when no earlier tier matched, so "apply for renewal" is a renewal.
const intentTiers: readonly IntentPatterns[] = [
  // Changing or renewing something the customer already has.
  [
    ["modify", /\b(?:modify|modification|replace|replacement)\b|\b(?:change|edit)(?:\s+(?:of|the|a|my|your|our|their|this))*\s+(?:vehicle|plate)\b/i],
    ["renew", /\b(?:renew|renewal|renewing)\b/i],
  ],
  // A new request.
  [["apply", /\b(?:apply|applies|applying|submit)\b/i]],
  // A bare change or edit can describe a fee or profile. Keep it as a fallback intent.
  [["modify", /\b(?:change|edit)\b/i]],
  // Words that often mean something else: "any update on my renewal?", "application [APPLICATION_ID]".
  [
    ["modify", /\bupdate\b/i],
    ["apply", /\bapplication\b/i],
  ],
];

function firstIntent(text: string, patterns: IntentPatterns): RuleIntent | null {
  return patterns.map(([kind, pattern]) => ({ kind, index: text.search(pattern) }))
    .filter(({ index }) => index >= 0)
    .sort((a, b) => a.index - b.index)[0]?.kind ?? null;
}

/** Strong renewal or modification intent beats apply or submit. Generic words are fallbacks. */
export function intent(text: string): RuleIntent | null {
  for (const tier of intentTiers) {
    const kind = firstIntent(text, tier);
    if (kind) return kind;
  }
  return null;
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
