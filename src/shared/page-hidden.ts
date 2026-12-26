// While the page is hidden nobody sees it, so every CSS animation pauses (motion.css's `html.page-hidden`
// rule): an infinite spinner, shimmer or pulse would otherwise keep a phone's GPU busy for nothing, since a
// webview can go on drawing a page that is hidden. Paused animations resume where they stopped.

export const PAGE_HIDDEN_CLASS = "page-hidden";

/** Keeps the root's `page-hidden` class in step with `document.visibilityState`; returns a disposer. */
export function installPageHiddenPause(doc: Document = document): () => void {
  const sync = (): void => {
    doc.documentElement.classList.toggle(PAGE_HIDDEN_CLASS, doc.visibilityState === "hidden");
  };
  sync();
  doc.addEventListener("visibilitychange", sync);
  return () => {
    doc.removeEventListener("visibilitychange", sync);
    doc.documentElement.classList.remove(PAGE_HIDDEN_CLASS);
  };
}
