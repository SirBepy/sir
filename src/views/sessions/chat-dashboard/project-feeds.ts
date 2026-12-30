// What other projects' main chats said, for the Jarvis Feed: each listed project's main chat is replayed through an undrawn
// ChatRenderer (the way history-prefix-source.ts replays a transcript for the dashboard) and its own Feed rows are derived
// from it (dashboard-feed.ts `feedCandidates`), so a project's card on Jarvis is the card the project's own Feed holds. The
// rows a project's own Feed already dismissed stay out. Nothing is drawn here: jarvis-feed.ts puts the rows in the Feed with
// the project's face. Only a desktop window on this PC reads them (a project of another machine, and a phone window, get none).

import type { ChatEvent, MessageDraft } from "../../../types/ipc.generated";
import { invoke } from "../../../shared/ipc";
import { draftIdsOf } from "../../../shared/chat/dashboard/drafts-model";
import type { ChatRenderer } from "../../../shared/chat/chat-renderer";
import { handleChatEvent } from "../../../shared/chat/chat-event-handler";
import { sessionEvents } from "../../../shared/chat/event-store";
import { feedKindsOf, projectFeedKindsOf } from "../../../shared/chat/dashboard/feed-contract";
import { feedCandidates } from "../../../shared/chat/dashboard/dashboard-feed";
import { isJoeMessage, lastIndexWhere } from "../../../shared/chat/dashboard/dashboard-rows";
import { startOfDay } from "../../../shared/chat/dashboard/feed-release";
import { topicFeedState } from "../../../shared/chat/dashboard/topic-feed";
import { asksJoe, FEED_MAX_AGE_MS, type TopicMarks } from "../../../shared/chat/dashboard/topic-model";
import type { DashboardInput } from "../../../shared/chat/dashboard/dashboard-input";
import type { FeedCandidate } from "../../../shared/chat/dashboard/feed-model";
import type { ProjectFeed } from "../../../shared/chat/dashboard/jarvis-feed";
import type { JarvisProject } from "../../../shared/chat/dashboard/jarvis-model";
import { getSettings } from "../../../shared/state";
import { state } from "../state";
import { feedApi, type FeedMarkMaps } from "./feed-api";

/** Projects read at most (a read replays a page of transcript and keeps a live listener). */
export const PROJECTS_MAX = 12;
/** A project's own marks are read again after this long, so a card Joe dismissed in the project leaves the Jarvis Feed. */
export const MARKS_TTL_MS = 60_000;
const SILENT = { silent: true, skipScroll: true } as const;

/** The rows a project's own Feed had already put away (Joe dismissed them there, and did not restore them later). */
export function putAwayInProject(rows: readonly FeedCandidate[], marks: Pick<FeedMarkMaps, "dismissed" | "restored" | "gone"> | null): FeedCandidate[] {
  if (!marks) return [...rows];
  return rows.filter((c) => {
    const dismissed = marks.dismissed[c.key];
    if (dismissed !== undefined && dismissed > (marks.restored[c.key] ?? 0)) return false;
    const gone = marks.gone?.[c.key];
    return !(gone && gone.at > (marks.restored[c.key] ?? 0));
  });
}

/** The rows that stand in a project's own Feed: its candidates run through the same topic model that draws that Feed, with the
 *  project's own marks (a card Joe opened and that then aged out at the day change, a muted topic, a card he cleared and nothing
 *  later reopened) and the same day and age rules. Nothing older than the age line comes to Jarvis unless it still needs Joe: a
 *  project's unread answer never ages out of its own Feed, but a message from days ago is no news on Jarvis's. */
export function standingInProject(rows: readonly FeedCandidate[], marks: FeedMarkMaps, now: number): FeedCandidate[] {
  const topicMarks: TopicMarks = {
    dismissed: new Set(Object.keys(marks.dismissed)), restored: new Set(Object.keys(marks.restored)),
    seen: marks.seen, pinned: marks.pinned, muted: marks.muted, gone: marks.gone, ticked: marks.ticked,
    dayStart: startOfDay(now), oldBefore: now - FEED_MAX_AGE_MS,
  };
  const oldBefore = now - FEED_MAX_AGE_MS;
  return topicFeedState(putAwayInProject(rows, marks), topicMarks).live
    .flatMap((card) => card.members ?? [])
    .filter((c) => !(c.at > 0 && c.at < oldBefore) || asksJoe(c));
}

interface Shadow {
  ref: JarvisProject;
  renderer: ChatRenderer;
  stopLive: () => void;
  /** The derived rows, until a live event or the marks change. */
  rows: FeedCandidate[] | null;
  marks: FeedMarkMaps | null;
  /** The project's drafts store (null until read, or when the read failed: its notes then stay unjoined). */
  drafts: MessageDraft[] | null;
  marksAt: number;
  /** The first read of the project's marks failed: it stays unread (no rows) until a later window reads again, but is no longer awaited. */
  marksFailed: boolean;
}

export class ProjectFeeds {
  private shadows = new Map<string, Shadow>();
  private building = new Set<string>();
  private queue: JarvisProject[] = [];
  private pumping = false;
  private disposed = false;
  private wanted = new Set<string>();

  /** `Renderer`: the transcript renderer's own class, passed in because importing it here would pull the whole transcript
   *  into this module (history-prefix-source.ts does the same). */
  constructor(private readonly Renderer: new (el: HTMLElement) => ChatRenderer, private readonly onChange: () => void) {}

