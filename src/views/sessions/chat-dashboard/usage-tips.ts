// The Usage card's tooltip: whatever part of the card the pointer is over, or the keyboard is on, gets a small box that says
// what that part means (wording in usage-tip-text.ts). One box for the whole window, body-parented so no card edge clips it,
// placed above its anchor, flipped below when there is no room, and clamped to the viewport on both axes.
// The text is read from the anchor's data attributes at the moment it opens, and again after a poll patches them.

import { dialTip, metricTip, nameTip, providerTip, type LimitWindow, type MetricFacts, type MetricPart, type TipText } from "./usage-tip-text";

const MARGIN = 8;
const GAP = 8;
/** A touch has no hover-out: a tip shown by a tap closes itself. */
const TOUCH_HIDE_MS = 4000;
const TIP_ID = "ug-tip";

function factsOf(met: HTMLElement): MetricFacts {
  const num = (v: string | undefined): number | null => (v === undefined || v === "" ? null : Number(v));
  return { win: (met.dataset["win"] === "7d" ? "7d" : "5h") as LimitWindow, pct: num(met.dataset["pct"]), safe: num(met.dataset["safe"]), resetIso: met.dataset["reset"] || null };
}

/** What `anchor` (an element with `data-tip`) explains, from the card's current figures. */
export function tipFor(anchor: HTMLElement, now: number = Date.now()): TipText | null {
  const part = anchor.dataset["tip"];
  const acct = anchor.closest<HTMLElement>(".ug-acct");
  if (!part || !acct) return null;
  const label = acct.dataset["label"] ?? "";
  const provider = acct.querySelector<HTMLElement>(".ug-prov")?.textContent ?? "";
  if (part === "dial") return dialTip(label, [...acct.querySelectorAll<HTMLElement>(".ug-met")].map(factsOf));
  if (part === "name") return nameTip(label, provider);
  if (part === "prov") return providerTip(anchor.dataset["prov"] ?? "", provider);
  const met = anchor.closest<HTMLElement>(".ug-met");
  if (!met) return null;
  return metricTip(part as MetricPart, factsOf(met), now);
}

let box: HTMLElement | null = null;

function ensureBox(): HTMLElement {
  if (box?.isConnected) return box;
  box = document.createElement("div");
  box.className = "ug-tip";
  box.id = TIP_ID;
  box.setAttribute("role", "tooltip");
  document.body.appendChild(box);
  return box;
}

function fill(el: HTMLElement, text: TipText): void {
  el.replaceChildren();
  const add = (cls: string, s: string): void => {
    const row = document.createElement("div");
    row.className = cls;
    row.textContent = s;
    el.appendChild(row);
  };
  add("ug-tip-t", text.title);
  for (const line of text.lines) add("ug-tip-l", line);
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, Math.max(lo, hi)));

function place(el: HTMLElement, anchor: HTMLElement): void {
  const a = anchor.getBoundingClientRect();
  // offsetWidth, not getBoundingClientRect: the box is mid-scale while it fades in.
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = clamp(a.left + a.width / 2 - w / 2, MARGIN, window.innerWidth - w - MARGIN);
  let top = a.top - h - GAP;
  let above = true;
  if (top < MARGIN) {
    above = false;
    top = clamp(a.bottom + GAP, MARGIN, window.innerHeight - h - MARGIN);
  }
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  // Grows from the anchor, and settles in the direction it came from.
  el.style.setProperty("--ug-tip-ox", `${clamp(a.left + a.width / 2 - left, 0, w)}px`);
  el.style.setProperty("--ug-tip-oy", above ? "100%" : "0%");
  el.style.setProperty("--ug-tip-dy", above ? "4px" : "-4px");
}

export interface UsageTips {
  /** Re-reads the open tip's text: a poll changed the figures under it. */
  refresh(): void;
  /** Closes the tip now. */
  hide(): void;
  destroy(): void;
}

/** Wires the tooltip for every `[data-tip]` part inside `root`: the pointer over it, or focus on it. */
export function attachUsageTips(root: HTMLElement): UsageTips {
  let anchor: HTMLElement | null = null;
  let touchTimer: ReturnType<typeof setTimeout> | null = null;

  const hide = (): void => {
    anchor?.removeAttribute("aria-describedby");
    anchor = null;
    if (touchTimer !== null) clearTimeout(touchTimer);
    touchTimer = null;
    box?.classList.remove("is-open");
  };

  const show = (next: HTMLElement, touch: boolean): void => {
    const text = tipFor(next);
    if (!text) return hide();
    const el = ensureBox();
    if (anchor && anchor !== next) anchor.removeAttribute("aria-describedby");
    anchor = next;
    next.setAttribute("aria-describedby", TIP_ID);
    fill(el, text);
    place(el, next);
    el.classList.add("is-open");
    if (touchTimer !== null) clearTimeout(touchTimer);
    touchTimer = touch ? setTimeout(hide, TOUCH_HIDE_MS) : null;
  };

  const partOf = (e: Event): HTMLElement | null => (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tip]") ?? null;

  const onOver = (e: Event): void => {
    const part = partOf(e);
    if (!part) return hide();
    if (part !== anchor) show(part, (e as PointerEvent).pointerType === "touch");
  };
  const onFocusIn = (e: Event): void => {
    const part = partOf(e);
    if (part) show(part, false);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") hide();
  };
  // A tap anywhere else closes a tip a tap opened.
  const onDocDown = (e: Event): void => {
    if (anchor && !anchor.contains(e.target as Node)) hide();
  };

  root.addEventListener("pointerover", onOver);
  root.addEventListener("pointerleave", hide);
  root.addEventListener("focusin", onFocusIn);
  root.addEventListener("focusout", hide);
  root.addEventListener("keydown", onKey);
  document.addEventListener("pointerdown", onDocDown, true);
  window.addEventListener("scroll", hide, true);

  return {
    refresh: () => {
      if (!anchor) return;
      if (!anchor.isConnected) return hide();
      const text = tipFor(anchor);
      if (!text || !box) return hide();
      fill(box, text);
      place(box, anchor);
    },
    hide,
    destroy: () => {
      hide();
      root.removeEventListener("pointerover", onOver);
      root.removeEventListener("pointerleave", hide);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", hide);
      root.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDocDown, true);
      window.removeEventListener("scroll", hide, true);
    },
  };
}
