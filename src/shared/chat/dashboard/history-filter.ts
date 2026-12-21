// The History tab's filter (PLAN-topic-cards.md round 5b): which of the cleared lines to show. Pure, so a
// unit test reads the rule without a document. The choice lives in memory only (nothing to keep across a
// refresh), so this holds no storage.
//
// A filter is a set of option ids. The rule: the kind options are alternatives (any of the picked kinds),
// the writer options are alternatives too (the chat itself or one of its subs), and each status option
// (answered, pinned, muted) must hold. Groups combine with "and".

import type { FeedRow } from "./feed-model";
import { isAnswered } from "./history-lines";
import { TOPIC_KINDS, topicKindOf, type TopicKind } from "./topic-kind";

export type HistoryFilter = ReadonlySet<string>;

export const NO_FILTER: HistoryFilter = new Set();

export const KIND_PREFIX = "kind:";
export const WRITER_PREFIX = "writer:";
export const STATUS_IDS = ["answered", "pinned", "muted"] as const;
export const WRITER_IDS = ["writer:chat", "writer:sub"] as const;

export const kindOptionId = (k: TopicKind): string => `${KIND_PREFIX}${k}`;

/** Every drawn kind (topic-kind.ts `TOPIC_KINDS`), as option ids in the filter's order. */
export const KIND_OPTION_IDS: readonly string[] = TOPIC_KINDS.map(kindOptionId);

/** A new filter with `id` switched on or off. */
export function toggleOption(filter: HistoryFilter, id: string): HistoryFilter {
  const next = new Set(filter);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Whether a line passes. An empty filter passes everything. */
export function matchesFilter(row: FeedRow, filter: HistoryFilter): boolean {
  if (filter.size === 0) return true;
  const kinds = [...filter].filter((id) => id.startsWith(KIND_PREFIX));
  if (kinds.length > 0 && !kinds.includes(kindOptionId(row.topicKind ?? topicKindOf(row)))) return false;
  const writers = [...filter].filter((id) => id.startsWith(WRITER_PREFIX));
  if (writers.length > 0 && !writers.includes(row.writer.own ? "writer:chat" : "writer:sub")) return false;
  if (filter.has("answered") && !isAnswered(row)) return false;
  if (filter.has("pinned") && !row.pinned) return false;
  if (filter.has("muted") && !row.muted) return false;
  return true;
}

export function applyFilter(rows: readonly FeedRow[], filter: HistoryFilter): readonly FeedRow[] {
  return filter.size === 0 ? rows : rows.filter((r) => matchesFilter(r, filter));
}