  /** Starts reading the projects not read yet, drops the ones no longer listed, and returns every read project's rows. */
  sync(projects: readonly JarvisProject[], jarvisId: string | null | undefined, now: number = Date.now()): ProjectFeed[] {
    const listed = projects.filter((p) => !p.machineId && p.openId && p.openId !== jarvisId && p.cwd).slice(0, PROJECTS_MAX);
    this.wanted = new Set(listed.map((p) => p.openId));
    for (const [id, s] of this.shadows) {
      if (!this.wanted.has(id)) {
        s.stopLive();
        this.shadows.delete(id);
      }
    }
    for (const p of listed) {
      if (!this.shadows.has(p.openId) && !this.building.has(p.openId) && !this.queue.some((q) => q.openId === p.openId)) this.queue.push(p);
    }
    void this.pump();
    const out: ProjectFeed[] = [];
    for (const p of listed) {
      const s = this.shadows.get(p.openId);
      if (!s) continue;
      if (now - s.marksAt > MARKS_TTL_MS) void this.readMarks(s);
      s.rows ??= this.derive(s, now);
      out.push({ chatId: p.openId, cwd: p.cwd, name: p.name, machineId: p.machineId, openId: p.openId, rows: s.rows });
    }
    return out;
  }

  /** Whether a listed project's first read is still going: the Feed is not known to be complete before then. */
  loading(): boolean {
    return this.queue.length > 0 || this.building.size > 0 || [...this.shadows.values()].some((s) => s.marks === null && !s.marksFailed);
  }

  dispose(): void {
    this.disposed = true;
    for (const s of this.shadows.values()) s.stopLive();
    this.shadows.clear();
    this.queue = [];
  }

  private derive(s: Shadow, now: number): FeedCandidate[] {
    // What stands in a project's Feed is told by its own marks: before they are read every old, already-seen message of the
    // chat would look new, so none is drawn until they are (the Jarvis Feed shows its skeleton meanwhile, `loading`).
    if (!s.marks) return [];
    const messages = s.renderer.messages;
    const settings = getSettings();
    const inst = state.sessions.find((x) => x.session_id === s.ref.openId);
    const input: DashboardInput = {
      messages, plans: [], sessionId: s.ref.openId, now,
      // A turn that is still going is not told from here: a report counts as sent, and it clears when the project writes on.
      busy: false,
      feedKinds: feedKindsOf(settings),
      projectFeedKinds: projectFeedKindsOf(settings, inst?.project_id),
      // A note a chat or its sub sent in the same turn as a draft folds into that draft's card (dashboard-feed.ts
      // `joinSameTurnNotes`); the join reads the project's store and the sub cards its own transcript holds.
      subCards: s.renderer.subCardPool,
      ...(s.drafts ? { draftStore: { drafts: s.drafts, ids: draftIdsOf(messages), sessionId: s.ref.openId } } : {}),
    };
    return standingInProject(feedCandidates({ input, lastJoe: lastIndexWhere(messages, isJoeMessage) }), s.marks, now);
  }

  /** Reads every listed project's drafts store again (a draft was copied, edited or written), so a joined note follows its draft. */
  refreshDrafts(): void {
    for (const s of this.shadows.values()) void this.readDrafts(s).then((changed) => { if (changed) this.onChange(); });
  }

  /** The store is read with the marks, never apart: a project's first derive needs both, or its notes would show alone and then join. */
  private async readDrafts(s: Shadow): Promise<boolean> {
    const read = await invoke<{ drafts: MessageDraft[] }>("list_message_drafts", { sessionId: s.ref.openId }, { background: true }).then((v) => (Array.isArray(v?.drafts) ? v.drafts : []), () => null);
    if (this.disposed || this.shadows.get(s.ref.openId) !== s) return false;
    // A failed read keeps the earlier store: the next window reads again.
    if (read === null || JSON.stringify(read) === JSON.stringify(s.drafts)) return false;
    s.drafts = read;
    s.rows = null;
    return true;
  }

  private async readMarks(s: Shadow): Promise<void> {
    // Stamped before the await: one read per window, whether it lands or fails.
    s.marksAt = Date.now();
    try {
      const [marks] = await Promise.all([feedApi().load(s.ref.openId, { background: true }), this.readDrafts(s)]);
      if (this.disposed || this.shadows.get(s.ref.openId) !== s) return;
      s.marks = marks;
      s.marksFailed = false;
      s.rows = null;
      this.onChange();
    } catch {
      // The rows stay as they were (none, when the marks were never read); the next window reads again.
      s.marksFailed = true;
      this.onChange();
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.disposed && this.queue.length > 0) {
        const p = this.queue.shift()!;
        if (!this.wanted.has(p.openId) || this.shadows.has(p.openId)) continue;
        this.building.add(p.openId);
        try {
          await this.build(p);
        } catch {
          // A transcript that cannot be read draws no rows; a later sync tries it again.
        } finally {
          this.building.delete(p.openId);
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async build(p: JarvisProject): Promise<void> {
    await sessionEvents.loadInitial(p.openId, p.cwd);
    if (this.disposed || !this.wanted.has(p.openId)) return;
    const renderer = new this.Renderer(document.createElement("div"));
    // Never drawn: the flag keeps the replay from painting what nobody sees.
    renderer.hydrating = true;
    for (const ev of sessionEvents.events(p.openId)) handleChatEvent(renderer, ev, SILENT);
    const shadow: Shadow = { ref: p, renderer, stopLive: () => {}, rows: null, marks: null, drafts: null, marksAt: 0, marksFailed: false };
    shadow.stopLive = sessionEvents.subscribe(p.openId, (ev: ChatEvent) => {
      handleChatEvent(renderer, ev, SILENT);
      shadow.rows = null;
      this.onChange();
    });
    this.shadows.set(p.openId, shadow);
    this.onChange();
    void this.readMarks(shadow);
  }
}
