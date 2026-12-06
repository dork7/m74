import type { ChatProvider } from "./chat-providers";
import type { demoClassification, DemoProfileFact } from "./workspace-demo";

export type TriageOutcome = "MATCHED" | "MISSING_USER_DATA" | "UNKNOWN_ESCALATE";

export const triageReasons = {
  REQUIRED_PROFILE_FACT_MISSING: "The selected rule requires a fact that the selected demo profile did not supply.",
  NO_RULE_MATCH: "No active demo rule matched the question.",
  PROFILE_FACT_CONFLICT: "The selected demo profile conflicts with the facts required by the matching rules.",
  MULTIPLE_APPLICABLE_RULES: "More than one demo rule remained applicable after checking the profile.",
  WORKSPACE_ONLY_RULE: "The selected demo rule is configured for workspace use only.",
} as const;

export interface VerificationReceipt {
  id: string;
  createdAt: string;
  classification: typeof demoClassification;
  outcome: TriageOutcome;
  rule: { id: string; title: string; source: "SQLITE_DEMO_RULES" } | null;
  profileId: string | null;
  profileFacts: { fact: DemoProfileFact; status: "PRESENT" | "ABSENT" | "UNKNOWN" }[];
  reason: keyof typeof triageReasons | null;
  safety: {
    guidance: "SYNTHETIC_ONLY" | "WITHHELD";
    emiratesIdMasked: boolean;
    provider: ChatProvider | null;
    providerDecision: "NOT_REQUESTED" | "SKIPPED" | "APPROVED_FORMAT" | "FALLBACK_TO_RULE";
  };
}

export const humanDispositions = {
  ESCALATE: "Escalated for human handling",
  OVERRIDE_MATCHED: "Overridden to MATCHED",
  OVERRIDE_MISSING_USER_DATA: "Overridden to MISSING_USER_DATA",
} as const;

export type HumanDisposition = keyof typeof humanDispositions;
export type ExamplePolarity = "POSITIVE" | "NEGATIVE";

interface ReceiptReference {
  receiptId: string;
  originalOutcome: TriageOutcome;
  ruleId: string | null;
  createdAt: string;
}

export interface HumanReview extends ReceiptReference {
  disposition: HumanDisposition;
  note: string;
}

export interface CorrectionExample extends ReceiptReference {
  polarity: ExamplePolarity;
  example: string;
  expectedHandling: string;
}

export type VerificationAction =
  | { action: "review"; disposition: HumanDisposition; note: string }
  | { action: "approveExample"; polarity: ExamplePolarity; example: string; expectedHandling: string };

export interface VerificationHistory {
  reviews: HumanReview[];
  corrections: CorrectionExample[];
}

export interface VerificationApi {
  list(): Promise<VerificationHistory>;
  record(receipt: VerificationReceipt, proof: string, action: VerificationAction): Promise<HumanReview | CorrectionExample>;
}
