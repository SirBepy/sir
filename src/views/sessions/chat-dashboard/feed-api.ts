// The Feed's calls to the daemon (daemon/methods/answers.rs: `answers_state` for the marks,
// `feed_mark`, `feed_context`). Swappable so the unit tests and the view harness can drive the card without a daemon.

import { invoke } from "../../../shared/ipc";
import type { FeedKind, FeedLegacyCard, FeedSource, FeedTone } from "../../../shared/chat/dashboard/feed-model";
import type { CallOptions } from "../../../shared/transport";

/** One message of the Context fold (ask/answer_state.rs FeedMessage). */
export interface FeedContextMessage {
  role: string;
  text: string;
  at_ms: number;
  /** The first message of a sub's transcript: its brief. */
  brief: boolean;
}

export interface FeedContextData {
  started_by: FeedContextMessage | null;
  earlier: FeedContextMessage[];
  has_more: boolean;
}

/** One topic that left the Feed, as the daemon stores it (ask/answer_marks.rs `GoneMark`). */
export interface FeedGone {
  reason: string;
  at: number;
  batch: string | null;
}

/** What Joe dismissed or restored, as the daemon holds it per chat. */
export interface FeedMarkMaps {
  dismissed: Record<string, number>;
  restored: Record<string, number>;
  /** Topic key to when Joe last opened or tapped the card (ms): what fades it (feed-seen.ts). */
  seen?: Record<string, number>;
  /** Topic key to when Joe pinned it (ms): the card sits on top. */
  pinned?: Record<string, number>;
  /** Topic key to when Joe muted it (ms): its news stays out of the Feed, a question or a blocker still comes. */
  muted?: Record<string, number>;
  /** Topic key to why and when it left the Feed (a Clear all carries its undo batch). */
  gone?: Record<string, FeedGone>;
  /** Checklist step key to when Joe ticked it (ms). */
  ticked?: Record<string, number>;
  /** LEGACY, read-only: the cards the removed recap stored under the daemon's `recaps` mark. Old chats still hold them; they draw as
   *  cards and History lines (feed-model.ts `legacyRow`), and nothing writes one. */
  recaps?: FeedLegacyCard[];
}

export interface FeedApi {
  load(sessionId: string, opts?: CallOptions): Promise<FeedMarkMaps>;
  mark(sessionId: string, keys: string[], state: "dismissed" | "restored" | "seen" | "pinned" | "unpinned" | "muted" | "unmuted" | "ticked" | "unticked"): Promise<FeedMarkMaps>;
  /** The topics leave the Feed for a reason of Joe's own (his answer, the thing an opener opened, the last tick); an undo lifts it with `unclear`. */
  gone(sessionId: string, keys: string[], reason: "answered" | "opened" | "ticked" | "dismissed"): Promise<FeedMarkMaps>;
  /** Clear all: the topics leave the Feed as one undo batch (`feed_mark` `gone`, reason `cleared_all`). */
  clear(sessionId: string, keys: string[], batch: string): Promise<FeedMarkMaps>;
  /** Brings topics back: by key (a Restore from History) and/or every topic of an undo batch. */
  unclear(sessionId: string, keys: string[], batch: string | null): Promise<FeedMarkMaps>;
  context(sessionId: string, key: string, before: number, limit: number): Promise<FeedContextData>;
}

const KINDS: readonly FeedKind[] = ["answer", "blocker", "do_this", "draft", "preview", "report", "other"];
const TONES: readonly FeedTone[] = ["primary", "danger", "border", "warning", "success"];

/** A stored message. The daemon keeps it unread, and a phone or a paired machine can write one, so
 *  nothing reaches the markup unchecked: `kind` and `tone` go into attributes. */
function source(x: Partial<FeedSource> | null): FeedSource[] {
  if (!x || typeof x.key !== "string" || !x.writer) return [];
  const strings = (["draftId", "draftRecipient", "draftBody", "previewSlug"] as const)
    .flatMap((k) => (typeof x[k] === "string" ? [[k, x[k]]] : []));
  return [{
    ...(Object.fromEntries(strings) as Partial<FeedSource>),
    key: x.key,
    kind: KINDS.includes(x.kind as FeedKind) ? (x.kind as FeedKind) : "other",
    tone: TONES.includes(x.tone as FeedTone) ? (x.tone as FeedTone) : "primary",
    verdict: String(x.verdict ?? ""),
    text: String(x.text ?? ""),
    at: Number(x.at ?? 0),
    writer: { id: typeof x.writer.id === "string" ? x.writer.id : null, name: String(x.writer.name ?? ""), own: x.writer.own === true },
    details: Array.isArray(x.details) ? x.details.filter((d) => !!d && [d.id, d.label, d.body_md].every((v) => typeof v === "string")) : [],
  }];
}

