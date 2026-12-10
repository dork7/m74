// The action a customer asks for and what it concerns, from the masked issue text. Used to pick the
// rules to check (ADR 0005); the agent can change the detected topic.
import type { RuleTopic } from "./rule-steps";

export type RuleIntent = "modify" | "renew" | "apply";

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

/** Whether the text is about a parking permit or a PoD card, or null when it names both or neither. */
export function subject(text: string): "permit" | "pod" | null {
  const permit = /\b(?:parking|permit)\b/i.test(text);
  const pod = /\b(?:PoD|People of Determination|card)\b/i.test(text);
  return permit === pod ? null : permit ? "permit" : "pod";
}

const permitWords = /\b(?:parking|permit)\b/i;

/** The rule topic an issue asks about, or null when the text doesn't say. */
export function detectTopic(text: string): RuleTopic | null {
  switch (intent(text)) {
    case "apply": return "permit-apply";
    case "renew": return permitWords.test(text) ? "permit-renew" : subject(text) === "pod" ? "pod-renew" : null;
    case "modify": return permitWords.test(text) || /\bvehicle\b/i.test(text) ? "permit-modify" : null;
    default: return null;
  }
}
