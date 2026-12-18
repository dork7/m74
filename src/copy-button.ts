import { elementFactory } from "./dom";

/** A Copy button for `text`, and the status line that says whether copying worked. */
export function copyButton(page: Document, text: string) {
  const element = elementFactory(page);
  const status = element("p", undefined, "hint");
  status.setAttribute("role", "status");
  const button = element("button", "Copy");
  button.type = "button";
  button.addEventListener("click", async () => {
    try {
      await page.defaultView!.navigator.clipboard.writeText(text);
      status.textContent = "Copied.";
    } catch {
      status.textContent = "Couldn't copy. Select the text and copy it instead.";
    }
  });
  return { button, status };
}
