// Which projects have chats open, and what state each chat is in. A "project" here is a main
// chat with all its subs (they may run in other repos), plus the plain chats of the same project
// that are busy. Jarvis is the exception: it is every project's main chat and no project itself,
// so each of its subs lists under the project it runs in, never under Jarvis's own folder (Joe,
// 2026-12-28: "Why the fuck isn't it in Claude Conductor? Where it should be?"). Finished and idle
// chats are left out on purpose: Joe only asked for open ones.

import type { Instance } from "../../types/ipc.generated";
import type { JarvisSlot } from "../../shared/chat/dashboard/jarvis-model";
import { isSubchatsOn } from "./permission-modal/gating";
import { mainChatInfo, type SubKind, type SubStatus } from "./main-chat";
import { groupOfMainChat, listedAsProjectMain, mainChatTitle, projectPathOf } from "./project-main-chats";
import { cwdToProjectName, sessionSubtitle } from "./sessions-helpers";
import { isNoProjectPath } from "../../shared/no-project";
import { groupOfProject, listCachedRepoGroups } from "../../shared/repo-groups";
import { repoOfFolder } from "../../shared/repo-of-folder";

/** Fired on `document` by every sidebar render, so an open list follows the chats without the
 *  sidebar importing it. */
export const SIDEBAR_RENDERED_EVENT = "cc-sidebar-rendered";

/** Red asks, yellow works, indigo waits on something of its own, grey is open but not running. */
export type ChatState = "asking" | "working" | "waiting" | "idle";

export const CHAT_STATE_ORDER: readonly ChatState[] = ["asking", "working", "waiting", "idle"];

export interface ListChat {
  id: string;
  name: string;
  /** A sub's type icon is read off its brief, any other chat's off its name. */
  isSub: boolean;
  state: ChatState;
  /** The state in words, for the tooltip and screen readers. */
  note: string;
  /** What a sub is, when it is one: an `idle` sub of kind `queued` is the one idle chat that is really queued (the
   *  daemon holds it behind another sub or the writer slot, so it starts by itself). */
  subKind?: Exclude<SubKind, "finished">;
}

export interface ListProject {
  key: string;
  /** The project the row stands for: a group's row carries its home repo's id. */
  projectId: string;
  name: string;
  cwd: string;
  machineId: string | null;
  /** The chat a click on the project's own row opens. */
  openId: string;
  mainWorking: boolean;
  putAway: boolean;
  chats: ListChat[];
}

const SUB_STATE: Record<Exclude<SubKind, "finished">, ChatState> = {
  asking: "asking", working: "working", waiting: "waiting",
  queued: "idle", paused: "idle", limited: "idle", stopped: "idle",
};

const NOTE: Record<ChatState, string> = {
  asking: "asks you", working: "working", waiting: "waiting", idle: "not running",
};

const isEnded = (s: Instance): boolean => !!s.ended_at || !!(s as { end_reason?: unknown }).end_reason;

/** The state of a chat that is not a sub, or null when it is only sitting idle. */
function ownState(s: Instance, sessions: readonly Instance[]): ChatState | null {
  const asks = mainChatInfo(s, sessions).hoverRows.some((r) => r.id === s.session_id && r.kind === "asking");
  if (asks) return "asking";
  if (s.frozen) return null;
  if (s.busy || s.local_task_running === true || s.awaiting === "working") return "working";
  return s.awaiting === "waiting" ? "waiting" : null;
}

/** How a list state reads on Jarvis's Projects card. "Queued" is a chat that waits for something that will start or
 *  wake it: a sub held behind another, or a chat waiting on its own schedule. An `idle` chat (a sub that stopped
 *  without finishing, a paused one, a usage-limited one) is not queued: nothing starts it, and the card called it
 *  that for good (2026-12-29, Joe: "I keep seeing a whole lot of things queued up... They're queued up forever"),
 *  so it has no slot (`slotOfChat`) and the daemon's stranded-sub pass is what chases it (`daemon/subchats/stranded.rs`). */
export const SLOT_OF: Record<Exclude<ChatState, "idle">, JarvisSlot> = { asking: "asking", working: "working", waiting: "queued" };

/** The slot a listed chat draws in, or null for one that waits for nothing: an idle chat that is no queued sub. */
export function slotOfChat(c: Pick<ListChat, "state" | "subKind">): JarvisSlot | null {
  if (c.state !== "idle") return SLOT_OF[c.state];
  return c.subKind === "queued" ? "queued" : null;
}

/** The slot a chat's line draws in the project lists, or null for a chat those lists leave out (an idle plain
 *  chat). A sub reads its state off its main chat's sub list, which is where the lists get it too. */
export function chatSlotOf(s: Instance, sessions: readonly Instance[]): JarvisSlot | null {
  if (s.subchat_of) {
    const parent = sessions.find((p) => p.session_id === s.subchat_of);
    const kind = parent ? mainChatInfo(parent, sessions).subs.find((x) => x.id === s.session_id)?.kind : undefined;
    if (!kind) return null;
    return kind === "finished" ? "finished" : slotOfChat({ state: SUB_STATE[kind], subKind: kind });
  }
  const own = ownState(s, sessions);
  return own ? slotOfChat({ state: own }) : null;
}

const byState = (a: ListChat, b: ListChat): number => CHAT_STATE_ORDER.indexOf(a.state) - CHAT_STATE_ORDER.indexOf(b.state);

/** The open chats and, of them, the project main chats (a main chat has Subchats on or still has subs). */
export function openMains(sessions: readonly Instance[]): { open: Instance[]; mains: Instance[] } {
  const open = sessions.filter((s) => s.kind === "interactive" && !isEnded(s));
  const isMain = (s: Instance): boolean =>
    !s.subchat_of && (isSubchatsOn(s.session_id) || open.some((o) => o.subchat_of === s.session_id));
  return { open, mains: open.filter(isMain) };
}

