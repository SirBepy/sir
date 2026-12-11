// The sub pane's one-line plan (docs/architecture/chat-dashboard.md "Chat sheet"): "Step 14 of 22 ·
// Write briefs 11-15" with a thin segmented bar along its foot; a click opens the whole list over the
// pane, scrolled so the step in hand sits in the middle. The steps are the ones the Plan card's chat
// card shows (SubCardItem.steps, or `lastPlan` for a finished sub whose plan the list does not carry),
// so the two can never disagree. A sub with no plan draws no line and reserves no room.

import { escapeHtml as esc } from "../../../shared/escape-html";
import "./sub-step-line.css";

export interface StepIn {
  text: string;
  status: string;
}

export type SegState = "done" | "active" | "rest";

export interface StepLineModel {
  /** "Step 14 of 22", "All 22 steps done" or "7 of 22 done". */
  label: string;
  /** The active step's text; empty when no step is active. */
  name: string;
  segs: SegState[];
  /** The active step's index, or -1. */
  active: number;
}

const finished = (s: StepIn): boolean => s.status === "done" || s.status === "skipped";

/** What the line says for `steps`, or null when there is no plan to draw. */
export function stepLineModel(steps: readonly StepIn[] | null | undefined): StepLineModel | null {
  if (!steps || steps.length === 0) return null;
  const m = steps.length;
  const active = steps.findIndex((s) => s.status === "active");
  const done = steps.filter(finished).length;
  const segs = steps.map((s, i): SegState => (i === active ? "active" : s.status === "done" ? "done" : "rest"));
  if (active >= 0) return { label: `Step ${active + 1} of ${m}`, name: steps[active]!.text, segs, active };
  if (done === m) return { label: `All ${m} steps done`, name: "", segs, active: -1 };
  return { label: `${done} of ${m} done`, name: "", segs, active: -1 };
}

const STEP_ICON: Record<string, string> = { done: "ph-check-circle", active: "ph-circle-notch", pending: "ph-circle", skipped: "ph-minus-circle" };

export class SubStepLine {
  private readonly btn: HTMLButtonElement;
  private readonly num: HTMLElement;
  private readonly name: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly list: HTMLElement;
  private opened = false;
  private model: StepLineModel | null = null;
  private lastActive = "";
  private disposed = false;

  private readonly onBtn = (): void => (this.opened ? this.close() : this.open());

  /** Capture phase: the sheet's own Escape handler yields while the list is up (`isOpen`), and the list
   *  closes first, then the pane, then the sheet. */
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.isComposing || !this.opened) return;
    e.stopPropagation();
    e.preventDefault();
    this.close();
    this.btn.focus();
  };

  private readonly onDown = (e: Event): void => {
    if (this.opened && !this.host.contains(e.target as Node)) this.close();
  };

  constructor(private readonly host: HTMLElement) {
    host.hidden = true;
    host.innerHTML = `<button type="button" class="sbp-prog" aria-expanded="false" aria-haspopup="true"><span class="sbp-prog-n"></span><span class="sbp-prog-t"></span><i class="ph ph-caret-down sbp-prog-c" aria-hidden="true"></i><span class="sbp-bar" aria-hidden="true"></span></button><div class="sbp-plist" inert><div class="sbp-plist-in"></div></div>`;
    this.btn = host.querySelector(".sbp-prog")!;
    this.num = host.querySelector(".sbp-prog-n")!;
    this.name = host.querySelector(".sbp-prog-t")!;
    this.bar = host.querySelector(".sbp-bar")!;
    this.list = host.querySelector(".sbp-plist-in")!;
    this.btn.addEventListener("click", this.onBtn);
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** Draws `steps` (null: no plan, the line goes away). Rows and segments are patched in place, so a plan
   *  update never replays the list's opening or moves what Joe is reading. */
  set(steps: readonly StepIn[] | null | undefined, isFinished: boolean): void {
    if (this.disposed) return;
    const model = stepLineModel(steps);
    this.model = model;
    if (!model || !steps) {
      this.close();
      this.host.hidden = true;
      return;
    }
    this.host.hidden = false;
    if (this.num.textContent !== model.label) this.num.textContent = model.label;
    const tail = model.name ? ` · ${model.name}` : "";
    if (this.name.textContent !== tail) this.name.textContent = tail;
    this.patchList(this.bar, model.segs.length, "span", (el, i) => {
      const c = `sbp-seg sbp-seg--${model.segs[i]}`;
      if (el.className !== c) el.className = c;
    });
    this.patchList(this.list, steps.length, "div", (el, i) => {
      const st = steps[i]!;
      // A finished sub's step that was never ticked off reads as left open, as the chat card shows it.
      const left = isFinished && (st.status === "pending" || st.status === "active");
      const status = left ? "left" : st.status;
      const icon = left ? "ph-circle-dashed" : (STEP_ICON[st.status] ?? "ph-circle");
      const html = `<i class="ph ${icon}"></i><span class="sbp-plist-l">${esc(st.text)}</span>`;
      if (el.dataset.html !== html) {
        el.dataset.html = html;
        el.innerHTML = html;
      }
      const c = `sbp-step sbp-step--${status}`;
      if (el.className !== c) el.className = c;
    });
    if (this.opened) this.centre();
  }

  /** Keeps exactly `n` children of `parent` (adds or drops at the tail) and lets `fill` patch each. */
  private patchList(parent: HTMLElement, n: number, tag: string, fill: (el: HTMLElement, i: number) => void): void {
    while (parent.children.length > n) parent.lastElementChild!.remove();
    while (parent.children.length < n) parent.appendChild(document.createElement(tag));
    for (let i = 0; i < n; i++) fill(parent.children[i] as HTMLElement, i);
  }

  open(): void {
    if (this.disposed || this.opened || !this.model) return;
    this.opened = true;
    this.host.dataset.open = "";
    this.btn.setAttribute("aria-expanded", "true");
    this.host.querySelector(".sbp-plist")!.removeAttribute("inert");
    document.addEventListener("keydown", this.onKey, true);
    document.addEventListener("pointerdown", this.onDown, true);
    this.lastActive = "";
    this.centre();
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    delete this.host.dataset.open;
    this.btn.setAttribute("aria-expanded", "false");
    this.host.querySelector(".sbp-plist")?.setAttribute("inert", "");
    document.removeEventListener("keydown", this.onKey, true);
    document.removeEventListener("pointerdown", this.onDown, true);
  }

  /** The step in hand sits in the middle of the list; again only when it moves on. */
  private centre(): void {
    const i = this.model?.active ?? -1;
    const row = i >= 0 ? (this.list.children[i] as HTMLElement | undefined) : undefined;
    const key = `${i}|${row?.textContent ?? ""}`;
    if (!row || key === this.lastActive) return;
    this.lastActive = key;
    this.list.scrollTop = row.offsetTop - (this.list.clientHeight - row.offsetHeight) / 2;
  }

  dispose(): void {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    this.btn.removeEventListener("click", this.onBtn);
    this.host.replaceChildren();
  }
}
