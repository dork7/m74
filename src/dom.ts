/** Returns a helper that creates an element with optional text content and class name. */
export function elementFactory(page: Document) {
  return function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
    const node = page.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
}

export function copyTextButton(page: Document, text: string, status: HTMLElement, label = "Copy message") {
  const button = elementFactory(page)("button", label);
  button.type = "button";
  button.addEventListener("click", () => {
    const clipboard = page.defaultView?.navigator.clipboard;
    if (!clipboard) {
      status.textContent = "Copying isn't available here. Select the text and copy it.";
      return;
    }
    void clipboard.writeText(text).then(
      () => (status.textContent = "Copied."),
      () => (status.textContent = "Couldn't copy. Select the text and copy it."),
    );
  });
  return button;
}
