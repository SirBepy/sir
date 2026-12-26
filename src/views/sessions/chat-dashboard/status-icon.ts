// The chat sheet's status icon (docs/architecture/chat-dashboard.md "Chat sheet"):
// a bare glyph inside the empty message box at its left, which becomes a smaller circled badge on the
// box's top-left edge once something is typed (status-icon.css), so it never takes width from the text. Idle shows the chat icon;
// while a turn runs it shows the running call's own icon with a spot of light
// circling it. Hovering lights the circle like the "+" and Send, and shows a tip of two fixed rows (status-tip.ts).
//
// A sibling of `.session-composer` inside `.composer-shell`, never a child of the
// composer's row: Composer rewrites its own innerHTML on render and would wipe it.

import { visibleInterval } from "../../../shared/visible-interval";
import { onThinkingChange, thinkingSnapshot } from "../session-thinking-bar";
import { tipLabel, tipRows } from "./status-tip";
import "./status-icon.css";

export const IDLE_ICON = "ph-chats-teardrop";

/** The glyph a Phosphor class draws, read once per class: the light is a second
 *  copy of the glyph (setLight) seen through a moving spot, so it must be the same character. */
const glyphs = new Map<string, string>();
export function glyphOf(i: HTMLElement): string {
  const cls = [...i.classList].find((c) => c.startsWith("ph-")) ?? "";
  const hit = glyphs.get(cls);
  if (hit !== undefined) return hit;
  const raw = getComputedStyle(i, "::before").content;
  // "none" / "normal" until the icon font has applied: do not cache a miss.
  if (!raw || raw === "none" || raw === "normal") return "";
  const g = raw.replace(/^["']|["']$/g, "");
  glyphs.set(cls, g);
  return g;
}

/** Lights `icon` with glyph `g` ("" puts the light out): a `.cs-light` child holding the glyph's copy in a
 *  `.cs-light-g`, whose turns status-icon.css runs. Both are kept and only the glyph swapped, so a new call's
 *  icon never restarts the turn. */
export function setLight(icon: HTMLElement, g: string): void {
  let light = icon.querySelector<HTMLElement>(":scope > .cs-light");
  if (!light) {
    if (!g) return;
    light = document.createElement("span");
    light.className = "cs-light";
    light.setAttribute("aria-hidden", "true");
    light.innerHTML = `<span class="cs-light-g"></span>`;
    icon.appendChild(light);
  }
  if (light.dataset.g === g) return;
  light.dataset.g = g;
  light.firstElementChild!.textContent = g;
}

export class StatusIcon {
  readonly el: HTMLElement;
  private readonly workFace: HTMLElement;
  private readonly tip: HTMLElement;
  private readonly button: HTMLButtonElement;
  private idleAt: number | null = null;
  private tick: (() => void) | null = null;
  private off: (() => void) | null;
  private lastTip = "";

  constructor(host: HTMLElement, private readonly onToggle: () => void = () => {}) {
    this.el = document.createElement("div");
    this.el.className = "cs-lead";
    // Three faces stay in the DOM and cross-fade: the chat icon, the running call's icon, and the
    // chevron the open sheet shows.
    this.el.innerHTML =
      `<button type="button" class="cs-ib" data-state="idle" aria-expanded="false">` +
      `<i class="ph ${IDLE_ICON} cs-face cs-face-idle"></i>` +
      `<i class="ph ph-sparkle cs-face cs-face-work"></i>` +
      `<i class="ph ph-caret-down cs-face cs-face-open"></i></button>` +
      `<div class="cs-tip" role="tooltip">` +
      `<div class="cs-tip-head"><span class="cs-tip-action"></span><span class="cs-tip-time"></span></div>` +
      `<div class="cs-tip-body"></div></div>`;
    this.button = this.el.querySelector<HTMLButtonElement>(".cs-ib")!;
    this.button.addEventListener("click", () => this.onToggle());
    // A press must not take focus from the draft Joe is typing: the box keeps its caret.
    this.button.addEventListener("mousedown", (e) => e.preventDefault());
    this.workFace = this.el.querySelector<HTMLElement>(".cs-face-work")!;
    this.tip = this.el.querySelector<HTMLElement>(".cs-tip")!;
    host.appendChild(this.el);
    this.off = onThinkingChange(() => this.sync());
    this.sync();
  }

  /** The sheet is up: the icon turns to its chevron and the hover line steps aside. */
  setOpen(open: boolean): void {
    if (this.el.hasAttribute("data-open") === open) return;
    this.el.toggleAttribute("data-open", open);
    this.button.setAttribute("aria-expanded", String(open));
  }

  /** When the chat last went idle (the dashboard knows it), for the resting tip. */
  setIdleAt(at: number | null): void {
    if (at === this.idleAt) return;
    this.idleAt = at;
    this.paintTip();
  }

  /** Reads the bar's state and patches the icon in place: a new call changes the
   *  icon class only, so the light's animation never restarts. */
  sync(): void {
    const snap = thinkingSnapshot();
    const state = snap.busy ? "busy" : "idle";
    if (this.button.dataset.state !== state) this.button.dataset.state = state;
    if (snap.busy) {
      const cls = `ph ${snap.icon} cs-face cs-face-work`;
      const changed = this.workFace.className !== cls;
      if (changed) this.workFace.className = cls;
      // A miss (the font not applied yet) keeps the old glyph only while the class is unchanged.
      const g = glyphOf(this.workFace);
      if (g || changed) setLight(this.workFace, g);
      if (this.tick === null) this.tick = visibleInterval(() => this.paintTip(), 1000);
    } else if (this.tick !== null) {
      this.tick();
      this.tick = null;
    }
    this.paintTip();
  }

  private paintTip(): void {
    const r = tipRows(thinkingSnapshot(), this.idleAt, Date.now());
    const key = JSON.stringify(r);
    if (key === this.lastTip) return;
    this.lastTip = key;
    // The rows are patched in place, never rebuilt: the clock ticks every second under a resting pointer.
    this.tip.dataset.kind = r.kind;
    this.tip.querySelector(".cs-tip-action")!.textContent = r.action;
    this.tip.querySelector(".cs-tip-time")!.textContent = r.time;
    const body = this.tip.querySelector<HTMLElement>(".cs-tip-body")!;
    body.textContent = r.target || r.note;
    body.classList.toggle("is-target", !!r.target);
    // Only read where the pointer can rest on the tip (status-icon.css makes it reachable while shown).
    if (r.full) body.title = r.full;
    else body.removeAttribute("title");
    this.button.setAttribute("aria-label", tipLabel(r));
  }

  dispose(): void {
    this.off?.();
    this.off = null;
    this.tick?.();
    this.tick = null;
    this.el.remove();
  }
}
