// How a kept screen learns it was hidden or shown again (router.ts keeps bar screens mounted).
// The router fires VIEW_VISIBILITY_EVENT on the screen's own root; a screen that must pause
// work while hidden (a ticking timer, "this chat is being read" marks) or catch up on being
// shown (revalidate its data, open what was queued for it) listens here.

export const VIEW_VISIBILITY_EVENT = "view-visibility";

/** True while the router has the screen mounted into `root` hidden (or not yet painted). */
export function isViewHidden(root: HTMLElement | null): boolean {
  return !!root?.closest("[data-hidden]");
}

/** Calls `fn` on every show or hide of the screen mounted into `root`. Returns the disposer. */
export function onViewVisibility(root: HTMLElement, fn: (visible: boolean) => void): () => void {
  const handler = (e: Event): void => fn((e as CustomEvent<{ visible: boolean }>).detail.visible);
  root.addEventListener(VIEW_VISIBILITY_EVENT, handler);
  return () => root.removeEventListener(VIEW_VISIBILITY_EVENT, handler);
}
