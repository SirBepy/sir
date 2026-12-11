/** True when the user asked the OS to cut motion. Guarded because jsdom and old webviews have no matchMedia. */
export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
