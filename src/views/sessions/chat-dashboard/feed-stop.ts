// The card menu's "Stop showing cards like this" (docs/design/feed-kind-icons/decisions.md): sends the kind of the card Joe
// right-clicked to History, for every project or for the card's own project only, with an Undo and a pointer to Settings > Feed.
// The rule is stored (feed-kind-write.ts), so it holds after a restart.

import { showToast } from "../../../shared/toast";
import { getSettings } from "../../../shared/state";
import {
  LOCKED, choicesOf, classify, feedKindsOf, placement, projectFeedKindsOf, type FeedClassSource, type FeedKind, type FeedPlacement,
} from "../../../shared/chat/dashboard/feed-contract";
import { STOP_COPY } from "../../../shared/chat/dashboard/feed-kind-marks";
import type { StopKind } from "./feed-menu";
import { INHERIT, storedFor, writeFeedKind } from "./feed-kind-write";

/** The contract kind a card can be stopped by, or null when it cannot: a kind that needs Joe is locked to the Feed, a stored
 *  legacy card (it has `sources`) stands for several messages and has no kind of its own. */
export function stoppableKind(row: FeedClassSource & { sources?: unknown }): FeedKind | null {
  if (row.sources) return null;
  const kind = classify(row);
  if (LOCKED.has(kind) || !STOP_COPY[kind] || !choicesOf(kind).includes("history")) return null;
  return kind;
}

/** What the menu needs to draw the two items for this card. */
export function stopKindFor(row: FeedClassSource & { sources?: unknown }, projectId: string | null): StopKind | null {
  const kind = stoppableKind(row);
  return kind ? { noun: STOP_COPY[kind]!.noun, here: projectId !== null } : null;
}

/** Stops the card's kind: History for every project (`scope` "all") or for `projectId` only ("here"). Undo puts back what was
 *  stored before (a project's own entry is cleared, an all-projects one gets the place the kind sat in a moment ago). */
export async function stopShowing(row: FeedClassSource & { sources?: unknown }, scope: "all" | "here", projectId: string | null): Promise<void> {
  const kind = stoppableKind(row);
  const target = scope === "here" ? projectId : null;
  if (!kind || (scope === "here" && !target)) return;
  const settings = getSettings();
  const wasStored = storedFor(kind, target);
  // An all-projects Undo restores the all-projects place, so this project's own entry must not leak into it.
  const wasPlaced: FeedPlacement = placement(kind, feedKindsOf(settings), scope === "here" ? projectFeedKindsOf(settings, projectId) : null);
  await writeFeedKind(kind, "history", target);
  const where = scope === "here" ? "in this project" : "in every project";
  showToast(`${STOP_COPY[kind]!.lead} now go to History, ${where}. Change it in Settings > Feed.`, {
    ttlMs: 8000,
    action: {
      label: "Undo",
      onClick: () => {
        // An all-projects map has no way to drop one entry, so with nothing stored before, the place it sat in is written.
        const back = target ? (wasStored ?? INHERIT) : (wasStored ?? wasPlaced);
        void writeFeedKind(kind, back, target).catch((err) => console.error("[feed] undoing a stop failed", err));
      },
    },
  });
}
