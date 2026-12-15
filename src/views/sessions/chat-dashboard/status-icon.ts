// The chat sheet's status icon (docs/architecture/chat-dashboard.md "Chat sheet"):
// a bare glyph inside the empty message box at its left, which becomes a smaller circled badge on the
// box's top-left edge once something is typed (status-icon.css), so it never takes width from the text. Idle shows the chat icon;
// while a turn runs it shows the running call's own icon with a spot of light
// circling it. Hovering shows the one status line the thinking bar would say.
//
// A sibling of `.session-composer` inside `.composer-shell`, never a child of the
// composer's row: Composer rewrites its own innerHTML on render and would wipe it.

import { formatElapsed } from "../../../shared/time";
import { localTime } from "../../../shared/formatters";
import { visibleInterval } from "../../../shared/visible-interval";
import { onThinkingChange, thinkingSnapshot } from "../session-thinking-bar";
import "./status-icon.css";

export const IDLE_ICON = "ph-chats-teardrop";
const OPEN_HINT = "click to open the chat";

/** The tip's text for a chat that is working (`text` is the status line) or resting. */
export function tipText(snap: { busy: boolean; text: string; startedAt: number }, idleAt: number | null, now: number): string {
  if (snap.busy) {
    const elapsed = snap.startedAt ? ` · ${formatElapsed(now - snap.startedAt)}` : "";
    return `${snap.text}${elapsed} · ${OPEN_HINT}`;
  }
  return `${idleAt ? `Idle since ${localTime(new Date(idleAt))}` : "Idle"} · ${OPEN_HINT}`;
}

/** The glyph a Phosphor class draws, read once per class: the light is a second
 *  copy of the glyph (`data-g`) masked to a moving spot, so it must be the same character. */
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
      `<div class="cs-tip" role="tooltip"></div>`;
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
      if (this.workFace.className !== cls) {
        this.workFace.className = cls;
        this.workFace.dataset.g = "";
      }
      if (!this.workFace.dataset.g) this.workFace.dataset.g = glyphOf(this.workFace);
      if (this.tick === null) this.tick = visibleInterval(() => this.paintTip(), 1000);
    } else if (this.tick !== null) {
      this.tick();
      this.tick = null;
    }
    this.paintTip();
  }

  private paintTip(): void {
    const text = tipText(thinkingSnapshot(), this.idleAt, Date.now());
    if (text === this.lastTip) return;
    this.lastTip = text;
    this.tip.textContent = text;
    this.button.setAttribute("aria-label", text);
  }

  dispose(): void {
    this.off?.();
    this.off = null;
    this.tick?.();
    this.tick = null;
    this.el.remove();
  }
}
