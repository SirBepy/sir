// "Drafts" pane-window body: the project's draft messages, opened on
// people rather than on every message ever written. This chat's open drafts
// are pinned on top, then one row per person and per place; each ticket
// tracker in use (Shortcut, Linear) gets a tab with one row per ticket. Only
// open things show until the eye reveals the done ones, in place and quieter;
// there are no fold rows. One line per draft: state is an icon, never a word,
// and the text itself only shows once a draft is opened. Grouping rules live
// in drafts-grouping.ts; this module owns the list, the person and ticket
// views, drafts-editor.ts one open card.

import { invoke } from "../../shared/ipc";
import { getTransport, type Unlisten } from "../../shared/transport";
import { DraftsEditor } from "./drafts-editor";
import { RodgeDraftEditor } from "./drafts-rodge-editor";
import { listHtml, personHtml, ticketHtml, type RenderCtx } from "./drafts-panel-render";
import { isOpen } from "./drafts-grouping";
import type { MessageDraft, Person, RodgeDraftPointer } from "../../types/ipc.generated";
import "./drafts-panel.css";

export interface DraftsPanelHandle {
  setSessionScope(sessionId: string | null): void;
  openDraft(id: string): void;
  refresh(): void;
  destroy(): void;
}

interface DraftsView {
  drafts: MessageDraft[];
  people?: Person[];
}

type View =
  | { kind: "list" }
  | { kind: "person"; key: string }
  | { kind: "ticket"; key: string };

class DraftsPanel implements DraftsPanelHandle {
  private root: HTMLElement;
  private drafts: MessageDraft[] = [];
  private people: Person[] = [];
  /** rodge's waiting drafts as pointer rows. Only ids and headers: a draft's text is fetched when it is opened. */
  private rodge: RodgeDraftPointer[] = [];
  private rodgeNote: string | null = null;
  private rodgeOpenId: string | null = null;
  private rodgeEditor: RodgeDraftEditor | null = null;
  private destroyed = false;
  private sessionId: string | null = null;
  private view: View = { kind: "list" };
  /** "people", or a tracker group's key. */
  private tab = "people";
  /** Done drafts stay hidden until the eye is on. Kept for this panel's
   *  lifetime only: a reopened panel starts on what is open. */
  private showDone = false;
  private openId: string | null = null;
  private pendingOpenId: string | null = null;
  private editor: DraftsEditor | null = null;
  /** What the list/person view last wrote into `root`; null while the editor owns it. */
  private lastHtml: string | null = null;
  private unlisten: Unlisten | null = null;
  private focusHandler: (() => void) | null = null;
  /** Live view of this panel's state for the HTML builders. */
  private readonly renderCtx: RenderCtx = (() => {
    const panel = this;
    return {
      get drafts() { return panel.drafts; },
      get people() { return panel.people; },
      get rodge() { return panel.rodge; },
      get rodgeNote() { return panel.rodgeNote; },
      get sessionId() { return panel.sessionId; },
      get showDone() { return panel.showDone; },
      get tab() { return panel.tab; },
      resetTab() { panel.tab = "people"; },
      toList() { panel.view = { kind: "list" }; },
    };
  })();

  constructor(root: HTMLElement, private onOpenCount?: (n: number) => void) {
    this.root = root;
    this.root.classList.add("drafts-panel");
    this.root.addEventListener("click", this.onClick);
    void this.subscribeLive();
    this.focusHandler = () => this.refresh();
    window.addEventListener("focus", this.focusHandler);
    this.render();
  }

  setSessionScope(sessionId: string | null): void {
    if (this.sessionId === sessionId) return;
    this.disposeEditor();
    this.sessionId = sessionId;
    this.drafts = [];
    this.people = [];
    // The previous chat's count must not linger while this one's fetch is
    // in flight, or after it fails.
    this.onOpenCount?.(0);
    this.view = { kind: "list" };
    this.tab = "people";
    this.showDone = false;
    this.openId = null;
    this.pendingOpenId = null;
    this.render();
    this.refresh();
  }

