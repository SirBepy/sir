// Shared hover tooltip for `.info-tooltip` boxes (tooltips.css), delegated so
// it survives re-renders. Two placements: "side" (sidebar rows, anchor via
// [data-tip]) and "above" (settings info-icons, anchor + text via .info-wrap).
// Outside-tap dismiss builds on outside-dismiss.ts, shared with
// anchored-popover.ts (ai_todo 470).

import { wireOutsideDismiss } from "./outside-dismiss";

const PAD_SIDE = 10;
const PAD_ABOVE = 8;
// Backstop for a tap that shows the tooltip but is then followed by
// navigation away, so the box (parented to document.body) can't survive
// past this on a view where nothing else ever dismisses it.
const AUTO_HIDE_MS = 3000;

let box: HTMLElement | null = null;
let currentAnchor: HTMLElement | null = null;
let autoHideTimer: ReturnType<typeof setTimeout> | null = null;
let globalDismissWired = false;

function ensureBox(): HTMLElement {
  if (box?.isConnected) return box;
  box = document.createElement("div");
  box.className = "info-tooltip cc-row-tip";
  document.body.appendChild(box);
  return box;
}

export function hideRowTooltip(): void {
  if (box) box.style.display = "none";
  currentAnchor = null;
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
}

// Touch has no hover-out, so mouseover/mouseout alone (below) never dismiss a
// tap-shown tooltip. Mobile's touch-to-mouse mapping fires pointerdown BEFORE
// the compatibility mouseover, so this always resolves the PREVIOUS tooltip
// before show() reacts to the new tap - wired lazily on first show().
function wireGlobalDismiss(): void {
  if (globalDismissWired) return;
  globalDismissWired = true;
  wireOutsideDismiss({
    isInside: (target) => !currentAnchor || currentAnchor.contains(target) || !!box?.contains(target),
    onDismiss: hideRowTooltip,
    eventType: "pointerdown",
  });
}

// Prefer the right side (sidebar rail lives on the left edge); flip left when
// there isn't room, and clamp vertically so it never leaves the viewport.
function placeSide(a: DOMRect, t: DOMRect): { left: number; top: number } {
  let left = a.right + PAD_SIDE;
  if (left + t.width > window.innerWidth - PAD_SIDE) left = a.left - t.width - PAD_SIDE;
  if (left < PAD_SIDE) left = PAD_SIDE;
  let top = a.top + a.height / 2 - t.height / 2;
  if (top < PAD_SIDE) top = PAD_SIDE;
  if (top + t.height > window.innerHeight - PAD_SIDE) top = window.innerHeight - PAD_SIDE - t.height;
  return { left, top };
}

// Centered above the icon; flips below when there isn't room above. Clamps
// horizontally only, matching the original settings behaviour.
function placeAbove(a: DOMRect, t: DOMRect): { left: number; top: number } {
  let top = a.top - t.height - PAD_ABOVE;
  let left = a.left + a.width / 2 - t.width / 2;
  if (left < PAD_ABOVE) left = PAD_ABOVE;
  if (left + t.width > window.innerWidth - PAD_ABOVE) left = window.innerWidth - PAD_ABOVE - t.width;
  if (top < PAD_ABOVE) top = a.bottom + PAD_ABOVE;
  return { left, top };
}

// Under the anchor, left edges aligned (the Feed's kind marks: the card's own title sits to the right of the mark, so a box
// below it never covers the words it explains); flips above when the bottom edge has no room.
function placeBelow(a: DOMRect, t: DOMRect, after: DOMRect | null): { left: number; top: number } {
  // A settings row names its kind right beside the mark: a box under the mark would cover the rows below it, so when there is
  // room it sits after that name, level with the row. Too narrow (a phone) falls through to the box under the mark.
  if (after && after.right + PAD_SIDE + t.width <= window.innerWidth - PAD_ABOVE) {
    const top = Math.min(Math.max(PAD_ABOVE, a.top - PAD_ABOVE), window.innerHeight - PAD_ABOVE - t.height);
    return { left: after.right + PAD_SIDE, top };
  }
  let left = a.left;
  if (left + t.width > window.innerWidth - PAD_ABOVE) left = window.innerWidth - PAD_ABOVE - t.width;
  if (left < PAD_ABOVE) left = PAD_ABOVE;
  let top = a.bottom + PAD_ABOVE;
  if (top + t.height > window.innerHeight - PAD_ABOVE) top = Math.max(PAD_ABOVE, a.top - t.height - PAD_ABOVE);
  return { left, top };
}

