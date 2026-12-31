// The Jarvis screen's Projects card as a pure derive (docs/design/jarvis-projects-card/README.md, round 8): per
// project its running, queued and recently done chats, its git state and its open todos; the phone keeps the P1 slot rows.
// The asks themselves are Feed cards (jarvis-feed.ts). Every figure comes from the daemon (the attention queue, the
// instance list, each project's dashboard snapshot), read by the view's source (jarvis-source.ts); this file only
// shapes them, so no card regroups anything on the client.

import { groupFactsOf, type JarvisGroup } from "./jarvis-group";

/** What a queue item asks of Joe (the daemon's `AttentionKind`, snake_case on the wire). */
export type JarvisAskKind = "question" | "yes_no" | "permission" | "secret" | "stuck" | "only_you" | "draft" | "reminder";

export interface JarvisAsk {
  /** The queue item's stable id, `<chat id>/<topic>`. */
  id: string;
  /** The chat whose window shows the card: a click opens it. */
  chatId: string;
  projectId: string;
  kind: JarvisAskKind;
  title: string;
  text: string;
  ageMs: number;
  /** 1-based place in the daemon's queue. */
  rank: number;
  /** When the ask was raised (ms): its Feed card's time. */
  at: number;
  /** The id of what the item stands for (`SourceRef.id`): a tiny yes/no's prompt id, which the Feed's own tiny card carries too. */
  sourceId: string;
  /** The project's own folder and name, for its icon. */
  cwd: string;
  projectName: string;
  machineId: string | null;
  /** The project's main chat (the chat itself when it belongs to none): what the card's face opens. */
  openId: string;
  /** A draft item whose chat is in another project than the draft (a Jarvis sub wrote it where it ran): a chat of the project whose
   *  drafts store holds it. Absent when `chatId`'s own store holds the draft. */
  storeChat?: string;
}

/** A chat's project as a Feed card's face draws it (R5b): its folder, name, machine and the chat its face opens. */
export interface JarvisFace {
  cwd: string;
  name: string;
  machineId: string | null;
  openId: string;
}

/** Red asks, yellow runs, grey waits its turn, green finished and not yet seen. */
export type JarvisSlot = "asking" | "working" | "queued" | "finished";

export const SLOT_ORDER: readonly JarvisSlot[] = ["asking", "working", "queued", "finished"];

export interface JarvisChat {
  id: string;
  name: string;
  /** A sub's type icon is read off its brief, any other chat's off its name. */
  isSub: boolean;
  state: JarvisSlot;
  /** The state in words, for the tooltip. */
  note: string;
}

export interface JarvisProject {
  /** The project's main chat id (or a plain project's key): what a click on it opens and what stays open. */
  key: string;
  projectId: string;
  name: string;
  cwd: string;
  machineId: string | null;
  /** The chat a click on the project's line opens. */
  openId: string;
  /** Open chats first (asking, working, queued), then the finished ones Joe has not seen. */
  chats: JarvisChat[];
  /** Its chats that finished within DONE_WINDOW_MS, seen or not: the desktop row's done count. */
  doneRecent?: number;
  /** Set on the row of a project group's home repo: the row then stands for the whole group (jarvis-group.ts). */
  group?: JarvisGroup;
}

/** A project's branch as the daemon's dashboard snapshot reads it (`RepoShip`). */
export interface JarvisGit {
  branch: string;
  ahead: number;
  behind: number;
  upstream: boolean;
}

/** What the desktop row reads per project beyond the chat list: its git state and its open todos. */
export interface JarvisFacts {
  /** Null when the folder is no git repo (or the snapshot listed no branch for it). */
  git: JarvisGit | null;
  todos: { open: number; claimed: number };
}

export interface JarvisSide {
  /** The queue's items in its own order; null when no queue was read (a caller with no source). */
  asks: readonly JarvisAsk[] | null;
  /** The queue has not answered its first read yet, so no asks is not known to mean nothing needs Joe. */
  loading?: boolean;
  /** Every project with something open or finished-unseen, in the order the source gave. */
  projects: readonly JarvisProject[];
  /** Every chat's project face, by chat id: a tiny yes/no from another project's chat names the project it came from. */
  faces?: Readonly<Record<string, JarvisFace>>;
  /** The phone keeps the P1 rows (seven chat slots); the desktop draws the round 8 rows. */
  phone?: boolean;
  /** Each project's facts by its `cwd` once read: a missing key has not landed yet (its chips shimmer), null failed. */
  facts?: Readonly<Record<string, JarvisFacts | null>>;
  /** This window's unsent new-chat drafts that a later new chat put aside (state.parkedDrafts): each is a Feed card that
   *  reopens it, and its x deletes it (Joe, 2026-12-27: the chat heads that held them are gone). */
  parked?: readonly JarvisParkedDraft[];
}

