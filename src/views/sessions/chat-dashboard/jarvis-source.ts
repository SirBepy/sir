// What the Jarvis screen draws from: the attention queue (every ask across projects, in the daemon's order, which
// become Feed cards: jarvis-feed.ts) and the instance list (every project's chats). The desktop and the phone read
// both the same way. The desktop rows' git and todo
// figures are each project's dashboard snapshot (jarvis-facts.ts). The pure shaping is in jarvis-model.ts.

import { invoke } from "../../../shared/ipc";
import { isRemote } from "../../../shared/transport";
import type { Instance, ProjectConfig, RepoGroup } from "../../../types/ipc.generated";
import { refreshRepoGroups } from "../../../shared/repo-groups";
import { repoOfFolder } from "../../../shared/repo-of-folder";
import { groupOfRow } from "../../../shared/chat/dashboard/jarvis-group";
import {
  DONE_WINDOW_MS, FINISHED_KEEP_MS, sameQueue, type JarvisAsk, type JarvisAskKind, type JarvisChat, type JarvisFace, type JarvisProject, type JarvisSide, type JarvisSlot,
} from "../../../shared/chat/dashboard/jarvis-model";
import { chatHome, chatsByProject, homedIn, openMains, slotOfChat } from "../chats-by-project-model";
import { mainChatInfo } from "../main-chat";
import { mainChatTitle } from "../project-main-chats";
import { loadHiddenSessions, projectName, sessionSubtitle } from "../sessions-helpers";
import { viewedAtOf } from "../chat-seen";
import { ProjectFactsCache } from "./jarvis-facts";

/** The wire shape of one queue item (`AttentionItem`, daemon/attention/mod.rs): the fields this screen reads. */
interface QueueItemWire {
  id: string;
  chat_id: string;
  project_id: string;
  kind: JarvisAskKind;
  title: string;
  text: string;
  age_ms: number;
  /** When it was raised (ms). */
  at_ms?: number;
  /** What it stands for: a tiny yes/no's `{ source: "prompt", id: <prompt id> }`. */
  source?: { source?: string; id?: string } | null;
  rank: number;
}
interface QueueWire {
  items: QueueItemWire[];
}

/** The queue is read again at most this often, and on a timer while the screen is up. */
const READ_GAP_MS = 3000;
const POLL_MS = 15_000;
/** The groups and their projects are read again at most this often. */
const GROUPS_GAP_MS = 60_000;

const NOTE_OF: Record<JarvisSlot, string> = { asking: "asks you", working: "working", queued: "queued", finished: "finished, not opened yet" };

const SLOT_ORDER: readonly JarvisSlot[] = ["asking", "working", "queued", "finished"];

/** The folder as one spelling: slashes, case and a sub's worktree suffix folded away. */
const folderKey = (cwd: string): string =>
  repoOfFolder(cwd).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** Two rows stand for one project: the same id on the same machine, or (a main chat with no project id) the same folder. */
function sameProject(a: Pick<JarvisProject, "projectId" | "machineId" | "cwd">, b: Pick<JarvisProject, "projectId" | "machineId" | "cwd">): boolean {
  if (a.machineId !== b.machineId) return false;
  if (a.projectId && b.projectId) return a.projectId === b.projectId;
  const folder = folderKey(a.cwd);
  return folder !== "" && folder === folderKey(b.cwd);
}

/** Every project with an open chat, or a chat that finished inside the day and that Joe has not opened. Put-away
 *  projects stay out, except for a chat that asks Joe: its question card is on the Jarvis window whatever its project's
 *  state, so the project keeps a row with that chat alone (Joe, 2026-12-30: a question for a project with no row). */
