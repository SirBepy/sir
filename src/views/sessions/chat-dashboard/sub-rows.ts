// "Started sub <name>" rows in the chat sheet's transcript (docs/architecture/chat-dashboard.md,
// "Chat sheet"). A row stands where a main chat started a sub with `spawn_chat`; a click marks it
// selected and fires `cc-sub-row-open` for the split pane (round 5).
//
// The rows are a decorate pass over the transcript the renderer already built: the renderer is not
// touched. A row is drawn only for a sub tied to its call for certain: the `spawn_chat` result's
// own `session_id` names a sub of this chat that the instance list holds. Anything else (the result
// has not landed, it is an error, the id is no sub of this chat, the sub is gone from the list)
// draws no row and the call stays today's tool chip.

import type { RenderedMessage } from "../../../shared/chat/chat-classifiers";
import { SPAWN_CHAT_TOOL } from "../../../shared/chat/dashboard/answers-model";
import type { SubCardItem, SubCardKind } from "../../../shared/chat/dashboard/subs-model";
import { markChatMenu } from "../../../shared/chat/chat-menu-target";
import { attachSubHover, type SubHoverResolver } from "./sub-hover";
import "./sub-rows.css";

/** Fired on the row (bubbles to the document) when it is clicked or opened from the keyboard. */
export const SUB_ROW_OPEN = "cc-sub-row-open";
export interface SubRowOpenDetail { mainId: string; subId: string }

export interface DerivedSubRow {
  /** The `spawn_chat` tool_use id: the row's identity. */
  toolUseId: string;
  /** Index of the tool_use message, which is also the index of its element. */
  index: number;
  sub: SubCardItem;
}

/** The sub id a `spawn_chat` result names, or null when it names none (an error, a refusal,
 *  text that is not the route's JSON). The route answers `{"ok":true,"session_id":"..."}` for a
 *  sub that starts now, is held behind `after`, waits for a writer slot or runs in its own
 *  worktree: every one of those paths returns the id (methods/spawn_chat/mod.rs). */
export function spawnedSessionId(output: RenderedMessage["output"] | undefined): string | null {
  if (!output || output.type !== "text") return null;
  try {
    const o = JSON.parse(output.text) as { ok?: unknown; session_id?: unknown };
    return o.ok === true && typeof o.session_id === "string" && o.session_id ? o.session_id : null;
  } catch {
    return null;
  }
}

/** The rows a transcript earns, in message order. A `respawn: true` input is skipped: its id is
 *  this chat's successor, never a sub (the instance list would not hold it as one either). */
export function deriveSubRows(messages: readonly RenderedMessage[], subs: readonly SubCardItem[]): DerivedSubRow[] {
  const byId = new Map(subs.map((s) => [s.id, s]));
  const results = new Map<string, RenderedMessage>();
  for (const m of messages) if (m.kind === "tool_result" && m.tool_use_id && !m.is_error) results.set(m.tool_use_id, m);
  const seen = new Set<string>();
  const out: DerivedSubRow[] = [];
  messages.forEach((m, index) => {
    if (m.kind !== "tool_use" || m.tool !== SPAWN_CHAT_TOOL || m.parentToolUseId || !m.id) return;
    if ((m.input as { respawn?: unknown } | undefined)?.respawn === true) return;
    const id = spawnedSessionId(results.get(m.id)?.output);
    const sub = id ? byId.get(id) : undefined;
    if (!sub || seen.has(sub.id)) return;
    seen.add(sub.id);
    out.push({ toolUseId: m.id, index, sub });
  });
  return out;
}

/** The glyph at the row's right: ring-less, one per state. Finished = the filled check, working =
 *  the circling arc, asking = the question mark; a sub that is not progressing and not asking
 *  (queued, waiting, paused, limited, stopped) shows a quiet dashed circle. */
export function glyphFor(kind: SubCardKind): string {
  switch (kind) {
    case "finished": return "ph-fill ph-check-circle";
    case "working": return "ph ph-circle-notch";
    case "asking": return "ph-fill ph-question";
    default: return "ph ph-circle-dashed";
  }
}

export const STATE_WORD: Record<SubCardKind, string> = {
  finished: "finished", working: "working", asking: "asking you", queued: "queued",
  waiting: "waiting", paused: "paused", limited: "limited", stopped: "stopped",
};

/** The slice of the renderer the pass reads, so a test can hand it a plain object. */
export interface SubRowsRenderer {
  readonly messages: readonly RenderedMessage[];
  readonly messageEls: readonly HTMLElement[];
  readonly container: HTMLElement;
}

export interface SubRowsDeps {
  renderer: SubRowsRenderer;
  mainId: () => string | null;
  /** The sub's hover card lines (the Plan card's resolver). */
  hover: SubHoverResolver;
}

export class SubRows {
  private readonly rows = new Map<string, HTMLElement>();
  private selected: string | null = null;
  private disposed = false;

