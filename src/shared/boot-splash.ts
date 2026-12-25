// index.html draws #boot-splash before any script runs, so the gap between the page arriving and
// the main bundle painting its first screen is never bare background: on the phone that bundle
// comes over the link tunnel, and over a relay path it has taken 15s (phone journal, 2026-12-25).
// The splash stays until a screen is on show; a boot that never gets there keeps it up.

/** How long the fade out runs (index.html's #boot-splash.is-gone transition). */
const FADE_MS = 200;

let dismissed = false;

/** Fades the boot splash out and removes it. Safe to call any number of times. */
export function dismissBootSplash(): void {
  if (dismissed) return;
  const el = document.getElementById("boot-splash");
  if (!el) return;
  dismissed = true;
  // A boot quicker than the splash's fade-in delay never showed it: nothing to fade.
  const shown = parseFloat(getComputedStyle(el).opacity);
  if (!(shown > 0)) {
    el.remove();
    return;
  }
  // The fade-in is an animation, and dropping an animation never starts a transition: pin the
  // opacity it reached inline first, so going to 0 runs the 200ms transition from there.
  el.style.opacity = String(shown);
  el.classList.add("is-gone");
  void el.offsetWidth;
  el.style.opacity = "0";
  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    el.remove();
  };
  el.addEventListener("transitionend", remove, { once: true });
  // A splash that never faded in has no transition to end, and a hidden tab runs none.
  setTimeout(remove, FADE_MS + 100);
}

/** Dismisses the splash once `root` holds its first element: the windows that render straight
 *  into #app without the router (detached chat, calendar, code, files, preview). */
export function dismissBootSplashOnPaint(root: HTMLElement): void {
  if (root.firstElementChild) {
    dismissBootSplash();
    return;
  }
  const observer = new MutationObserver(() => {
    if (!root.firstElementChild) return;
    observer.disconnect();
    dismissBootSplash();
  });
  observer.observe(root, { childList: true });
}

/** Test hook: lets a fresh document's splash be dismissed again. */
export function resetBootSplashForTest(): void {
  dismissed = false;
}