/** A rich tip: the kind's name, what it means and one real example (feed-kind-marks.ts). Built with textContent only. */
function fillRich(el: HTMLElement, anchor: HTMLElement): void {
  el.replaceChildren();
  el.classList.add("is-rich");
  const line = (cls: string, text: string): void => {
    const p = document.createElement("div");
    p.className = cls;
    p.textContent = text;
    el.appendChild(p);
  };
  line("tip-name", anchor.dataset.tipName ?? "");
  const meaning = anchor.dataset.tipMeaning;
  if (meaning) line("tip-meaning", meaning);
  const example = anchor.dataset.tipExample;
  if (example) line("tip-example", `For example: “${example}”`);
}

function show(anchor: HTMLElement, text: string, placement: "side" | "above" | "below"): void {
  const el = ensureBox();
  el.classList.remove("is-rich");
  if (placement === "below") fillRich(el, anchor);
  else el.textContent = text;
  el.style.display = "block";
  const a = anchor.getBoundingClientRect();
  const t = el.getBoundingClientRect();
  const afterSel = anchor.dataset.tipAfter;
  // The words of every such name in the list, not their boxes: a settings label stretches to the control, so its box ends far
  // past the words. The longest name sets the edge, so the box covers no row's name above or below.
  let after: DOMRect | null = null;
  if (placement === "below" && afterSel) {
    for (const named of (anchor.closest("[data-tip-list]") ?? anchor.parentElement)?.querySelectorAll(afterSel) ?? []) {
      const range = document.createRange();
      range.selectNodeContents(named);
      const r = range.getBoundingClientRect();
      if (!after || r.right > after.right) after = r;
    }
  }
  const { left, top } = placement === "above" ? placeAbove(a, t) : placement === "below" ? placeBelow(a, t, after) : placeSide(a, t);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  currentAnchor = anchor;
  if (autoHideTimer) clearTimeout(autoHideTimer);
  autoHideTimer = setTimeout(hideRowTooltip, AUTO_HIDE_MS);
  wireGlobalDismiss();
}

export interface TooltipOpts {
  /** "side" (default): anchor + text via `[data-tip]`. "above": anchor is
   *  `.info-icon`, text read from the sibling `.info-tooltip` in `.info-wrap`.
   *  "below": a rich tip for a Feed kind mark, anchor + pieces via `[data-tip-name]`,
   *  `data-tip-meaning`, `data-tip-example`; an optional `data-tip-after` (a selector, searched in the anchor's nearest
 *  `[data-tip-list]`) puts the box after the longest of those names when it fits. */
  placement?: "side" | "above" | "below";
}

/** Wire delegated hover tooltips for every anchor inside `root`. Safe to call
 *  repeatedly; only the first call per element binds. */
export function attachTooltips(root: HTMLElement, opts?: TooltipOpts): void {
  if (root.dataset.tipWired === "1") return;
  root.dataset.tipWired = "1";
  const placement = opts?.placement ?? "side";
  const selector = placement === "above" ? ".info-icon" : placement === "below" ? "[data-tip-name]" : "[data-tip]";

  const textOf = (anchor: HTMLElement): string | undefined =>
    placement === "above"
      ? anchor.closest(".info-wrap")?.querySelector(".info-tooltip")?.textContent ?? undefined
      : placement === "below" ? anchor.dataset.tipName : anchor.dataset.tip;

  root.addEventListener("mouseover", (e) => {
    const anchor = (e.target as HTMLElement).closest<HTMLElement>(selector);
    const text = anchor && textOf(anchor);
    if (anchor && text) show(anchor, text, placement);
  });
  root.addEventListener("mouseout", (e) => {
    const anchor = (e.target as HTMLElement).closest<HTMLElement>(selector);
    const to = (e as MouseEvent).relatedTarget as HTMLElement | null;
    if (anchor && (!to || !anchor.contains(to))) hideRowTooltip();
  });
  root.addEventListener("scroll", hideRowTooltip, true);
}

/** Sidebar-row wrapper: side placement via `[data-tip]`. */
export function attachRowTooltips(root: HTMLElement): void {
  attachTooltips(root, { placement: "side" });
}
