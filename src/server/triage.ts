import { isProviderIssue, type ChatProvider, type ChatReply } from "../chat-providers.ts";
import type { VerificationReceipt } from "../verification";
import {
  demoClassification,
  demoProfileFacts,
  syntheticProfiles,
  type DemoKnowledgeRule,
  type DemoProfileFact,
  type SyntheticProfile,
} from "../workspace-demo.ts";
import { createPrivacyBoundary } from "./privacy.ts";

type TriageResult =
  | { outcome: "MATCHED"; displayReply: string; ruleId: string }
  | { outcome: "MISSING_USER_DATA"; displayReply: string; missingFact: DemoProfileFact }
  | { outcome: "UNKNOWN_ESCALATE"; displayReply: string };

type TriageDecision = TriageResult & Pick<VerificationReceipt, "rule" | "profileFacts" | "reason">;

interface RuleSearch {
  findCandidates(message: string): DemoKnowledgeRule[];
}

type ProviderAdapters = Record<ChatProvider, (request: { message: string }) => unknown>;

function profileFact(profile: SyntheticProfile | undefined, fact: DemoProfileFact) {
  if (fact === "assistiveEquipment") {
    return profile?.equipment.length ? true : undefined;
  }
  return profile?.supportNeeds.length
    ? profile.supportNeeds.includes(demoProfileFacts[fact])
    : undefined;
}

function triage(rules: DemoKnowledgeRule[], profile: SyntheticProfile | undefined): TriageDecision {
  const active = rules.filter((rule) => rule.active);
  const checkedFacts = new Map<DemoProfileFact, boolean | undefined>();
  const applicable = active.filter(({ requiredFact }) => {
    if (requiredFact === null) return true;
    if (!checkedFacts.has(requiredFact)) checkedFacts.set(requiredFact, profileFact(profile, requiredFact));
    return checkedFacts.get(requiredFact) !== false;
  });
  const profileFacts = Array.from(checkedFacts, ([fact, value]): VerificationReceipt["profileFacts"][number] =>
    ({ fact, status: value === undefined ? "UNKNOWN" : value ? "PRESENT" : "ABSENT" }),
  );
  const selected = applicable.length === 1 ? applicable[0] : undefined;
  const rule = selected ? { id: selected.id, title: selected.title, source: "SQLITE_DEMO_RULES" as const } : null;

  if (!selected || selected.requiredFact === null) {
    const reason = selected ? "WORKSPACE_ONLY_RULE"
      : applicable.length > 1 ? "MULTIPLE_APPLICABLE_RULES"
      : active.length ? "PROFILE_FACT_CONFLICT" : "NO_RULE_MATCH";
    return {
      outcome: "UNKNOWN_ESCALATE",
      rule,
      profileFacts,
      reason,
      displayReply: "I couldn’t find a single supported response for this fictional scenario. Send the sample case to a demo support agent for review.",
    };
  }

  if (checkedFacts.get(selected.requiredFact) === undefined) {
    return {
      outcome: "MISSING_USER_DATA",
      rule,
      profileFacts,
      reason: "REQUIRED_PROFILE_FACT_MISSING",
      missingFact: selected.requiredFact,
      displayReply: `This fictional scenario requires the profile fact “${demoProfileFacts[selected.requiredFact]}.” Select a demo profile with that fact and resend your question.`,
    };
  }

  return {
    outcome: "MATCHED",
    rule,
    profileFacts,
    reason: null,
    ruleId: selected.id,
    displayReply: `For this fictional, non-official scenario: ${selected.guidance}`,
  };
}

type ProviderFormatting = {
  replyText: string;
  providerStatus: ChatReply["providerStatus"];
  providerIssue: ChatReply["providerIssue"];
};

/**
 * Lets the chosen provider pick one of two fixed introductions for a MATCHED reply. The provider
 * never changes the guidance; on any failure the SQLite guidance is shown unchanged.
 */
async function formatWithProvider(
  result: TriageResult,
  maskedMessage: string,
  provider: ChatProvider,
  providers: ProviderAdapters | undefined,
): Promise<ProviderFormatting> {
  const replyText = result.displayReply;
  if (result.outcome !== "MATCHED") return { replyText, providerStatus: "skipped", providerIssue: undefined };
  try {
    const output = await providers?.[provider]({ message: maskedMessage });
    const introduction = typeof output === "string" ? output.trim() : undefined;
    if (introduction === "next-step") {
      return {
        replyText: replyText.replace(
          "For this fictional, non-official scenario:",
          "Suggested next step for this fictional, non-official scenario:",
        ),
        providerStatus: "used",
        providerIssue: undefined,
      };
    }
    if (introduction === "guidance") return { replyText, providerStatus: "used", providerIssue: undefined };
    return { replyText, providerStatus: "unavailable", providerIssue: "invalid-response" };
  } catch (error) {
    const providerIssue = error instanceof Error && isProviderIssue(error.message) ? error.message : "request-failed";
    return { replyText, providerStatus: "unavailable", providerIssue };
  }
}

export function createTriageService(search: RuleSearch, providers?: ProviderAdapters) {
  const forTurn = createPrivacyBoundary();

  return async function reply(
    message: string,
    sessionId: string,
    profileId?: string,
    provider?: ChatProvider,
  ): Promise<TriageResult & ChatReply & { receipt: VerificationReceipt }> {
    const privacy = forTurn(sessionId);
    const maskedMessage = await privacy.maskSubmittedMessage(message);
    const profile = syntheticProfiles.find(({ id }) => id === profileId);
    const { rule, profileFacts, reason, ...result } = triage(search.findCandidates(maskedMessage), profile);
    const { replyText, providerStatus, providerIssue } = provider === undefined
      ? { replyText: result.displayReply, providerStatus: undefined, providerIssue: undefined }
      : await formatWithProvider(result, maskedMessage, provider, providers);

    const maskedReply = await privacy.mask(replyText);
    const receipt: VerificationReceipt = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      classification: demoClassification,
      outcome: result.outcome,
      rule,
      profileId: profile?.id ?? null,
      profileFacts,
      reason,
      safety: {
        guidance: result.outcome === "MATCHED" ? "SYNTHETIC_ONLY" : "WITHHELD",
        emiratesIdMasked: maskedMessage !== message || maskedReply !== replyText,
        provider: provider ?? null,
        providerDecision: ({
          used: "APPROVED_FORMAT",
          unavailable: "FALLBACK_TO_RULE",
          skipped: "SKIPPED",
          none: "NOT_REQUESTED",
        } as const)[providerStatus ?? "none"],
      },
    };
    const displayReply = privacy.rehydrateForLocalDisplay(maskedReply);
    return {
      ...result, displayReply, receipt,
      ...(providerStatus && { providerStatus }),
      ...(providerIssue && { providerIssue }),
    };
  };
}
