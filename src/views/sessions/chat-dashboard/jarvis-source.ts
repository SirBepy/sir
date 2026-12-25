// What the Jarvis screen draws from: the attention queue (every ask across projects, in the daemon's order) and
// the instance list (every project's chats). The queue is a desktop-pipe read, so a phone window reads none and
// says so; the projects come from the same instance list on both. The pure shaping is in jarvis-model.ts.

import { invoke } from "../../../shared/ipc";
import { isRemote } from "../../../shared/transport";
import { getSettings } from "../../../shared/state";
import type { Instance } from "../../../types/ipc.generated";
import {
  FINISHED_KEEP_MS, sameQueue, type JarvisAsk, type JarvisAskKind, type JarvisChat, type JarvisProject, type JarvisSide, type JarvisSlot,
} from "../../../shared/chat/dashboard/jarvis-model";
import { chatsByProject, openMains, type ChatState } from "../chats-by-project-model";
import { mainChatInfo } from "../main-chat";
import { mainChatTitle } from "../project-main-chats";
import { loadHiddenSessions, projectName, sessionSubtitle } from "../sessions-helpers";
import { viewedAtOf } from "../chat-seen";
import { readJarvisLook, readJarvisView } from "./jarvis-pref";

/** The wire shape of one queue item (`AttentionItem`, daemon/attention/mod.rs): the fields this screen reads. */
interface QueueItemWire {
  id: string;
  chat_id: string;
  project_id: string;
  kind: JarvisAskKind;
  title: string;
  text: string;
  age_ms: number;
  rank: number;
}
interface QueueWire {
  items: QueueItemWire[];
}

/** The queue is read again at most this often, and on a timer while the screen is up. */
const READ_GAP_MS = 3000;
const POLL_MS = 15_000;

const SLOT_OF: Record<ChatState, JarvisSlot> = { asking: "asking", working: "working", waiting: "queued", idle: "queued" };
const NOTE_OF: Record<JarvisSlot, string> = { asking: "asks you", working: "working", queued: "queued", finished: "finished, not opened yet" };

/** Every project with an open chat, or a chat that finished inside the day and that Joe has not opened. Put-away
 *  projects stay out: Joe set them aside. */
export function jarvisProjects(sessions: readonly Instance[], now: number = Date.now()): JarvisProject[] {
  const listed = chatsByProject(sessions, loadHiddenSessions()).filter((p) => !p.putAway);
  const { open, mains } = openMains(sessions);
  const byKey = new Map<string, JarvisProject>();
  const out: JarvisProject[] = [];
  const projectIdOf = (id: string): string => sessions.find((s) => s.session_id === id)?.project_id ?? "";

  for (const p of listed) {
    const chats: JarvisChat[] = p.chats.map((c) => ({ id: c.id, name: c.name, isSub: c.isSub, state: SLOT_OF[c.state], note: NOTE_OF[SLOT_OF[c.state]] }));
    const project: JarvisProject = { key: p.key, projectId: projectIdOf(p.openId), name: p.name, cwd: p.cwd, machineId: p.machineId, openId: p.openId, chats };
    byKey.set(p.key, project);
    out.push(project);
  }

  for (const main of mains) {
    if (main.hidden_at) continue;
    const finished = mainChatInfo(main, open).subs.filter(
      (s) => s.kind === "finished" && !s.closing && s.finishedAt != null && now - s.finishedAt < FINISHED_KEEP_MS && s.finishedAt > viewedAtOf(s.id),
    );
    if (finished.length === 0) continue;
    let project = byKey.get(main.session_id);
    if (!project) {
      project = {
        key: main.session_id, projectId: main.project_id ?? "", name: mainChatTitle(main, sessions) ?? sessionSubtitle(main),
        cwd: String(main.cwd ?? ""), machineId: main.machine?.id ?? null, openId: main.session_id, chats: [],
      };
      byKey.set(project.key, project);
      out.push(project);
    }
    for (const s of finished) project.chats.push({ id: s.id, name: s.name, isSub: true, state: "finished", note: NOTE_OF.finished });
  }
  return out;
}

/** An ask's project icon: the chat that shows the card, else any chat of that project. */
function askFace(item: QueueItemWire, sessions: readonly Instance[], projects: readonly JarvisProject[]): Pick<JarvisAsk, "cwd" | "projectName" | "machineId"> {
  const own = projects.find((p) => p.projectId === item.project_id) ?? projects.find((p) => p.chats.some((c) => c.id === item.chat_id));
  if (own) return { cwd: own.cwd, projectName: own.name, machineId: own.machineId };
  const inst = sessions.find((s) => s.session_id === item.chat_id) ?? sessions.find((s) => s.project_id === item.project_id);
  return inst
    ? { cwd: String(inst.cwd ?? ""), projectName: projectName(inst), machineId: inst.machine?.id ?? null }
    : { cwd: "", projectName: item.project_id, machineId: null };
}

export class JarvisSource {
  private items: QueueItemWire[] | null = null;
  private readAt = 0;
  private reading = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(private readonly onChange: () => void) {}

  /** Starts the reads: the first now, then one after a change at most every few seconds and one on a slow timer. */
  ensure(): void {
    if (this.disposed || isRemote()) return;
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
      // A failed read keeps the last list; the next change or tick reads again.
    } finally {
      this.reading = false;
    }
  }

  side(sessions: readonly Instance[]): JarvisSide {
    const projects = jarvisProjects(sessions);
    const settings = getSettings();
    // A phone window cannot read the queue (null); a desktop one that has not heard back yet draws none.
    const asks: JarvisAsk[] | null = isRemote()
      ? null
      : (this.items ?? []).map((i) => ({
        id: i.id, chatId: i.chat_id, projectId: i.project_id, kind: i.kind, title: i.title, text: i.text, ageMs: i.age_ms, rank: i.rank,
        ...askFace(i, sessions, projects),
      }));
    return { asks, loading: asks !== null && this.items === null, projects, view: readJarvisView(settings), look: readJarvisLook(settings) };
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