  private readonly onClick = (e: MouseEvent): void => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".submark");
    if (row && this.deps.renderer.container.contains(row)) this.open(row);
  };
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = (e.target as HTMLElement).closest<HTMLElement>(".submark");
    if (!row || !this.deps.renderer.container.contains(row)) return;
    // Space is not typed into the message box by the composer's stray-input relay.
    e.preventDefault();
    e.stopPropagation();
    this.open(row);
  };

  constructor(private readonly deps: SubRowsDeps) {
    const host = deps.renderer.container;
    host.addEventListener("click", this.onClick);
    host.addEventListener("keydown", this.onKey);
    attachSubHover(host, deps.hover, { selector: ".submark[data-chat-menu-id]", idOf: (el) => el.dataset.chatMenuId });
  }

  /** The row that follows the open sub (round 5 sets it; a click sets it too). */
  setSelected(subId: string | null): void {
    this.selected = subId;
    for (const row of this.rows.values()) this.paintSelected(row);
  }

  get count(): number {
    return this.rows.size;
  }

  private open(row: HTMLElement): void {
    const subId = row.dataset.sub;
    const mainId = this.deps.mainId();
    if (!subId || !mainId) return;
    this.setSelected(subId);
    row.dispatchEvent(new CustomEvent<SubRowOpenDetail>(SUB_ROW_OPEN, { bubbles: true, detail: { mainId, subId } }));
  }

  private paintSelected(row: HTMLElement): void {
    const on = row.dataset.sub === this.selected;
    row.classList.toggle("sel", on);
    row.setAttribute("aria-pressed", String(on));
  }

  /** Draws, patches and removes the rows from the current messages and sub states. Idempotent: a row
   *  whose sub is unchanged is not touched, one whose state changed is patched in place. */
  sync(subs: readonly SubCardItem[]): void {
    if (this.disposed) return;
    const { renderer } = this.deps;
    const want = deriveSubRows(renderer.messages, subs);
    const keep = new Set(want.map((w) => w.toolUseId));
    for (const [id, row] of this.rows) {
      if (keep.has(id)) continue;
      row.remove();
      this.rows.delete(id);
    }
    // A call's own element is folded into its turn's footer strip (tool-strip.ts), so the row goes
    // just before that footer, after the turn's last bubble. The renderer keeps the active footer
    // as the container's last child, so a row never sits after it. A call not folded into a footer
    // of this transcript yet draws nothing this pass.
    const byFooter = new Map<Element, HTMLElement[]>();
    for (const w of want) {
      const footer = renderer.messageEls[w.index]?.closest<HTMLElement>(".turn-footer");
      if (!footer || footer.parentElement !== renderer.container) {
        this.rows.get(w.toolUseId)?.remove();
        this.rows.delete(w.toolUseId);
        continue;
      }
      let row = this.rows.get(w.toolUseId);
      if (!row) {
        row = this.build(w);
        this.rows.set(w.toolUseId, row);
      } else {
        this.patch(row, w.sub);
      }
      const list = byFooter.get(footer) ?? [];
      list.push(row);
      byFooter.set(footer, list);
    }
    for (const [footer, list] of byFooter) {
      // Backwards, so each row's wanted next sibling is the row after it (the last one's is the footer).
      let next: Element = footer;
      for (let i = list.length - 1; i >= 0; i--) {
        const row = list[i]!;
        if (row.parentElement !== renderer.container || row.nextElementSibling !== next) renderer.container.insertBefore(row, next);
        next = row;
      }
    }
  }

  private build(w: DerivedSubRow): HTMLElement {
    const row = document.createElement("div");
    row.className = "submark";
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.dataset.sub = w.sub.id;
    markChatMenu(row, w.sub.id);
    row.innerHTML = `<i class="ph ph-git-branch" aria-hidden="true"></i>Started sub <b class="submark-name"></b><span class="submark-st"><i aria-hidden="true"></i></span><i class="ph ph-caret-right submark-caret" aria-hidden="true"></i>`;
    this.patch(row, w.sub, true);
    this.paintSelected(row);
    return row;
  }

  private patch(row: HTMLElement, sub: SubCardItem, force = false): void {
    const name = row.querySelector<HTMLElement>(".submark-name")!;
    if (force || name.textContent !== sub.name) name.textContent = sub.name;
    if (row.dataset.st !== sub.kind) {
      row.dataset.st = sub.kind;
      const glyph = row.querySelector<HTMLElement>(".submark-st > i")!;
      glyph.className = glyphFor(sub.kind);
    }
    const label = `Started sub ${sub.name}, ${STATE_WORD[sub.kind]}`;
    if (row.getAttribute("aria-label") !== label) row.setAttribute("aria-label", label);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const host = this.deps.renderer.container;
    host.removeEventListener("click", this.onClick);
    host.removeEventListener("keydown", this.onKey);
    for (const row of this.rows.values()) row.remove();
    this.rows.clear();
  }
}
