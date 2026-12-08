/** Expands a newly visible FAB from the viewport's bottom-right corner into its heading position. */
export function animateFabFromCorner(fab: HTMLElement, index = 0) {
  const view = fab.ownerDocument.defaultView;
  if (!view || view.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const target = fab.getBoundingClientRect();
  if (target.top < 0 || target.top >= view.innerHeight) return;
  const x = Math.max(0, view.innerWidth - target.right);
  const y = Math.max(0, view.innerHeight - target.bottom);
  fab.style.setProperty("--fab-enter-x", `${x}px`);
  fab.style.setProperty("--fab-enter-y", `${y}px`);
  fab.style.setProperty("--fab-enter-mid-x", `${Math.round(x * 0.4)}px`);
  fab.style.setProperty("--fab-enter-mid-y", `${Math.round(y * 0.4)}px`);
  fab.style.setProperty("--fab-enter-delay", `${index * 85}ms`);
  fab.classList.add("permit-fab-enter");
  view.setTimeout(() => fab.classList.remove("permit-fab-enter"), 780 + index * 85);
}