/** One put-aside new-chat draft as its Jarvis Feed card knows it. */
export interface JarvisParkedDraft {
  /** The draft's placeholder id (`pending-...`): its composer text is stored under it. */
  id: string;
  projectName: string;
  /** The words typed so far, as stored. */
  text: string;
  /** When it was put aside (ms), 0 for one put aside by an older build. */
  at: number;
}

/** One chat slot row has seven places; more than seven chats show six and a "+N". */
export const SLOTS = 7;
/** A finished chat Joe never opened leaves the card after a day. */
export const FINISHED_KEEP_MS = 24 * 60 * 60 * 1000;
/** How far back the Projects card counts a chat as done: a rolling two days, so the evening still shows the morning's
 *  and yesterday's jobs (Joe, 2026-12-31: "done things from the past 48 hours, not from the past day"). */
export const DONE_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Past this many projects the desktop list scrolls inside the card. */
export const LIST_CAP = 8;
/** Todo lines the todos panel lists before "All N todos". */
export const TODO_LINES = 5;

// ---- Projects card -------------------------------------------------------------------------------------

/** The "+N" chip of a P1 row: yellow when any hidden chat works, red when any asks, else grey when any waits, else green. */
export interface MoreChip {
  n: number;
  state: JarvisSlot;
  hidden: JarvisChat[];
}

/** The desktop row's one segmented chip: running (asking chats included), queued, done in the past 48 hours. */
export interface SegCounts {
  run: number;
  queue: number;
  done: number;
  /** Running chats that ask Joe: the running segment turns red. */
  asks: number;
}

/** The git chip: commits to push and pull, or a struck cloud for a branch with no upstream. */
export type GitChip =
  | { kind: "diff"; branch: string; ahead: number; behind: number; title: string }
  | { kind: "none"; branch: string; title: string };

/** The todos chip, shown on hover: the open count, and how many a chat works on. */
export interface TodoChip {
  open: number;
  claimed: number;
  title: string;
}

export interface ProjectRow {
  project: JarvisProject;
  /** P1: up to seven chat icons, six when a "+N" follows. */
  shown: JarvisChat[];
  more: MoreChip | null;
  seg: SegCounts;
  /** "loading" until the project's facts land; null draws no chip (level with upstream, or no repo). */
  git: GitChip | "loading" | null;
  todos: TodoChip | "loading" | null;
}

