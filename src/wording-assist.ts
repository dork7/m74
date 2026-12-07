// Writing help under a customer-facing textarea (Resolutions and Rule messages): live warnings from the
// writing-guidelines style check, Fix buttons for mechanical breaches, and an optional "Suggest wording"
// button that asks the local AI for a rewrite. Nothing here saves: the agent adopts text, then saves.
import { elementFactory } from "./dom";
import { applyStyleFix, checkResolution, type StyleWarning } from "./resolution-style";

export interface SuggestedWording {
  suggestion: string;
  model: string;
  /** Style warnings still left in the suggestion. */
  warnings: StyleWarning[];
}

export interface WordingApi {
  suggestWording(text: string): Promise<SuggestedWording>;
}

const suggestLabel = "Suggest wording";

/** Adds the style check (and, with `api`, Suggested wording) right after `textarea`. */
export function attachWordingAssist(textarea: HTMLTextAreaElement, api?: WordingApi) {
  const element = elementFactory(textarea.ownerDocument);
  const panel = element("div", undefined, "wording-assist");
  const summary = element("p", undefined, "hint");
  summary.setAttribute("aria-live", "polite");
  const list = element("ul", undefined, "style-warnings");
  panel.append(summary, list);
  const suggest = api ? element("button", suggestLabel) : null;
  if (suggest) {
    suggest.type = "button";
    const actions = element("div", undefined, "rule-actions");
    actions.append(suggest);
    panel.append(actions);
  }
  textarea.after(panel);

  /** Puts new text in the textarea as if typed, so the check runs and the agent can keep editing. */
  function replaceText(text: string) {
    textarea.value = text;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.focus();
  }

  function warningItem(warning: StyleWarning) {
    const item = element("li", undefined, "style-warning");
    item.append(element("span", warning.message));
    if (warning.fix !== undefined) {
      const fix = element("button", "Fix");
      fix.type = "button";
      fix.setAttribute("aria-label", `Fix: ${warning.message}`);
      fix.addEventListener("click", () => replaceText(applyStyleFix(textarea.value, warning)));
      item.append(fix);
    }
    return item;
  }

  function refresh() {
    const warnings = checkResolution(textarea.value);
    summary.textContent = warnings.length
      ? `${warnings.length} ${warnings.length === 1 ? "point" : "points"} to check against the writing guidelines. You can still save.`
      : "";
    list.replaceChildren(...warnings.map(warningItem));
  }

  function closeSuggestion() {
    panel.querySelector(".wording-suggestion")?.remove();
  }

  function suggestionBox(result: SuggestedWording) {
    const box = element("div", undefined, "ai-summary wording-suggestion");
    const label = element("p", undefined, "record-info");
    label.append(element("strong", "Suggested wording", "classification"), element("span", `${result.model} · check before using`));
    box.append(label, element("p", result.suggestion, "suggested-text"));
    if (result.warnings.length) {
      const remaining = element("ul", undefined, "style-warnings");
      remaining.append(...result.warnings.map((warning) => element("li", warning.message, "style-warning")));
      box.append(element("p", "Still to check in this suggestion:", "hint"), remaining);
    }
    const actions = element("div", undefined, "rule-actions");
    const use = element("button", "Use this");
    use.type = "button";
    use.addEventListener("click", () => {
      closeSuggestion();
      replaceText(result.suggestion);
    });
    const dismiss = element("button", "Dismiss");
    dismiss.type = "button";
    dismiss.addEventListener("click", closeSuggestion);
    actions.append(use, dismiss);
    box.append(actions);
    return box;
  }

  function messageBox(message: string) {
    const box = element("div", undefined, "ai-summary wording-suggestion");
    box.append(element("p", message, "hint"));
    return box;
  }

  async function requestSuggestion(button: HTMLButtonElement, wording: WordingApi) {
    const draft = textarea.value.trim();
    closeSuggestion();
    if (!draft) return void panel.append(messageBox("Write a draft first, then ask for suggested wording."));
    button.disabled = true;
    button.textContent = "Suggesting…";
    try {
      panel.append(suggestionBox(await wording.suggestWording(draft)));
    } catch (error) {
      panel.append(messageBox(error instanceof Error ? error.message : "The local AI rewrite is unavailable."));
    } finally {
      button.disabled = false;
      button.textContent = suggestLabel;
    }
  }

  textarea.addEventListener("input", refresh);
  if (suggest && api) suggest.addEventListener("click", () => void requestSuggestion(suggest, api));
  // A form reset clears the textarea after this event, so check again once it has.
  textarea.form?.addEventListener("reset", () => {
    closeSuggestion();
    setTimeout(refresh, 0);
  });
  refresh();
  return { refresh };
}
