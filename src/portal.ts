import { chatProviders, isChatProvider, isProviderIssue, providerIssueMessages, type ChatProvider, type ChatReply } from "./chat-providers";
import { sampleCases, sampleQuestions } from "./demo";
import type { ResolutionApi } from "./resolution-finder";
import type { VerificationApi } from "./verification";
import { mountWorkspaceDemo } from "./workspace-demo-view";
import { mountResolutionFinder, mountWorkspaceTabs } from "./workspace-resolution-view";
import { mountWorkspaceVerification } from "./workspace-verification-view";
import { syntheticProfiles, type DemoRuleStore } from "./workspace-demo";

export function mountPortal(
  page: Document,
  support: { reply(message: string, profileId: string | undefined, provider: ChatProvider): Promise<string | ChatReply> },
  rules?: DemoRuleStore,
  verification?: VerificationApi,
  resolutions?: ResolutionApi,
  options: { signedOut?: boolean } = {},
) {
  const view = page.defaultView!;
  const chat = page.querySelector<HTMLElement>("#chat")!;
  const workspace = page.querySelector<HTMLElement>("#workspace")!;
  const links = page.querySelectorAll<HTMLAnchorElement>("[data-view]");

  function updateView() {
    const active = view.location.hash === "#workspace" ? workspace : chat;
    chat.hidden = active !== chat;
    workspace.hidden = active !== workspace;
    for (const link of links) {
      if (link.dataset.view === active.id) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  }

  view.addEventListener("hashchange", updateView);
  updateView();
  mountWorkspaceTabs(workspace);
  // Signed out, the workspace shows only the sign-in form, so nothing behind it loads.
  const signedIn = !options.signedOut;
  if (signedIn && resolutions) mountResolutionFinder(workspace, resolutions);
  const addReceipt = signedIn && verification ? mountWorkspaceVerification(workspace, verification) : undefined;

  const form = page.querySelector<HTMLFormElement>(".composer")!;
  const input = page.querySelector<HTMLInputElement>("#chat-message")!;
  const send = form.querySelector<HTMLButtonElement>("button")!;
  const feedback = page.querySelector<HTMLElement>("#chat-feedback")!;
  const transcript = page.querySelector<HTMLElement>(".transcript")!;
  const prompts = page.querySelector<HTMLElement>("#sample-questions")!;
  const profilePicker = page.querySelector<HTMLSelectElement>("#chat-profile")!;
  const providerPicker = page.querySelector<HTMLSelectElement>("#chat-provider")!;

  for (const [id, label] of Object.entries(chatProviders)) {
    const option = page.createElement("option");
    option.value = id;
    option.textContent = label;
    providerPicker.append(option);
  }

  for (const profile of syntheticProfiles) {
    const option = page.createElement("option");
    option.value = profile.id;
    option.textContent = `${profile.id} · ${profile.supportNeeds.join(", ")}`;
    profilePicker.append(option);
  }

  function addMessage(speakerName: "You" | "Demo support", text: string, notice?: string) {
    const message = page.createElement("div");
    message.className = speakerName === "You" ? "message sent" : "message";
    const speaker = page.createElement("span");
    speaker.className = "speaker";
    speaker.textContent = speakerName;
    const body = page.createElement("p");
    body.textContent = text;
    message.append(speaker, body);
    if (notice) {
      const details = page.createElement("p");
      details.className = "provider-notice hint";
      details.textContent = notice;
      message.append(details);
    }
    transcript.append(message);
    transcript.scrollTop = transcript.scrollHeight;
  }

  for (const question of sampleQuestions) {
    const button = page.createElement("button");
    button.type = "button";
    button.textContent = question;
    button.addEventListener("click", () => {
      if (input.readOnly) return;
      input.value = question;
      input.focus();
    });
    prompts.append(button);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (send.disabled) return;
    const message = input.value.trim();
    if (!message) {
      feedback.textContent = "Enter a sample question to continue.";
      input.focus();
      return;
    }
    const provider = providerPicker.value;
    if (!isChatProvider(provider)) {
      feedback.textContent = "Select an AI provider.";
      providerPicker.focus();
      return;
    }

    const restoreFocus = page.activeElement === input || page.activeElement === send;
    input.readOnly = true;
    send.disabled = true;
    providerPicker.disabled = true;
    feedback.textContent = "";

    try {
      const reply = await support.reply(message, profilePicker.value || undefined, provider);
      addMessage("You", message);
      if (typeof reply === "string") {
        addMessage("Demo support", reply);
      } else {
        const label = chatProviders[provider];
        const detail = isProviderIssue(reply.providerIssue) ? ` ${providerIssueMessages[reply.providerIssue]}` : "";
        const notices = {
          used: `${label} formatted the reply.`,
          skipped: `${label} was skipped because no rule could supply guidance for this turn.`,
          unavailable: `${label} couldn’t format this reply. The portal is showing SQLite guidance.${detail}`,
        };
        addMessage("Demo support", reply.displayReply, reply.providerStatus && notices[reply.providerStatus]);
        if (reply.receipt && reply.receiptProof) addReceipt?.(reply.receipt, reply.receiptProof);
      }
      input.value = "";
    } catch {
      feedback.textContent = "This demo reply could not load. Try sending the question again.";
    } finally {
      input.readOnly = false;
      send.disabled = false;
      providerPicker.disabled = false;
      if (restoreFocus && !chat.hidden && (page.activeElement === page.body || page.activeElement === input)) {
        input.focus();
      }
    }
  });

  const caseList = page.querySelector<HTMLElement>("#case-list")!;
  const caseId = page.querySelector<HTMLElement>("#case-id")!;
  const caseTitle = page.querySelector<HTMLElement>("#case-title")!;
  const caseSummary = page.querySelector<HTMLElement>("#case-summary")!;
  const observations = page.querySelector<HTMLElement>("#case-observations")!;
  const check = page.querySelector<HTMLElement>("#case-next-check")!;

  function showCase(sample: (typeof sampleCases)[number]) {
    for (const button of caseList.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.caseId === sample.id));
    }
    caseId.textContent = sample.id;
    caseTitle.textContent = sample.title;
    caseSummary.textContent = sample.summary;
    observations.replaceChildren(...sample.observations.map((observation) => {
      const item = page.createElement("li");
      item.textContent = observation;
      return item;
    }));
    check.textContent = sample.nextCheck;
  }

  for (const sample of sampleCases) {
    const button = page.createElement("button");
    button.type = "button";
    button.dataset.caseId = sample.id;
    button.textContent = sample.title;
    button.addEventListener("click", () => showCase(sample));
    caseList.append(button);
  }
  showCase(sampleCases[0]);
  if (signedIn) mountWorkspaceDemo(workspace, rules);

  return () => view.removeEventListener("hashchange", updateView);
}
