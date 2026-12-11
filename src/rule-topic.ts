// The action and subject in a masked issue, used to select rules for a request type.
export type RuleIntent = "modify" | "renew" | "apply";
export type RuleTopic = "permit-apply" | "permit-renew" | "permit-modify" | "pod-renew";

/** The first action named in the text. */
export function intent(text: string): RuleIntent | null {
  const patterns: [RuleIntent, RegExp][] = [
    ["modify", /\b(?:modify|modification|edit|replace|replacement|change|update)\b/i],
    ["renew", /\b(?:renew|renewal|renewing)\b/i],
    ["apply", /\b(?:apply|applies|applying|application|submit)\b/i],
  ];
  return patterns.map(([kind, pattern]) => ({ kind, index: text.search(pattern) }))
    .filter(({ index }) => index >= 0)
    .sort((a, b) => a.index - b.index)[0]?.kind ?? null;
}

export function subject(text: string): "permit" | "pod" | null {
  const permit = /\b(?:parking|permit)\b/i.test(text);
  const pod = /\b(?:PoD|People of Determination|card)\b/i.test(text);
  return permit === pod ? null : permit ? "permit" : "pod";
}

/** Detects the supported request type, leaving uncertain cases for the agent to choose. */
export function detectTopic(text: string): RuleTopic | null {
  const action = intent(text);
  if (action === "apply") return "permit-apply";
  if (action === "renew") return /\bparking\b|\bpermit\b/i.test(text) ? "permit-renew" : subject(text) === "pod" ? "pod-renew" : null;
  if (action === "modify") return /\bpermit\b|\bvehicle\b|\bparking\b/i.test(text) ? "permit-modify" : null;
  return null;
}
