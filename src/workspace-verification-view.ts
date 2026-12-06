import { chatProviders } from "./chat-providers";
import {
  humanDispositions,
  triageReasons,
  type CorrectionExample,
  type HumanDisposition,
  type HumanReview,
  type VerificationAction,
  type VerificationApi,
  type VerificationReceipt,
} from "./verification";
import { demoClassification, demoProfileFacts } from "./workspace-demo";

const dispositionChoices: Record<HumanDisposition, string> = {
  ESCALATE: "Escalate for human handling",
  OVERRIDE_MATCHED: "Override to MATCHED",
  OVERRIDE_MISSING_USER_DATA: "Override to MISSING_USER_DATA",
};

const providerDecisions = {
  NOT_REQUESTED: "No provider requested",
  SKIPPED: "Provider skipped because guidance was withheld",
  APPROVED_FORMAT: "Allowed an approved introduction only",
  FALLBACK_TO_RULE: "Used the original demo rule guidance",
};

const factStatuses = { PRESENT: "Present", ABSENT: "Absent from selected profile", UNKNOWN: "Unknown" };

export function mountWorkspaceVerification(workspace: HTMLElement, api: VerificationApi) {
  const page = workspace.ownerDocument;
  const empty = workspace.querySelector<HTMLElement>("#receipts-empty")!;
  const receiptReview = workspace.querySelector<HTMLElement>("#receipt-review")!;
  const picker = workspace.querySelector<HTMLSelectElement>("#receipt-picker")!;
  const details = workspace.querySelector<HTMLElement>("#receipt-details")!;
  const reviewForm = workspace.querySelector<HTMLFormElement>("#human-review")!;
  const disposition = workspace.querySelector<HTMLSelectElement>("#human-disposition")!;
  const reviewNote = workspace.querySelector<HTMLTextAreaElement>("#human-note")!;
  const reviewFeedback = workspace.querySelector<HTMLElement>("#human-review-feedback")!;
  const correctionForm = workspace.querySelector<HTMLFormElement>("#correction-example")!;
  const polarity = workspace.querySelector<HTMLSelectElement>("#example-polarity")!;
  const example = workspace.querySelector<HTMLTextAreaElement>("#example-scenario")!;
  const expectedHandling = workspace.querySelector<HTMLTextAreaElement>("#example-handling")!;
  const correctionFeedback = workspace.querySelector<HTMLElement>("#correction-feedback")!;
  const reviewFields = reviewForm.querySelector("fieldset")!;
  const correctionFields = correctionForm.querySelector("fieldset")!;
  const reviewHistory = workspace.querySelector<HTMLElement>("#human-reviews")!;
  const correctionMemory = workspace.querySelector<HTMLElement>("#correction-examples")!;
  const historyFeedback = workspace.querySelector<HTMLElement>("#verification-history-feedback")!;
  const receipts = new Map<string, { receipt: VerificationReceipt; proof: string }>();
  const reviews = new Map<string, HumanReview>();
  const corrections = new Map<string, CorrectionExample>();
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
  let saving = false;

  function textElement(tag: string, value: string) {
    const element = page.createElement(tag);
    element.textContent = value;
    return element;
  }

  function option(value: string, label: string) {
    const element = page.createElement("option");
    element.value = value;
    element.textContent = label;
    return element;
  }

  function recordDetails(rows: [string, string][]) {
    const list = page.createElement("dl");
    for (const [label, value] of rows) {
      list.append(textElement("dt", label), textElement("dd", value));
    }
    return list;
  }

  function recordLabel(classification = demoClassification) {
    const label = textElement("strong", classification);
    label.className = "classification";
    return label;
  }

  function syncFields() {
    const review = reviews.get(picker.value);
    const correction = corrections.get(picker.value);
    picker.disabled = saving;
    reviewFields.disabled = saving || Boolean(review);
    correctionFields.disabled = saving || Boolean(correction);
    if (review) reviewFeedback.textContent = `${humanDispositions[review.disposition]}. See local review history.`;
    if (correction) correctionFeedback.textContent = "Approved example saved in correction memory.";
  }

  function showReceipt(receipt: VerificationReceipt) {
    const { safety } = receipt;
    details.replaceChildren(recordLabel(receipt.classification), recordDetails([
      ["Receipt ID", receipt.id],
      ["Triage outcome", receipt.outcome],
      ["Selected demo rule", receipt.rule ? `${receipt.rule.title} (${receipt.rule.id})` : "None selected"],
      ["Rule source", receipt.rule ? "Local SQLite demo knowledge rules" : "No source selected"],
      ["Demo profile", receipt.profileId ?? "None selected"],
      ["Profile facts checked", receipt.profileFacts.map(({ fact, status }) =>
        `${demoProfileFacts[fact]} · ${factStatuses[status]}`).join("\n") || "No facts checked"],
      ["Missing-data or escalation reason", receipt.reason ? triageReasons[receipt.reason] : "None"],
      ["Backend safety decision", safety.guidance === "SYNTHETIC_ONLY" ? "Synthetic guidance permitted" : "Guidance withheld"],
      ["Emirates ID masking", safety.emiratesIdMasked ? "Applied" : "No matching ID shape found"],
      ["Provider decision", safety.provider ? `${chatProviders[safety.provider]} · ${providerDecisions[safety.providerDecision]}`
        : providerDecisions[safety.providerDecision]],
    ]));
    reviewForm.reset();
    correctionForm.reset();
    disposition.replaceChildren(option("", "Choose a disposition"));
    for (const [value, label] of Object.entries(dispositionChoices)) {
      if (value !== `OVERRIDE_${receipt.outcome}`) disposition.append(option(value, label));
    }
    reviewFeedback.textContent = "";
    correctionFeedback.textContent = "";
    syncFields();
  }

  function historyCard(record: HumanReview | CorrectionExample, label: string, fields: [string, string][]) {
    const card = page.createElement("article");
    card.className = "demo-record";
    card.append(textElement("h3", label), recordLabel(), recordDetails([
      ["Receipt ID", record.receiptId],
      ["Recorded", date.format(new Date(record.createdAt))],
      ["Original outcome", record.originalOutcome],
      ["Original demo rule", record.ruleId ?? "None selected"],
      ...fields,
    ]));
    return card;
  }

  function renderHistory() {
    const recentFirst = (left: HumanReview | CorrectionExample, right: HumanReview | CorrectionExample) =>
      right.createdAt.localeCompare(left.createdAt);
    const reviewCards = [...reviews.values()].sort(recentFirst).map((record) =>
      historyCard(record, humanDispositions[record.disposition], [["Review note", record.note]]));
    const correctionCards = [...corrections.values()].sort(recentFirst).map((record) =>
      historyCard(record, `${record.polarity === "POSITIVE" ? "Positive" : "Negative"} · Approved example`, [
        ["Fictional example", record.example], ["Expected handling", record.expectedHandling],
      ]));
    reviewHistory.replaceChildren(...(reviewCards.length ? reviewCards : [textElement("p", "No human decisions recorded.")]));
    correctionMemory.replaceChildren(...(correctionCards.length ? correctionCards : [textElement("p", "No approved examples saved.")]));
  }

  async function save(action: VerificationAction, feedback: HTMLElement) {
    const selected = receipts.get(picker.value);
    if (!selected || saving) return;
    saving = true;
    feedback.textContent = "Saving locally…";
    syncFields();
    try {
      const record = await api.record(selected.receipt, selected.proof, action);
      if ("disposition" in record) {
        reviews.set(record.receiptId, record);
        reviewForm.reset();
      } else {
        corrections.set(record.receiptId, record);
        correctionForm.reset();
      }
      renderHistory();
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : "The demo record could not be saved.";
    } finally {
      saving = false;
      syncFields();
    }
  }

  reviewForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (reviewFields.disabled || !Object.hasOwn(dispositionChoices, disposition.value)) return;
    void save({ action: "review", disposition: disposition.value as HumanDisposition, note: reviewNote.value }, reviewFeedback);
  });

  correctionForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (correctionFields.disabled || (polarity.value !== "POSITIVE" && polarity.value !== "NEGATIVE")) return;
    void save({ action: "approveExample", polarity: polarity.value, example: example.value,
      expectedHandling: expectedHandling.value }, correctionFeedback);
  });

  picker.addEventListener("change", () => {
    const selected = receipts.get(picker.value);
    if (selected) showReceipt(selected.receipt);
  });

  historyFeedback.textContent = "Loading local review history…";
  void api.list().then((history) => {
    for (const record of history.reviews) reviews.set(record.receiptId, record);
    for (const record of history.corrections) corrections.set(record.receiptId, record);
    historyFeedback.textContent = "";
    renderHistory();
    syncFields();
  }).catch(() => {
    historyFeedback.textContent = "Local review history could not load. Reload the portal to try again.";
  });

  return function addReceipt(receipt: VerificationReceipt, proof: string) {
    receipts.set(receipt.id, { receipt, proof });
    const label = `Turn ${receipts.size} · ${receipt.outcome} · ${date.format(new Date(receipt.createdAt))}`;
    picker.prepend(option(receipt.id, label));
    if (receipts.size === 1 || workspace.hidden) {
      picker.value = receipt.id;
      showReceipt(receipt);
    }
    empty.hidden = true;
    receiptReview.hidden = false;
  };
}
