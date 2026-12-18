// What a Queued line waits for, shown only while its arrow (the time column's `.pf-wait`) is pointed at or tapped:
// the line says "after <job>" over its trail and the job it follows gets a brighter title. Pointing at the rest of
// a line shows nothing. A mouse or pen points; a finger taps the arrow, and a tap anywhere else puts it away.

import type { FeatureRow } from "../../../shared/chat/dashboard/features-model";

export class WaitLights {
  /** The arrow the pointer is on (its line's key), or null. */
  private hover: string | null = null;
  /** The arrow a finger tapped, or null. */
  private tapped: string | null = null;
  private touch = false;
  private list: HTMLElement | null = null;
  private dropTap: (() => void) | null = null;

  /** `shown` are the lines an open box or window's queued chat starts after: they stay lit while it is open, without a
   *  pointer on the arrow (the box says "Starts after X", the list shows where X is). */
  constructor(private readonly rows: () => readonly FeatureRow[], private readonly shown: () => readonly string[] = () => []) {}

  /** Listens on a newly built list. */
  attach(list: HTMLElement): void {
    this.list = list;
    this.hover = null;
    this.tapped = null;
    list.addEventListener("pointerdown", (e) => { this.touch = e.pointerType === "touch"; });
    list.addEventListener("pointerover", (e) => {
      if (e.pointerType !== "touch") this.point(waitKey(e.target));
    });
    list.addEventListener("pointerleave", () => this.point(null));
    list.addEventListener("focusin", (e) => {
      if ((e.target as Element).matches(":focus-visible")) this.point(waitKey(e.target));
    });
    list.addEventListener("focusout", () => this.point(null));
  }

  private point(key: string | null): void {
    if (key === this.hover) return;
    this.hover = key;
    this.paint();
  }

  /** A tap on an arrow shows its line's words; a mouse click on it changes nothing, hover already shows them. */
  tap(key: string | null): void {
    if (!this.touch || key === null) return;
    this.tapped = this.tapped === key ? null : key;
    this.paint();
    this.dropTap?.();
    this.dropTap = null;
    if (this.tapped === null) return;
    // The next tap anywhere but on this arrow puts it away; the arrow's own tap is handled above.
    const away = (e: Event): void => {
      if ((e.target as Element | null)?.closest?.(".pf-wait")) return;
      this.tapped = null;
      this.paint();
      stop();
    };
    const stop = (): void => { document.removeEventListener("pointerdown", away, true); this.dropTap = null; };
    document.addEventListener("pointerdown", away, true);
    this.dropTap = stop;
  }

  /** Drops the document listener a tap left behind, for a card that no longer owns its list. */
  release(): void {
    this.dropTap?.();
    this.dropTap = null;
    this.tapped = null;
  }

  /** Writes the current lights onto the drawn lines; run again after every redraw. */
  paint(): void {
    const list = this.list;
    if (!list) return;
    const key = this.hover ?? this.tapped;
    const row = key === null ? null : this.rows().find((r) => r.key === key) ?? null;
    const follows = new Set([...(row?.after ?? []), ...this.shown()]);
    for (const feat of list.querySelectorAll<HTMLElement>(".pf-feat")) {
      feat.classList.toggle("is-lit", follows.has(feat.dataset.feat!));
      feat.querySelector(".pf-row")?.classList.toggle("is-asked", row !== null && feat.dataset.feat === row.key);
    }
  }
}

/** The line a wait arrow belongs to, by its key; null off every arrow. */
function waitKey(target: EventTarget | null): string | null {
  return (target as Element | null)?.closest?.<HTMLElement>(".pf-wait")?.dataset.wait ?? null;
}
