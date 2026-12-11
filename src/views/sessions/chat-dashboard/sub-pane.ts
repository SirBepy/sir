// The sub pane (docs/architecture/chat-dashboard.md "Chat sheet"): a click on a "Started sub" row opens
// that sub beside the chat, inside the sheet's dock. Header (kind icon, name, state, Full sub, X), the
// sub's own transcript, its own status line with Stop and its own message box.
//
// Two things in it are second instances living beside the main chat's, so each is owned here and
// released here:
//  - the transcript is a CardTranscript (chat-card-transcript.ts): a second ChatRenderer with its own
//    live feed, started and stopped exactly as the Plan card's Chat view does (transcript-watch.ts
//    holds the tail until the last holder lets go). Its box is `.pf-chatview`, so the dashboard's
//    handlers that act on the window's own chat (`onCards`) leave it alone.
//  - the message box is mountSubComposer (sub-composer.ts), the same embedded Composer the Plan card
//    mounts: its text, held messages and send are all keyed by the sub's id, so nothing it holds is the
//    main chat's. It is destroyed with the pane or when the pane switches sub.

import type { Instance } from "../../../types/ipc.generated";
import { invoke } from "../../../shared/ipc";
import { subWhy, type SubCardItem, type SubCardKind } from "../../../shared/chat/dashboard/subs-model";
import type { Composer } from "../../../shared/chat/composer";
import { CardTranscript, CARD_TRANSCRIPT_HTML } from "./chat-card-transcript";
import { mountSubComposer } from "./sub-composer";
import { STATE_WORD } from "./sub-rows";
import { lastPlan } from "./chat-card";
import { SubStepLine, type StepIn } from "./sub-step-line";
import { glyphOf } from "./status-icon";
import "./sub-pane.css";

export interface SubPaneDeps {
  /** The sheet's `.cs-sub` slot. */
  host: HTMLElement;
  instance(id: string): Instance | undefined;
  /** The main chat's folder, for a sub the instance list carries no folder for. */
  cwd(): string | null;
  /** The Phosphor icon name (no `ph-`) of the sub's kind. */
  kindIcon(sub: SubCardItem): string;
  /** A click on a question card still waiting in the sub's transcript. */
  answer(subId: string, cardId: string): void;
  /** "Full sub": the old way, the whole pane swaps to the sub. */
  openFull(subId: string): void;
  /** The X: the dashboard closes the split. */
  close(): void;
}

/** How long a closed pane's fade takes; the content stays until it is over. */
const EXIT_MS = 260;
/** The cross-fade between two subs: out, swap, in. */
const SWAP_MS = 100;

/** The icon the status line shows for a sub that is not working. */
const RESTING_ICON = "ph-chats-teardrop";
const WORKING_ICON = "ph-wrench";

