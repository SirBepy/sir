// Exit motion for a removed attachment chip. A strip is rebuilt from scratch on every render, so
// the chip that was taken out is already gone when the strip is drawn again. The remover takes a
// snapshot first (a clone and its size), and after the redraw the clone plays its exit in the
// chip's old slot: the neighbours slide into the gap as it narrows instead of jumping.
//
// A ghost is never moved or recreated while it plays (that would restart its animation), so
// placeChips builds the live chips around the ghosts that are still on their way out.

const LEAVING = "attachment--leaving";
/** Gives up on animationend, which never comes in a hidden tab or a detached strip. */
const LEAVE_FALLBACK_MS = 600;

export interface LeavingChip {
  strip: HTMLElement;
  clone: HTMLElement;
  /** How many live chips sit before it. */
  at: number;
  width: number;
  height: number;
  /** The only chip in its strip, so the strip itself is about to empty. */
  only: boolean;
}

const liveChips = (strip: HTMLElement): HTMLElement[] =>
  (Array.from(strip.children) as HTMLElement[]).filter((c) => !c.classList.contains(LEAVING));

/** True while a ghost is still on its way out of `strip`. */
export function hasLeavingChip(strip: Element | null): boolean {
  return !!strip?.querySelector(`:scope > .${LEAVING}`);
}

/** Call before the removal is drawn: copies the chip at live position `at` of each strip. */
export function snapshotLeaving(strips: HTMLElement[], at: number): LeavingChip[] {
  const out: LeavingChip[] = [];
  for (const strip of strips) {
    const live = liveChips(strip);
    const chip = live[at];
    if (!chip) continue;
    const r = chip.getBoundingClientRect();
    out.push({ strip, clone: chip.cloneNode(true) as HTMLElement, at, width: r.width, height: r.height, only: live.length === 1 });
  }
  return out;
}

/** Call after the redraw: puts each copy back in its slot to play its exit. */
export function playLeaving(snaps: LeavingChip[]): void {
  for (const s of snaps) {
    if (!s.strip.isConnected) continue;
    const g = s.clone;
    // A copy taken mid-pop would otherwise keep that animation instead of the exit.
    g.classList.remove("attachment--pop");
    g.style.animation = "";
    g.style.animationDelay = "";
    g.style.animationDuration = "";
    g.classList.add(LEAVING);
    g.classList.toggle("attachment--leaving-last", s.only);
    g.dataset.at = String(s.at);
    g.style.setProperty("--leave-w", `${s.width}px`);
    g.style.setProperty("--leave-h", `${s.height}px`);
    g.setAttribute("aria-hidden", "true");
    g.removeAttribute("title");
    g.querySelectorAll<HTMLElement>("button").forEach((b) => { b.tabIndex = -1; });
    const done = (): void => g.remove();
    g.addEventListener("animationend", (e) => { if (e.target === g) done(); });
    setTimeout(done, LEAVE_FALLBACK_MS);
    s.strip.insertBefore(g, liveChips(s.strip)[s.at] ?? null);
  }
}

/** Replaces the live chips of `strip` with `chips`, leaving the ghosts where they stand. */
export function placeChips(strip: HTMLElement, chips: HTMLElement[]): void {
  liveChips(strip).forEach((c) => c.remove());
  const ghosts = Array.from(strip.children) as HTMLElement[];
  chips.forEach((chip, i) => {
    // A ghost at slot k sits after k live chips, so chip i goes in front of the first one past it.
    const before = ghosts.find((g) => Number(g.dataset.at) > i) ?? null;
    strip.insertBefore(chip, before);
  });
}
