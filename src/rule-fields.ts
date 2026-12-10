// Permit and PoD fields a Rule can check. The model sees only key, label and type (never data) when it
// translates a rule (ADR 0005). Paths are matched case-insensitively. Confirm them against
// `npm run tamm:probe` output when the permit service changes.
import type { RuleSource } from "./rules";

export type FieldKey = `${RuleSource}.${string}`;
export type FieldType = "date" | "number" | "boolean" | "text";

export interface RuleField {
  key: FieldKey;
  label: string;
  type: FieldType;
  path: readonly string[];
}

export const ruleFields: readonly RuleField[] = [
  { key: "permit.zhoApplicationId", label: "application ID", type: "text", path: ["zhoApplicationId"] },
  { key: "permit.serviceId", label: "permit service ID", type: "number", path: ["serviceId"] },
  { key: "permit.permitStatus", label: "permit status", type: "text", path: ["permitStatus"] },
  { key: "permit.expiryDate", label: "permit expiry date", type: "date", path: ["expiryDate"] },
  { key: "permit.approvalEndDate", label: "approval end date", type: "date", path: ["approvalEndDate"] },
  { key: "permit.isRenewable", label: "permit can be renewed", type: "boolean", path: ["isRenewable"] },
  { key: "permit.isEditable", label: "permit can be modified", type: "boolean", path: ["isEditable"] },
  { key: "permit.isRequestOpen", label: "a request for the permit is in progress", type: "boolean", path: ["isRequestOpen"] },
  { key: "permit.editCount", label: "number of vehicle replacements this year", type: "number", path: ["editCount"] },
  { key: "pod.expiryDate", label: "PoD card expiry date", type: "date", path: ["expiryDate"] },
  { key: "pod.disabilityTypeId", label: "disability type", type: "number", path: ["DisabilityTypeId"] },
];

const byKey = new Map(ruleFields.map((field) => [field.key.toLowerCase(), field]));

export function fieldByKey(key: string): RuleField | undefined {
  return byKey.get(key.toLowerCase());
}