export class SubPane {
  private readonly root: HTMLElement;
  private readonly body: HTMLElement;
  private readonly nowEl: HTMLElement;
  private readonly boxEl: HTMLElement;
  private readonly stepLine: SubStepLine;
  /** A finished sub's last plan read from its history (the list carries none for it): undefined while unread. */
  private readonly plans = new Map<string, StepIn[] | null>();
  private readonly reading = new Set<string>();
  private transcript: CardTranscript | null = null;
  private comp: { id: string; root: HTMLElement; composer: Composer } | null = null;
  private sub: SubCardItem | null = null;
  private exitTimer: ReturnType<typeof setTimeout> | null = null;
  private swapTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private readonly onClick = (e: MouseEvent): void => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-sp]");
    if (!t || !this.root.contains(t)) return;
    const sub = this.sub;
    if (t.dataset.sp === "close") this.deps.close();
    else if (t.dataset.sp === "full" && sub) this.deps.openFull(sub.id);
    else if (t.dataset.sp === "stop" && sub) {
      void invoke<void>("cancel_turn", { sessionId: sub.id }).catch((err) => console.error("[sub-pane] cancel_turn failed", err));
    }
  };

  constructor(private readonly deps: SubPaneDeps) {
    this.root = deps.host;
    this.root.innerHTML = `<div class="sbp-head"><span class="sbp-id"><i class="sbp-kind ph" aria-hidden="true"></i><b class="sbp-name"></b><span class="sbp-state"></span></span><span class="sbp-r"><button type="button" class="sbp-btn" data-sp="full"><i class="ph ph-arrow-square-out" aria-hidden="true"></i>Full sub</button><button type="button" class="sbp-x" data-sp="close" aria-label="Close the sub" title="Close"><i class="ph ph-x" aria-hidden="true"></i></button></span></div><div class="sbp-steps"></div><div class="sbp-swap"><div class="sbp-body"></div><div class="sbp-now" hidden><i class="sbp-ic ph" aria-hidden="true"></i><span class="sbp-now-text"></span><button type="button" class="sbp-stop" data-sp="stop" title="Stop" aria-label="Stop"></button></div><div class="sbp-box"></div></div>`;
    this.body = this.root.querySelector(".sbp-body")!;
    this.nowEl = this.root.querySelector(".sbp-now")!;
    this.boxEl = this.root.querySelector(".sbp-box")!;
    this.stepLine = new SubStepLine(this.root.querySelector(".sbp-steps")!);
    this.root.addEventListener("click", this.onClick);
  }

  /** True while the full step list is open: Escape closes it before the pane and the sheet. */
  get listOpen(): boolean {
    return this.stepLine.isOpen;
  }

  /** The sub shown now, or null while the pane is shut. */
  get subId(): string | null {
    return this.sub?.id ?? null;
  }

  /** True while a transcript or a message box is alive, so a test can count what a close left behind. */
  get alive(): boolean {
    return !!this.transcript || !!this.comp;
  }

  /** Opens `sub` in the pane: the first one draws, another swaps the content in place with a short fade. */
  show(sub: SubCardItem): void {
    if (this.disposed) return;
    this.cancelExit();
    if (this.sub?.id === sub.id) {
      this.sync([sub]);
      return;
    }
    const first = !this.sub && !this.transcript;
    this.sub = sub;
    if (first) {
      this.build(sub);
      return;
    }
    // Out, swap, in: the head's text and the swap block fade, the frame never re-slides.
    this.root.dataset.swap = "";
    if (this.swapTimer) clearTimeout(this.swapTimer);
    this.swapTimer = setTimeout(() => {
      this.swapTimer = null;
      if (this.disposed || this.sub?.id !== sub.id) return;
      this.teardownContent();
      this.build(sub);
      delete this.root.dataset.swap;
    }, SWAP_MS);
  }

  /** Shuts the pane. Its content stays through the fade, then both second instances are released. */
  hide(): void {
    if (this.disposed || (!this.sub && !this.alive)) return;
    this.sub = null;
    if (this.swapTimer) clearTimeout(this.swapTimer);
    this.swapTimer = null;
    delete this.root.dataset.swap;
    this.cancelExit();
    this.exitTimer = setTimeout(() => {
      this.exitTimer = null;
      this.teardownContent();
    }, EXIT_MS);
  }

  /** Patches the header and the status line from the sub list; nothing is rebuilt. */
  sync(subs: readonly SubCardItem[]): void {
    const cur = this.sub;
    if (!cur || this.disposed) return;
    const fresh = subs.find((s) => s.id === cur.id);
    if (fresh) this.sub = fresh;
    this.paint(this.sub!);
  }

  private cancelExit(): void {
    if (this.exitTimer) clearTimeout(this.exitTimer);
    this.exitTimer = null;
  }

  private build(sub: SubCardItem): void {
    this.paint(sub, true);
    const box = document.createElement("div");
    box.innerHTML = CARD_TRANSCRIPT_HTML;
    const chatview = box.firstElementChild as HTMLElement;
    this.body.appendChild(chatview);
    const inst = (): Instance | undefined => this.deps.instance(sub.id);
    const cwd = inst()?.cwd ?? this.deps.cwd();
    this.transcript = new CardTranscript(sub.id, chatview, {
      cwd: cwd ? String(cwd) : undefined,
      busy: inst()?.busy === true,
      instance: inst,
      finished: () => this.sub?.kind === "finished",
      answer: (cardId) => this.deps.answer(sub.id, cardId),
    });
    const root = document.createElement("div");
    root.className = "sx-msg sbp-msg";
    this.boxEl.appendChild(root);
    const composer = mountSubComposer(root, sub.id, {
      instance: (id) => this.deps.instance(id),
      cwd: () => this.deps.cwd(),
      name: () => this.sub?.name ?? sub.name,
      offlineLabel: (id) => {
        const m = this.deps.instance(id)?.machine;
        return m && m.online === false ? m.label : null;
      },
    });
    this.comp = { id: sub.id, root, composer };
  }

  private teardownContent(): void {
    this.stepLine.set(null, false);
    this.transcript?.destroy();
    this.transcript = null;
    this.body.replaceChildren();
    this.comp?.composer.destroy();
    this.comp?.root.remove();
    this.comp = null;
  }

  private paint(sub: SubCardItem, force = false): void {
    const set = (el: HTMLElement, text: string): void => {
      if (force || el.textContent !== text) el.textContent = text;
    };
    const q = <T extends HTMLElement>(s: string): T => this.root.querySelector<T>(s)!;
    const icon = `ph-${this.deps.kindIcon(sub)}`;
    const kind = q<HTMLElement>(".sbp-kind");
    if (kind.dataset.icon !== icon) {
      kind.dataset.icon = icon;
      kind.className = `sbp-kind ph ${icon}`;
    }
    set(q(".sbp-name"), sub.name);
    const state = q<HTMLElement>(".sbp-state");
    set(state, `· ${STATE_WORD[sub.kind]}`);
    if (state.dataset.st !== sub.kind) state.dataset.st = sub.kind;
    this.paintNow(sub, sub.kind);
    this.paintSteps(sub);
  }

  /** The one-line plan: the sub's own steps, or for a finished sub with none listed its last write_plan
   *  read from its history, the way the Plan card's Steps view does. */
  private paintSteps(sub: SubCardItem): void {
    const done = sub.kind === "finished";
    let steps: readonly StepIn[] | null | undefined = sub.steps?.length ? sub.steps : null;
    if (!steps && done) {
      if (this.plans.has(sub.id)) steps = this.plans.get(sub.id);
      else if (!this.reading.has(sub.id)) {
        this.reading.add(sub.id);
        const cwd = this.deps.instance(sub.id)?.cwd ?? this.deps.cwd();
        void lastPlan(sub.id, cwd ? String(cwd) : null)
          .then((p) => this.plans.set(sub.id, p))
          .catch((e) => console.warn("[sub-pane] reading the plan failed:", e))
          .finally(() => {
            this.reading.delete(sub.id);
            if (!this.disposed && this.sub?.id === sub.id) this.paintSteps(this.sub);
          });
      }
    }
    this.stepLine.set(steps, done);
  }

  /** The status line: the sub's own, never the main chat's node (that one drives the main chat's held
   *  messages and chips). Working shows what the sub last did and a Stop; anything else its state in words. */
  private paintNow(sub: SubCardItem, kind: SubCardKind): void {
    const working = kind === "working";
    const text = subWhy(sub);
    const label = this.nowEl.querySelector<HTMLElement>(".sbp-now-text")!;
    if (label.textContent !== text) label.textContent = text;
    this.nowEl.hidden = false;
    if (this.nowEl.dataset.st !== kind) this.nowEl.dataset.st = kind;
    const ic = this.nowEl.querySelector<HTMLElement>(".sbp-ic")!;
    const want = working ? WORKING_ICON : RESTING_ICON;
    if (!ic.classList.contains(want)) {
      ic.classList.remove(WORKING_ICON, RESTING_ICON);
      ic.classList.add(want);
      delete ic.dataset.g;
    }
    // The light is a second copy of the glyph, read from the font once the class is final.
    if (working && !ic.dataset.g) {
      const g = glyphOf(ic);
      if (g) ic.dataset.g = g;
    }
    this.nowEl.querySelector<HTMLElement>(".sbp-stop")!.hidden = !working;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelExit();
    if (this.swapTimer) clearTimeout(this.swapTimer);
    this.root.removeEventListener("click", this.onClick);
    this.teardownContent();
    this.stepLine.dispose();
    this.root.replaceChildren();
    this.sub = null;
  }
}
