// The opened card of one of rodge's drafts (PLAN-topic-cards.md round 10): the Drafts panel's rodge editor, mounted in
// the Feed card where the panel's list row used to be. feed-draft-html.ts draws an empty `.fd-dr-rodge` node for an
// opened rodge card and feed-card.ts leaves it standing across a patch, like `.fd-dr-ed`, so the text being typed and a
// Send in its hold are never rebuilt. The text is fetched live from Gmail when the card opens and held only in this node.

import type { RodgeDraftPointer } from "../../../types/ipc.generated";
import { RodgeDraftEditor } from "../drafts-rodge-editor";
import "./feed-rodge-draft.css";

/** What the editors need of the Feed that owns them. */
export interface RodgeHost {
  /** The pointer rows as last read from rodge. */
  pointers(): readonly RodgeDraftPointer[];
  /** A save or a send changed what rodge holds: read the list again. */
  changed(): void;
  /** Back, or a sent mail: the card closes. */
  close(itemKey: string): void;
}

export class FeedRodge {
  private readonly editors = new Map<HTMLElement, { editor: RodgeDraftEditor; id: string }>();

  constructor(private readonly host: RodgeHost) {}

  /** After a draw, an open or a close: mounts an editor in each `.fd-dr-rodge` that has none and lets go of the ones whose node left. */
  sync(list: HTMLElement | null): void {
    for (const [el, have] of this.editors) {
      if (!el.isConnected || !list?.contains(el)) {
        // Typed words are written before the editor goes: a card that closed or a chat that changed must not eat them.
        void have.editor.save();
        have.editor.destroy();
        this.editors.delete(el);
      }
    }
    for (const el of Array.from(list?.querySelectorAll<HTMLElement>(".fd-dr-rodge") ?? [])) {
      if (this.editors.has(el)) continue;
      const id = el.dataset.rodgeId ?? "";
      const pointer = this.host.pointers().find((p) => p.id === id);
      if (!pointer) continue;
      const key = el.closest<HTMLElement>(".fd-item")?.dataset.fdItem ?? "";
      this.editors.set(el, {
        id,
        editor: new RodgeDraftEditor(el, pointer, { onBack: () => this.host.close(key), onChanged: () => this.host.changed() }),
      });
    }
  }

  /** Words typed in the card with this key that rodge does not hold yet: closing it would lose them. */
  dirty(itemKey: string): boolean {
    for (const [el, have] of this.editors) {
      if (el.closest<HTMLElement>(".fd-item")?.dataset.fdItem === itemKey && have.editor.isDirty()) return true;
    }
    return false;
  }

  dispose(): void {
    this.sync(null);
  }
}