export function jarvisProjects(sessions: readonly Instance[], now: number = Date.now()): JarvisProject[] {
  const listed = chatsByProject(sessions, loadHiddenSessions())
    .map((p) => (p.putAway ? { ...p, chats: p.chats.filter((c) => c.state === "asking") } : p))
    .filter((p) => !p.putAway || p.chats.length > 0);
  const { open, mains } = openMains(sessions);
  const byKey = new Map<string, JarvisProject>();
  const out: JarvisProject[] = [];
  const byId = new Map(sessions.map((s) => [s.session_id, s]));

  for (const p of listed) {
    // A chat that waits for nothing (stopped, paused, usage-limited) has no slot: calling it queued made Joe read
    // dead work as a line that would start (2026-12-29).
    const chats: JarvisChat[] = p.chats.flatMap((c) => {
      const slot = slotOfChat(c);
      // A chat that waits on a sibling or on something of its own sits in the queued slot but is not a held sub, so
      // its line says what it waits for ("waiting for landing-batch2b"), never "queued" (pc-2108 c).
      const waits = slot === "queued" && c.subKind !== "queued";
      return slot ? [{ id: c.id, name: c.name, isSub: c.isSub, state: slot, note: waits && c.note ? c.note : NOTE_OF[slot] }] : [];
    });
    if (chats.length === 0) continue;
    // `chatsByProject` makes one entry per main chat, so a project with a live main chat and a put-away one (kept for
    // its asking chat) arrives twice: the card draws one row per project, the live entry first, the rest folded in.
    const same = out.find((o) => sameProject(o, p));
    if (same) {
      for (const c of chats) if (!same.chats.some((o) => o.id === c.id)) same.chats.push(c);
      same.chats.sort((a, b) => SLOT_ORDER.indexOf(a.state) - SLOT_ORDER.indexOf(b.state));
      byKey.set(p.key, same);
      continue;
    }
    const project: JarvisProject = { key: p.key, projectId: p.projectId, name: p.name, cwd: p.cwd, machineId: p.machineId, openId: p.openId, chats };
    byKey.set(p.key, project);
    out.push(project);
  }

  /** The row a finished sub of `main` sits on: its main chat's, or for a Jarvis sub the row of the project it ran in. */
  const rowFor = (main: Instance, subId: string): JarvisProject | null => {
    const sub = byId.get(subId);
    if (main.jarvis === true) {
      if (!sub) return null;
      const machineId = sub.machine?.id ?? null;
      const home = chatHome(sub);
      const known = out.find((p) => p.projectId === home.projectId && p.machineId === machineId);
      if (known) return known;
      const made: JarvisProject = { key: home.key, projectId: home.projectId, name: home.name, cwd: home.cwd, machineId, openId: subId, chats: [] };
      byKey.set(made.key, made);
      out.push(made);
      return made;
    }
    return projectOf(main) ?? makeRow(main);
  };
  /** A main chat with no live chat has no row of its own, and a second main chat of its project may already have one
   *  (Joe, 2026-12-30: job-hunt drew 1/0/0 and 0/0/3): it joins that row, never a new one. */
  const projectOf = (main: Instance): JarvisProject | undefined => {
    const own = byKey.get(main.session_id);
    if (own) return own;
    const mine = { projectId: main.project_id ?? "", machineId: main.machine?.id ?? null, cwd: String(main.cwd ?? "") };
    const same = out.find((o) => sameProject(o, mine));
    if (same) byKey.set(main.session_id, same);
    return same;
  };
  const makeRow = (main: Instance): JarvisProject => {
    const project: JarvisProject = {
      key: main.session_id, projectId: main.project_id ?? "", name: mainChatTitle(main, sessions) ?? sessionSubtitle(main),
      cwd: String(main.cwd ?? ""), machineId: main.machine?.id ?? null, openId: main.session_id, chats: [],
    };
    byKey.set(project.key, project);
    out.push(project);
    return project;
  };

  for (const main of mains) {
    if (main.hidden_at) continue;
    const finished = mainChatInfo(main, open).subs.filter(
      (s) => s.kind === "finished" && !s.closing && s.finishedAt != null && now - s.finishedAt < FINISHED_KEEP_MS && s.finishedAt > viewedAtOf(s.id),
    );
    for (const s of finished) rowFor(main, s.id)?.chats.push({ id: s.id, name: s.name, isSub: true, state: "finished", note: NOTE_OF.finished });
  }

  // The done count covers every sub of the project's main chat that finished in the past 48 hours, seen or not, and
  // every Jarvis sub that ran in the project.
  const doneFrom = now - DONE_WINDOW_MS;
  const doneSince = (main: Instance) =>
    mainChatInfo(main, open).subs.filter((s) => s.id !== main.session_id && s.kind === "finished" && s.finishedAt != null && s.finishedAt >= doneFrom);
  // Each Jarvis sub counts once, on the first row of its project, where rowFor puts its finished card too.
  const jarvisDone = new Map<string, number>();
  for (const s of mains.filter((m) => m.jarvis === true).flatMap(doneSince)) {
    const inst = byId.get(s.id);
    const p = inst ? out.find((r) => homedIn(inst, r.projectId, r.machineId)) : undefined;
    if (p) jarvisDone.set(p.key, (jarvisDone.get(p.key) ?? 0) + 1);
  }
  // A row several main chats of one project share sums what each of them finished.
  const mainDone = new Map<string, number>();
  for (const main of mains.filter((m) => m.jarvis !== true)) {
    const p = projectOf(main);
    if (p) mainDone.set(p.key, (mainDone.get(p.key) ?? 0) + doneSince(main).length);
  }
  for (const p of out) p.doneRecent = (mainDone.get(p.key) ?? 0) + (jarvisDone.get(p.key) ?? 0);
  return out;
}