/** The project row a chat lists under when no main chat of its own holds it. */
export interface ChatHome {
  key: string;
  projectId: string;
  name: string;
  cwd: string;
}

/** A chat's own project, or the group its project is in, under the group's home repo so every member repo shares
 *  one row. The folder and name are the project's, not the chat's: a sub runs in a worktree of its own. A peer
 *  machine's chat keeps its own project, since this PC's groups and projects are not that machine's. */
export function chatHome(s: Instance): ChatHome {
  const machine = s.machine?.id ?? "";
  const group = machine ? null : groupOfProject(listCachedRepoGroups(), s.project_id);
  const projectId = group?.home_repo_id ?? s.project_id;
  // Before the project list loads (or where it cannot be read) the chat's own folder stands in, less a sub's worktree.
  const cwd = (machine ? null : projectPathOf(projectId)) ?? repoOfFolder(String(s.cwd ?? ""));
  return { key: `project:${machine}:${projectId}`, projectId, name: group?.name ?? cwdToProjectName(cwd), cwd };
}

/** `s` lists under `projectId` on `machineId`: its own project, or the group that project is in. */
export function homedIn(s: Instance, projectId: string, machineId: string | null): boolean {
  return chatHome(s).projectId === projectId && (s.machine?.id ?? null) === machineId;
}

/** Every project with at least one open chat: live ones before put-away ones, then the busiest. */
export function chatsByProject(sessions: readonly Instance[], hidden: ReadonlySet<string>): ListProject[] {
  const { open, mains } = openMains(sessions);
  const mainIds = new Set(mains.map((s) => s.session_id));
  const out = new Map<string, ListProject>();
  /** Where a project's plain chats go: its own main chat's entry, never a group's. */
  const plainHome = new Map<string, string>();
  /** Where Jarvis's subs of a project go: the project's (or its group's) own main chat's entry, while one is open and
   *  not put away (putting a project's main chat away pauses its own subs, not Jarvis's). */
  const mainHome = new Map<string, string>();
  const homeKey = (s: Instance): string => `${s.machine?.id ?? ""}:${s.project_id}`;
  /** Jarvis's subs by id, with their state words: they list under their own projects in the loop below. */
  const jarvisSubs = new Map<string, SubStatus>();

  const entry = (key: string, s: Instance, where: Pick<ChatHome, "name" | "cwd" | "projectId">, putAway: boolean): ListProject => {
    let p = out.get(key);
    if (!p) {
      p = { key, ...where, machineId: s.machine?.id ?? null, openId: s.session_id, mainWorking: false, putAway, chats: [] };
      out.set(key, p);
    }
    return p;
  };

  for (const main of mains) {
    if (main.jarvis === true) {
      for (const sub of mainChatInfo(main, open).subs) jarvisSubs.set(sub.id, sub);
      continue;
    }
    const putAway = !!main.hidden_at || hidden.has(main.session_id);
    const where = { name: mainChatTitle(main, sessions) ?? sessionSubtitle(main), cwd: String(main.cwd ?? ""), projectId: main.project_id };
    const p = entry(main.session_id, main, where, putAway);
    if (!isNoProjectPath(p.cwd) && listedAsProjectMain(main, sessions)) {
      if (!groupOfMainChat(main, sessions)) plainHome.set(homeKey(main), p.key);
      // A group's main chat runs in its home repo, which is where chatHome puts every member's chats.
      if (!putAway) mainHome.set(homeKey(main), p.key);
    }
    const own = main.closing ? null : ownState(main, sessions);
    p.mainWorking = own === "working";
    if (own) p.chats.push({ id: main.session_id, name: "Main chat", isSub: false, state: own, note: NOTE[own] });
    for (const sub of mainChatInfo(main, open).subs) {
      if (sub.kind === "finished") continue;
      p.chats.push({ id: sub.id, name: sub.name, isSub: true, state: SUB_STATE[sub.kind], note: sub.progress, subKind: sub.kind });
    }
  }

  for (const s of open) {
    if (mainIds.has(s.session_id) || s.jarvis === true || s.closing || s.subchat_finished) continue;
    const viaJarvis = jarvisSubs.get(s.session_id);
    // A sub whose main chat is gone has no entry to sit under, so it lists as a plain chat.
    if (!viaJarvis && s.subchat_of && mainIds.has(s.subchat_of)) continue;
    if (viaJarvis?.kind === "finished") continue;
    const state = viaJarvis ? SUB_STATE[viaJarvis.kind as Exclude<SubKind, "finished">] : ownState(s, sessions);
    if (!state) continue;
    const putAway = !!s.hidden_at || hidden.has(s.session_id);
    const home = chatHome(s);
    const held = viaJarvis ? mainHome.get(`${s.machine?.id ?? ""}:${home.projectId}`) : plainHome.get(homeKey(s));
    const p = held ? out.get(held)! : entry(home.key, s, home, putAway);
    p.putAway &&= putAway;
    p.chats.push(viaJarvis
      ? { id: s.session_id, name: viaJarvis.name, isSub: true, state, note: viaJarvis.progress, subKind: viaJarvis.kind as Exclude<SubKind, "finished"> }
      : { id: s.session_id, name: sessionSubtitle(s), isSub: false, state, note: NOTE[state] });
  }

  const list = [...out.values()].filter((p) => p.chats.length > 0);
  for (const p of list) p.chats.sort(byState);
  return list.sort((a, b) => Number(a.putAway) - Number(b.putAway) || b.chats.length - a.chats.length || a.name.localeCompare(b.name));
}
