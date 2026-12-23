import { maskIdentifiers } from "./issue-text.ts";
import { inputLimits } from "../limits.ts";

export const supportedChecks = ["permitExpired", "permitEditable"] as const;
export type AgentCheck = typeof supportedChecks[number];

export interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  source: "parking-permit";
  checks: AgentCheck[];
  active: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** A description selects approved checks; it cannot create a new API call or executable rule. */
export function checksFromDescription(description: string): AgentCheck[] {
  const checks: AgentCheck[] = [];
  if (/\bexpir(?:ed|y|es|e|ation)\b/i.test(description)) checks.push("permitExpired");
  if (/\b(?:edit(?:able|ed|ing|s)?|modif(?:y|ied|ication|ications)|amend)\b/i.test(description)) checks.push("permitEditable");
  return checks;
}

export function readAgentDefinition(value: { name?: unknown; description?: unknown }) {
  const name = typeof value?.name === "string" ? value.name.trim() : "";
  const description = typeof value?.description === "string" ? value.description.trim() : "";
  if (!name || name.length > inputLimits.agentName) return { problem: "Enter an agent name of up to 100 characters." };
  if (!description || description.length > inputLimits.agentDescription) return { problem: "Enter an agent description of up to 4,000 characters." };
  if (maskIdentifiers(name).masked !== name || maskIdentifiers(description).masked !== description) {
    return { problem: "Do not put personal identifiers in an agent definition." };
  }
  if (!/\bpark(?:ing)?\s+permit\b/i.test(`${name} ${description}`)) {
    return { problem: "This release supports parking permit agents. Name the parking permit service in the description." };
  }
  const checks = checksFromDescription(description);
  if (!checks.length) return { problem: "Describe at least one supported check: permit expiry or whether the permit is editable." };
  return { definition: { name, description, source: "parking-permit" as const, checks } };
}