/** The daemon answers with serde's shape; anything missing reads as empty. */
export function normaliseMarks(raw: unknown): FeedMarkMaps {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<FeedMarkMaps>;
  const map = (v: unknown): Record<string, number> => (v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, number>) } : {});
  const recaps = (Array.isArray(s.recaps) ? s.recaps : []).flatMap((c: Partial<FeedLegacyCard> | null) =>
    c && typeof c.key === "string"
      ? [{
          key: c.key, at: Number(c.at ?? 0), title: String(c.title ?? ""), line: String(c.line ?? ""), urgent: c.urgent === true, settled: c.settled === true,
          covers: Array.isArray(c.covers) ? c.covers.map(String) : [],
          sources: Array.isArray(c.sources) ? c.sources.flatMap(source) : [],
        }]
      : [],
  );
  const gone: Record<string, FeedGone> = {};
  const rawGone = s.gone && typeof s.gone === "object" && !Array.isArray(s.gone) ? (s.gone as Record<string, Partial<FeedGone> | null>) : {};
  for (const [k, g] of Object.entries(rawGone)) {
    if (g && typeof g === "object") gone[k] = { reason: String(g.reason ?? "dismissed"), at: Number(g.at ?? 0), batch: typeof g.batch === "string" ? g.batch : null };
  }
  return { dismissed: map(s.dismissed), restored: map(s.restored), seen: map(s.seen), pinned: map(s.pinned), muted: map(s.muted), ticked: map(s.ticked), gone, recaps };
}

export function normaliseContext(raw: unknown): FeedContextData {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<FeedContextData>;
  const msg = (m: unknown): FeedContextMessage | null => {
    const x = m as Partial<FeedContextMessage> | null;
    return x && typeof x.text === "string" ? { role: String(x.role ?? "claude"), text: x.text, at_ms: Number(x.at_ms ?? 0), brief: x.brief === true } : null;
  };
  return {
    started_by: msg(c.started_by),
    earlier: Array.isArray(c.earlier) ? c.earlier.flatMap((m) => msg(m) ?? []) : [],
    has_more: c.has_more === true,
  };
}

const daemonApi: FeedApi = {
  async load(sessionId, opts) {
    return normaliseMarks(await invoke<unknown>("answers_state", { sessionId }, opts));
  },
  async mark(sessionId, keys, state) {
    return normaliseMarks(await invoke<unknown>("feed_mark", { sessionId, keys, state }));
  },
  async gone(sessionId, keys, reason) {
    return normaliseMarks(await invoke<unknown>("feed_mark", { sessionId, keys, state: "gone", reason }));
  },
  async clear(sessionId, keys, batch) {
    return normaliseMarks(await invoke<unknown>("feed_mark", { sessionId, keys, state: "gone", reason: "cleared_all", batch }));
  },
  async unclear(sessionId, keys, batch) {
    return normaliseMarks(await invoke<unknown>("feed_mark", { sessionId, keys, state: "ungone", batch }));
  },
  async context(sessionId, key, before, limit) {
    return normaliseContext(await invoke<unknown>("feed_context", { sessionId, key, before, limit }));
  },
};

let active: FeedApi = daemonApi;

export function feedApi(): FeedApi {
  return active;
}

/** Test seam: null puts the daemon calls back. */
export function setFeedApi(api: FeedApi | null): void {
  active = api ?? daemonApi;
  known.clear();
}

/** The last marks the daemon answered per chat, in memory only: a chat Joe comes back to draws its Feed from what it
 *  last knew at once, instead of holding the first paint for a round trip. The daemon stays the truth (the card
 *  reads again right after) and a write's reply replaces the copy. A chat never read in this window has none, and
 *  its Feed waits for the read. */
const known = new Map<string, FeedMarkMaps>();
/** Chats kept: a visit costs its marks (cleared cards carry their text), so the oldest visit goes first. */
const KNOWN_MAX = 24;

export function knownMarks(sessionId: string): FeedMarkMaps | undefined {
  return known.get(sessionId);
}

export function rememberMarks(sessionId: string, maps: FeedMarkMaps): void {
  known.delete(sessionId);
  known.set(sessionId, maps);
  if (known.size > KNOWN_MAX) known.delete(known.keys().next().value as string);
}