/** Every chat's project face, by chat id: the project the card lists it under, else its main chat's (or its own) folder. */
export function jarvisFaces(sessions: readonly Instance[], projects: readonly JarvisProject[]): Record<string, JarvisFace> {
  const byChat = new Map<string, JarvisProject>();
  for (const p of projects) {
    byChat.set(p.openId, p);
    for (const c of p.chats) byChat.set(c.id, p);
  }
  const out: Record<string, JarvisFace> = {};
  for (const s of sessions) {
    const p = byChat.get(s.session_id);
    if (p) {
      out[s.session_id] = { cwd: p.cwd, name: p.name, machineId: p.machineId, openId: p.openId };
      continue;
    }
    const main = s.subchat_of ? sessions.find((m) => m.session_id === s.subchat_of) : undefined;
    // Jarvis's own folder is no project: its sub wears the face of the project it ran in.
    if (main?.jarvis === true) {
      const own = chatHome(s);
      out[s.session_id] = { cwd: own.cwd, name: own.name, machineId: s.machine?.id ?? null, openId: s.session_id };
      continue;
    }
    const home = main ?? s;
    out[s.session_id] = { cwd: String(home.cwd ?? ""), name: projectName(home), machineId: home.machine?.id ?? null, openId: home.session_id };
  }
  return out;
}

/** An ask's project icon: the chat that shows the card, else any chat of that project. */
function askFace(
  item: QueueItemWire, sessions: readonly Instance[], projects: readonly JarvisProject[], faces: Readonly<Record<string, JarvisFace>>,
): Pick<JarvisAsk, "cwd" | "projectName" | "machineId" | "openId"> {
  const own = projects.find((p) => p.projectId === item.project_id) ?? projects.find((p) => p.chats.some((c) => c.id === item.chat_id));
  if (own) return { cwd: own.cwd, projectName: own.name, machineId: own.machineId, openId: own.openId };
  const face = faces[item.chat_id];
  if (face) return { cwd: face.cwd, projectName: face.name, machineId: face.machineId, openId: face.openId };
  const inst = sessions.find((s) => s.project_id === item.project_id);
  return inst
    ? { cwd: String(inst.cwd ?? ""), projectName: projectName(inst), machineId: inst.machine?.id ?? null, openId: item.chat_id }
    : { cwd: "", projectName: item.project_id, machineId: null, openId: item.chat_id };
}

/** A draft item whose chat sits in another project than the draft (the queue names the writer's main chat: for a Jarvis sub, Jarvis): a chat
 *  of the draft's own project, since the drafts store is per project and is read through a chat of it. */
function storeChatOf(item: QueueItemWire, sessions: readonly Instance[], projects: readonly JarvisProject[]): { storeChat?: string } {
  if (item.kind !== "draft") return {};
  const chat = sessions.find((s) => s.session_id === item.chat_id);
  if (!chat || chat.project_id === item.project_id) return {};
  const row = projects.find((p) => p.projectId === item.project_id && !p.machineId);
  const any = sessions.find((s) => s.project_id === item.project_id && s.session_id !== item.chat_id && !s.machine);
  const id = row?.openId ?? any?.session_id;
  return id && id !== item.chat_id ? { storeChat: id } : {};
}

export class JarvisSource {
  private items: QueueItemWire[] | null = null;
  private readAt = 0;
  private reading = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private readonly facts: ProjectFactsCache;
  private groups: RepoGroup[] = [];
  private projectCfg: ProjectConfig[] = [];
  private cfgKey = "";
  private groupsAt = 0;