  /** Opens straight onto one card. The id has to survive the in-flight list
   *  fetch: at mount time nothing is loaded yet, and `render` drops an `openId`
   *  it cannot find, so it is applied once the drafts actually land. */
  openDraft(id: string): void {
    this.pendingOpenId = id;
    this.openId = null;
    this.refresh();
  }

  /** Open drafts plus rodge's waiting ones: the split strip's count. */
  private reportCount(): void {
    const now = Date.now();
    this.onOpenCount?.(this.drafts.filter((d) => isOpen(d, now)).length + this.rodge.length);
  }

  /** The pointer rows of rodge's drafts. Not tied to a chat: they are Joe's mail, whichever project is open.
   *  A rodge that is closed or not signed in shows nothing; an answer it got wrong shows one quiet line. */
  private refreshRodge(): void {
    void invoke<{ drafts: RodgeDraftPointer[] }>("rodge_drafts_list")
      .then((view) => {
        this.rodge = Array.isArray(view?.drafts) ? view.drafts : [];
        this.rodgeNote = null;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.rodge = [];
        // Only the daemon's two fixed sentences for "rodge answered wrongly" earn a line; closed, signed out,
        // switched off or any other failure leaves the panel as it was.
        this.rodgeNote = /^rodge(?: answered HTTP|'s answer was refused)/.test(msg) ? msg : null;
      })
      .then(() => {
        if (this.destroyed) return;
        if (this.rodgeOpenId && !this.rodge.some((d) => d.id === this.rodgeOpenId) && !this.rodgeEditor) this.rodgeOpenId = null;
        this.reportCount();
        this.render();
      });
  }

  private closeRodge(): void {
    this.rodgeEditor?.destroy();
    this.rodgeEditor = null;
    this.rodgeOpenId = null;
  }

  refresh(): void {
    this.refreshRodge();
    const sid = this.sessionId;
    if (!sid) return;
    void invoke<DraftsView>("list_message_drafts", { sessionId: sid })
      .then((view) => {
        // A scope change mid-flight must not paint the previous project's cards.
        if (this.sessionId !== sid) return;
        this.drafts = Array.isArray(view?.drafts) ? view.drafts : [];
        this.people = Array.isArray(view?.people) ? view.people : [];
        this.reportCount();
        if (this.pendingOpenId) {
          const wanted = this.pendingOpenId;
          this.pendingOpenId = null;
          if (this.drafts.some((d) => d.id === wanted)) this.openId = wanted;
        }
        this.render();
      })
      .catch((err) => console.error("[drafts-panel] list_message_drafts failed", err));
  }

  destroy(): void {
    this.destroyed = true;
    this.disposeEditor();
    this.closeRodge();
    this.root.removeEventListener("click", this.onClick);
    if (this.unlisten) {
      try { this.unlisten(); } catch { /* ignore */ }
      this.unlisten = null;
    }
    if (this.focusHandler) {
      window.removeEventListener("focus", this.focusHandler);
      this.focusHandler = null;
    }
  }

  private async subscribeLive(): Promise<void> {
    try {
      // Kebab, not the snake_case name it is published under: the daemon
      // renames it on the way out on both transports (`GLOBAL_EVENT_MAP`,
      // `handle_daemon_notification`), and the snake name silently matches
      // nothing.
      this.unlisten = await getTransport().listen<{ project_id?: string }>(
        "message-drafts-changed",
        () => this.refresh(),
      );
    } catch (err) {
      console.warn("[drafts-panel] listen(message-drafts-changed) failed", err);
    }
  }

  private disposeEditor(): void {
    this.editor?.destroy();
    this.editor = null;
  }

  // ── Render ──────────────────────────────────────────────────────────────

  private render(): void {
    // An open card keeps itself whatever a list refresh says (rodge restarting, the draft sent in Gmail):
    // it holds unsaved typing, and only Back or a failed-free save closes it.
    if (this.rodgeOpenId && this.rodgeEditor) return;
    const pointer = this.rodgeOpenId ? this.rodge.find((d) => d.id === this.rodgeOpenId) : undefined;
    if (this.rodgeOpenId && pointer) {
      this.disposeEditor();
      this.root.innerHTML = "";
      this.lastHtml = null;
      this.rodgeEditor = new RodgeDraftEditor(this.root, pointer, {
        onBack: () => this.closeRodge2(),
        onChanged: () => this.refreshRodge(),
      });
      return;
    }
    if (this.rodgeEditor) this.closeRodge();
    const open = this.drafts.find((d) => d.id === this.openId);
    if (this.openId && !open) {
      // Deleted underneath us, or a scope change: fall back to the list rather
      // than leaving a detached editor pointing at nothing.
      this.openId = null;
    }
    if (open && this.sessionId) {
      if (this.editor) {
        this.editor.update(open);
        return;
      }
      this.root.innerHTML = "";
      this.lastHtml = null;
      this.editor = new DraftsEditor(this.root, open, {
        sessionId: this.sessionId,
        onBack: () => this.closeEditor(),
        onChanged: () => this.refresh(),
      });
      return;
    }
    this.disposeEditor();
    const html = this.view.kind === "person" ? personHtml(this.renderCtx, this.view.key)
      : this.view.kind === "ticket" ? ticketHtml(this.renderCtx, this.view.key)
      : listHtml(this.renderCtx);
    // Clicking into an unfocused window fires `focus`, whose refresh lands
    // between mousedown and mouseup; replacing the row there swallows the
    // click. An unchanged list therefore keeps its DOM.
    if (html === this.lastHtml) return;
    const scroll = this.root.scrollTop;
    this.root.innerHTML = html;
    this.lastHtml = html;
    // A live refresh repaints the whole list; keep the reader where they were.
    this.root.scrollTop = scroll;
  }

  private closeRodge2(): void {
    this.closeRodge();
    this.lastHtml = null;
    this.render();
  }

  private closeEditor(): void {
    this.disposeEditor();
    this.openId = null;
    this.render();
  }

  private onClick = (ev: MouseEvent): void => {
    const el = ev.target as HTMLElement;
    if (el.closest("[data-eye]")) {
      this.showDone = !this.showDone;
      this.render();
      return;
    }
    const tab = el.closest<HTMLElement>("[data-tab]");
    if (tab) {
      this.tab = tab.dataset.tab!;
      this.root.scrollTop = 0;
      this.render();
      return;
    }
    const person = el.closest<HTMLElement>("[data-person]");
    if (person) {
      this.view = { kind: "person", key: person.dataset.person! };
      this.root.scrollTop = 0;
      this.render();
      return;
    }
    const ticket = el.closest<HTMLElement>("[data-ticket]");
    if (ticket) {
      this.view = { kind: "ticket", key: ticket.dataset.ticket! };
      this.root.scrollTop = 0;
      this.render();
      return;
    }
    if (el.closest("[data-list]")) {
      this.view = { kind: "list" };
      this.render();
      return;
    }
    const rodge = el.closest<HTMLElement>("[data-rodge]");
    if (rodge) {
      this.rodgeOpenId = rodge.dataset.rodge ?? null;
      this.render();
      return;
    }
    const card = el.closest<HTMLElement>("[data-open]");
    if (!card) return;
    this.openId = card.dataset.open ?? null;
    this.render();
  };
}

/** `onOpenCount` hears how many drafts are still open after every fetch: the
 *  split's strip shows it on the Drafts icon. */
export function mountDraftsPanel(root: HTMLElement, onOpenCount?: (n: number) => void): DraftsPanelHandle {
  return new DraftsPanel(root, onOpenCount);
}