export interface ProjectsState {
  phone: boolean;
  /** Empty: the card says that no project has a chat open. */
  rows: ProjectRow[];
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function segOf(project: Pick<JarvisProject, "chats" | "doneRecent">): SegCounts {
  const n = (s: JarvisSlot): number => project.chats.filter((c) => c.state === s).length;
  return { run: n("asking") + n("working"), queue: n("queued"), done: project.doneRecent ?? 0, asks: n("asking") };
}

/** The counts chip in words, its tooltip and the row's accessible description. */
export function segWords(s: SegCounts): string {
  const parts = [plural(s.run, "chat running", "chats running"), plural(s.queue, "chat queued", "chats queued"), plural(s.done, "chat done in 48h", "chats done in 48h")];
  return parts.join(", ") + (s.asks ? `, ${s.asks} asking you` : "");
}

/** One count cell in words, its own tooltip (the card has no column icons, so the cell says what it counts): the
 *  running cell counts asking chats too and names how many of them ask Joe; the done cell counts the past 48 hours. */
export function segCellWords(s: SegCounts, kind: "run" | "queue" | "done"): string {
  if (kind === "queue") return `${s.queue} queued`;
  if (kind === "done") return `${s.done} done in the past 48 hours`;
  return `${s.run} running` + (s.asks ? `, ${s.asks} ${s.asks === 1 ? "has a question" : "have a question"}` : "");
}

/** Level with its upstream draws no chip; no upstream a quiet struck cloud; else the commits to push and pull. */
export function gitChipOf(git: JarvisGit | null): GitChip | null {
  if (!git) return null;
  if (!git.upstream) return { kind: "none", branch: git.branch, title: `${git.branch} has no upstream branch` };
  if (git.ahead === 0 && git.behind === 0) return null;
  const said = [git.ahead ? `${plural(git.ahead, "commit", "commits")} to push` : "", git.behind ? `${git.behind} to pull` : ""].filter(Boolean).join(", ");
  return { kind: "diff", branch: git.branch, ahead: git.ahead, behind: git.behind, title: `${git.branch}: ${said}` };
}

export function todoChipOf(todos: JarvisFacts["todos"]): TodoChip | null {
  if (todos.open <= 0) return null;
  return { open: todos.open, claimed: todos.claimed, title: plural(todos.open, "open todo", "open todos") };
}

/** The parts of the daemon's dashboard snapshot (`DashboardSnapshot`) a row reads. */
export interface FactsWire {
  ship?: readonly { cwd: string; branch: string; ahead: number; behind: number; has_upstream: boolean }[] | null;
  todo_stats?: { open_now?: number; claimed_now?: number } | null;
}

const samePath = (a: string, b: string): boolean => {
  const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
};

/** A project's facts from its snapshot: the branch of its own folder (a group lists several), else the only one. */
export function factsOf(snap: FactsWire, cwd: string): JarvisFacts {
  const ship = snap.ship ?? [];
  const repo = ship.find((r) => samePath(r.cwd, cwd)) ?? (ship.length === 1 ? ship[0] : undefined);
  return {
    git: repo ? { branch: repo.branch, ahead: repo.ahead, behind: repo.behind, upstream: repo.has_upstream } : null,
    todos: { open: snap.todo_stats?.open_now ?? 0, claimed: snap.todo_stats?.claimed_now ?? 0 },
  };
}

/** The todos panel's lines: the ones a chat works on first, then the newest open ones, newest first in each. */
export function todoLines<T extends { claimed: boolean; mtime_ms: number }>(todos: readonly T[], max: number = TODO_LINES): T[] {
  const newest = (a: T, b: T): number => b.mtime_ms - a.mtime_ms;
  return [...todos.filter((t) => t.claimed).sort(newest), ...todos.filter((t) => !t.claimed).sort(newest)].slice(0, max);
}

const stateRank = (s: JarvisSlot): number => SLOT_ORDER.indexOf(s);

/** The chat list a card shows: asking, working, queued, then the finished ones Joe has not seen. */
export function sortedChats(chats: readonly JarvisChat[]): JarvisChat[] {
  return chats.map((c, i) => ({ c, i })).sort((a, b) => stateRank(a.c.state) - stateRank(b.c.state) || a.i - b.i).map((x) => x.c);
}

export function moreChipOf(chats: readonly JarvisChat[]): MoreChip | null {
  if (chats.length <= SLOTS) return null;
  const hidden = chats.slice(SLOTS - 1);
  // Plan.md section 9: yellow if any hidden chat works, else grey if any waits, else green. A hidden ask (only past
  // six asking chats) outranks them, since Joe reads red as "this needs me".
  const state = SLOT_ORDER.find((s) => hidden.some((c) => c.state === s))!;
  return { n: hidden.length, state, hidden };
}

function rowOf(project: JarvisProject, facts: JarvisSide["facts"]): ProjectRow {
  const chats = sortedChats(project.chats);
  const more = moreChipOf(chats);
  // Facts are keyed by path, and another machine's project can share a path with one of this PC's folders.
  // A group's home row sums the todos of every member repo.
  const f = project.machineId ? null : project.group ? groupFactsOf(project.group, facts) : facts?.[project.cwd];
  return {
    project: { ...project, chats },
    shown: more ? chats.slice(0, SLOTS - 1) : chats,
    more,
    seg: segOf(project),
    git: f === undefined ? "loading" : f === null ? null : gitChipOf(f.git),
    todos: f === undefined ? "loading" : f === null ? null : todoChipOf(f.todos),
  };
}

/** The Projects card, drawn on the Jarvis chat only. No project with a chat is an empty card that says so, never no card. */
export function deriveJarvisProjects(side: JarvisSide | undefined): ProjectsState | null {
  if (!side) return null;
  const rows = side.projects.filter((p) => p.chats.length > 0).map((p) => rowOf(p, side.facts));
  return { phone: side.phone === true, rows };
}

/** Whether two reads of the queue show the same asks. The daemon recomputes each item's age at read time, so the
 *  age is left out: comparing it would redraw the screen on every read. */
export function sameQueue(a: readonly { age_ms?: number }[] | null, b: readonly { age_ms?: number }[] | null): boolean {
  if (a === null || b === null) return a === b;
  const key = (items: readonly { age_ms?: number }[]): string => JSON.stringify(items.map(({ age_ms: _age, ...rest }) => rest));
  return key(a) === key(b);
}

/** "2m", "1h", "3d": the age on an ask's hover. */
export function ageWord(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}
