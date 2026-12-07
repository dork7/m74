/** Returns a helper that creates an element with optional text content and class name. */
export function elementFactory(page: Document) {
  return function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
    const node = page.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
}