  constructor(private readonly onChange: () => void) {
    this.facts = new ProjectFactsCache(onChange);
  }

  /** Starts the reads: the first now, then one after a change at most every few seconds and one on a slow timer. */
  ensure(): void {
    if (this.disposed) return;
    if (!this.timer) this.timer = setInterval(() => void this.read(), POLL_MS);
    if (Date.now() - this.readAt >= READ_GAP_MS) void this.read();
  }

  private async read(): Promise<void> {
    if (this.reading || this.disposed) return;
    this.reading = true;
    this.readAt = Date.now();
    try {
      const q = await invoke<QueueWire>("attention_queue", {}, { background: true });
      if (this.disposed) return;
      const next = Array.isArray(q?.items) ? q.items : [];
      const changed = !sameQueue(next, this.items);
      this.items = next;
      if (changed) this.onChange();
    } catch {
      // A failed read keeps the last list; the next change or tick reads again. A failed FIRST read (a phone whose PC
      // refuses the method) ends loading with an empty list, else the Feed shows its skeleton forever.
      if (this.items === null && !this.disposed) {
        this.items = [];
        this.onChange();
      }
    } finally {
      this.reading = false;
    }
  }

  /** Reads the groups and the projects they name, now and then: a group's home row needs its members' folders. */
  private loadGroups(): void {
    if (this.disposed || isRemote() || Date.now() - this.groupsAt < GROUPS_GAP_MS) return;
    this.groupsAt = Date.now();
    void (async () => {
      try {
        const { api } = await import("../../../shared/api");
        const [groups, listed] = await Promise.all([refreshRepoGroups(), api.listProjects()]);
        const projects = (listed ?? []) as unknown as ProjectConfig[];
        if (this.disposed) return;
        const key = JSON.stringify([groups, projects.map((p) => [p.id, p.path, p.name])]);
        this.groups = groups;
        this.projectCfg = projects;
        if (key !== this.cfgKey) {
          this.cfgKey = key;
          this.onChange();
        }
      } catch {
        // The row keeps its own figures until the next read.
      }
    })();
  }

  /** `phone`: the dashboard lays out as phone pages, which keep the P1 rows and read no git or todo figures. */
  side(sessions: readonly Instance[], phone = false): JarvisSide {
    this.loadGroups();
    const projects = jarvisProjects(sessions).map((p) => {
      const group = p.machineId ? null : groupOfRow(p, this.groups, this.projectCfg);
      return group ? { ...p, group } : p;
    });
    // The snapshot reads this PC's own folders: only a desktop window on this PC reads it for the card (a phone window
    // keeps the P1 rows), and a project of another machine draws no chips rather than a shimmer.
    const local = !phone && !isRemote();
    const listed = projects.filter((p) => local && p.chats.length > 0 && !p.machineId);
    // A group's home row also reads its other member repos.
    const read = [...new Set(listed.flatMap((p) => (p.group ? p.group.repos.map((r) => r.cwd) : [p.cwd])))];
    if (read.length) this.facts.want(read);
    const known = this.facts.facts();
    const facts = Object.fromEntries(
      [...projects.map((p) => [p.cwd, read.includes(p.cwd) ? known[p.cwd] : null]), ...read.map((cwd) => [cwd, known[cwd]])].filter(([, f]) => f !== undefined),
    );
    const faces = jarvisFaces(sessions, projects);
    const now = Date.now();
    // A window that has not heard back yet draws none (`loading`).
    const asks: JarvisAsk[] = (this.items ?? []).map((i) => ({
      id: i.id, chatId: i.chat_id, projectId: i.project_id, kind: i.kind, title: i.title, text: i.text, ageMs: i.age_ms, rank: i.rank,
      // An older daemon sent no raise time: the age it computed at the read says the same.
      at: typeof i.at_ms === "number" ? i.at_ms : now - (i.age_ms ?? 0),
      sourceId: typeof i.source?.id === "string" ? i.source.id : "",
      ...askFace(i, sessions, projects, faces),
      ...storeChatOf(i, sessions, projects),
    }));
    return { asks, loading: this.items === null, projects, faces, phone, facts };
  }

  dispose(): void {
    this.disposed = true;
    this.facts.dispose();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
