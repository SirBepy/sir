// The Jarvis screen's three cards as pure derives (docs/design/jarvis-dashboard/plan.md, slice S4): Needs you
// (view A, one line per ask with its project's big icon leading), the Projects card (what each project has
// queued, running and asking, in the look Joe picked) and the project tiles (view B). Every figure comes
// from the daemon's attention queue (asks) and the instance list (chats), read by the view's source
// (jarvis-source.ts); this file only shapes them, so no card regroups anything on the client.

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
  /** The project's own folder and name, for its icon. */
  cwd: string;
  projectName: string;
  machineId: string | null;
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
}

export type JarvisView = "a" | "b";
export type JarvisLook = "p1" | "p2" | "p3";

export interface JarvisSide {
  /** The queue's items in its own order; null when this window cannot read it (the phone: the queue is a desktop-pipe read). */
  asks: readonly JarvisAsk[] | null;
  /** The queue has not answered its first read yet, so no asks is not known to mean nothing needs Joe. */
  loading?: boolean;
  /** Every project with something open or finished-unseen, in the order the source gave. */
  projects: readonly JarvisProject[];
  view: JarvisView;
  look: JarvisLook;
}

/** One chat slot row has seven places; more than seven chats show six and a "+N". */
export const SLOTS = 7;
/** A finished chat Joe never opened leaves the card after a day. */
export const FINISHED_KEEP_MS = 24 * 60 * 60 * 1000;

// ---- Needs you (view A, N1) --------------------------------------------------------------------------

export interface NeedsState {
  asks: JarvisAsk[];
  /** This window cannot read the queue, so an empty card is not "nothing needs you". */
  unavailable: boolean;
  /** The queue's first read is still out: the card draws its shimmer rows, and leaves only if the read finds nothing. */
  loading?: boolean;
}

export function deriveJarvisNeeds(side: JarvisSide | undefined): NeedsState | null {
  if (!side || side.view !== "a") return null;
  if (side.asks === null) return { asks: [], unavailable: true };
  if (side.asks.length > 0) return { asks: [...side.asks], unavailable: false };
  return side.loading ? { asks: [], unavailable: false, loading: true } : null;
}

// ---- Projects card (P1, P2, P3) -----------------------------------------------------------------------

export interface Slot {
  chat: JarvisChat;
}

/** The "+N" chip of a P1 row: yellow when any hidden chat works, red when any asks, else grey when any waits, else green. */
export interface MoreChip {
  n: number;
  state: JarvisSlot;
  hidden: JarvisChat[];
}

export interface Counts {
  asking: number;
  working: number;
  queued: number;
  finished: number;
}

export interface ProjectRow {
  project: JarvisProject;
  counts: Counts;
  /** The colour a P2 circle takes: the worst state the project holds, or null for a project with nothing. */
  worst: JarvisSlot | null;
  /** P1: up to seven chat icons, six when a "+N" follows. */
  shown: JarvisChat[];
  more: MoreChip | null;
  /** P3: the work bar's two shares, 0 to 1 of the project's own running plus queued. */
  bar: { working: number; queued: number };
}

export interface ProjectsState {
  look: JarvisLook;
  rows: ProjectRow[];
  /** Totals across every project, for the P2 and P3 line at rest. */
  totals: Counts;
}

export function countsOf(chats: readonly JarvisChat[]): Counts {
  const c: Counts = { asking: 0, working: 0, queued: 0, finished: 0 };
  for (const ch of chats) c[ch.state] += 1;
  return c;
}

export function worstOf(c: Counts): JarvisSlot | null {
  return SLOT_ORDER.find((s) => c[s] > 0) ?? null;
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

function rowOf(project: JarvisProject): ProjectRow {
  const chats = sortedChats(project.chats);
  const counts = countsOf(chats);
  const more = moreChipOf(chats);
  const work = counts.working + counts.queued;
  return {
    project: { ...project, chats },
    counts,
    worst: worstOf(counts),
    shown: more ? chats.slice(0, SLOTS - 1) : chats,
    more,
    bar: work > 0 ? { working: counts.working / work, queued: counts.queued / work } : { working: 0, queued: 0 },
  };
}

export function deriveJarvisProjects(side: JarvisSide | undefined): ProjectsState | null {
  if (!side || side.view !== "a") return null;
  const rows = side.projects.filter((p) => p.chats.length > 0).map(rowOf);
  if (rows.length === 0) return null;
  const totals = countsOf(rows.flatMap((r) => r.project.chats));
  return { look: side.look, rows, totals };
}

// ---- Project tiles (view B) --------------------------------------------------------------------------

export interface Tile {
  project: JarvisProject;
  asks: JarvisAsk[];
  counts: Counts;
  /** The icons of the chats that run, in their own state colour. */
  running: JarvisChat[];
}

export interface TilesState {
  tiles: Tile[];
  unavailable: boolean;
}

export function deriveJarvisTiles(side: JarvisSide | undefined): TilesState | null {
  if (!side || side.view !== "b") return null;
  const asks = side.asks ?? [];
  const byProject = new Map<string, JarvisAsk[]>();
  for (const a of asks) byProject.set(a.projectId, [...(byProject.get(a.projectId) ?? []), a]);
  const tiles: Tile[] = [];
  const seen = new Set<string>();
  for (const p of side.projects) {
    // The first project of a project id takes its asks; a second one with the same id (or none: "") must not repeat them.
    const mine = byProject.get(p.projectId) ?? [];
    byProject.delete(p.projectId);
    seen.add(p.projectId);
    const chats = sortedChats(p.chats);
    if (mine.length === 0 && chats.length === 0) continue;
    tiles.push({ project: { ...p, chats }, asks: mine, counts: countsOf(chats), running: chats.filter((c) => c.state === "working") });
  }
  // An ask whose project holds no open chat (a draft, a reminder) still gets its tile.
  for (const [projectId, mine] of byProject) {
    if (seen.has(projectId)) continue;
    const a = mine[0]!;
    const project: JarvisProject = { key: `ask:${projectId}`, projectId, name: a.projectName, cwd: a.cwd, machineId: a.machineId, openId: a.chatId, chats: [] };
    tiles.push({ project, asks: mine, counts: countsOf([]), running: [] });
  }
  tiles.sort((a, b) => (a.asks[0]?.rank ?? Infinity) - (b.asks[0]?.rank ?? Infinity));
  if (tiles.length === 0 && side.asks !== null) return null;
  return { tiles, unavailable: side.asks === null };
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
