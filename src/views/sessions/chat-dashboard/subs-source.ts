// Reads one main chat's subs off the instance list into the dashboard's
// sub items (shared/chat/dashboard/subs-model.ts). The state and progress words
// come from the same function the sidebar row and the header's sub list use
// (main-chat.ts), so a line here and a dot there cannot disagree.

import type { Instance } from "../../../types/ipc.generated";
import type { SubCardItem } from "../../../shared/chat/dashboard/subs-model";
import { chatsByProject } from "../chats-by-project-model";
import { mainChatInfo } from "../main-chat";

/** The subs of every main chat that lists under a project's page (Jarvis's, and the project's own main chat when it has one),
 *  whatever their parent: a project's page shows all its work. A sub is listed once. */
export function scopedSubItems(sessions: readonly Instance[], chatIds: ReadonlySet<string>, jarvisId: string, finishedAt: ReadonlyMap<string, number>): SubCardItem[] {
  const parents = [jarvisId, ...sessions.filter((s) => chatIds.has(s.session_id) && !s.subchat_of).map((s) => s.session_id)];
  const out = new Map<string, SubCardItem>();
  for (const p of parents) {
    for (const it of collectSubItems(p, sessions, finishedAt)) if (chatIds.has(it.id) && !out.has(it.id)) out.set(it.id, it);
  }
  return [...out.values()];
}

/** The open chats of a main chat's project that are not its subs, exactly as Jarvis's Projects card lists them under
 *  it (`chatsByProject`: only the ones asking, working or waiting), as Plan card items. Without them the project screen
 *  showed none of the chats Jarvis counted as running there (2026-12-28, "i dont see the chats opened up in the
 *  project... but on jarvis i see them"). `hidden` is the put-away set the card reads (`loadHiddenSessions`). */
export function projectChatItems(mainId: string, sessions: readonly Instance[], hidden: ReadonlySet<string>, key: string = mainId): SubCardItem[] {
  const project = chatsByProject(sessions, hidden).find((p) => p.key === key);
  if (!project) return [];
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  // Another main chat's sub listed here is Jarvis's, which ran in this project: drawn the way its own Plan card draws it.
  const otherSubs = new Map<string, SubCardItem>();
  const read = new Set<string>();
  const subItem = (parent: string, id: string): SubCardItem | undefined => {
    if (!read.has(parent)) for (const it of collectSubItems(parent, sessions, new Map())) otherSubs.set(it.id, it);
    read.add(parent);
    return otherSubs.get(id);
  };
  return project.chats.filter((c) => c.id !== mainId && byId.get(c.id)?.subchat_of !== mainId).map((c) => {
    const inst = byId.get(c.id);
    const parent = c.isSub ? inst?.subchat_of : null;
    const sub = parent ? subItem(parent, c.id) : undefined;
    if (sub) return sub;
    return {
      id: c.id,
      name: c.name,
      kind: c.state === "idle" ? (c.subKind ?? "stopped") : c.state,
      closing: false,
      model: inst?.model ?? "",
      effort: inst?.effort ?? "",
      progress: c.note,
      startedAt: inst?.started_at ?? null,
      finishedAt: null,
      steps: inst?.progress?.plan?.map((st) => ({ text: st.text, status: st.status })) ?? null,
      ...(inst?.plan_line ? { planLine: { key: inst.plan_line.key, title: inst.plan_line.title } } : {}),
      ...(inst?.sub_kind ? { subKind: inst.sub_kind } : {}),
    };
  });
}

/** `finishedAt` is the main chat's finish-card times (fetchSubCards); a sub with
 *  none falls back to the row's last busy/idle flip, and one with neither is
 *  left undated. */
export function collectSubItems(
  mainId: string,
  sessions: readonly Instance[],
  finishedAt: ReadonlyMap<string, number>,
): SubCardItem[] {
  const main = sessions.find((s) => s.session_id === mainId);
  if (!main) return [];
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  return mainChatInfo(main, sessions).subs.map((sub) => {
    const inst = byId.get(sub.id);
    const flip = Date.parse(inst?.progress?.state_since ?? "");
    const finished = finishedAt.get(sub.id) ?? (Number.isNaN(flip) ? null : flip);
    return {
      id: sub.id,
      name: sub.name,
      kind: sub.kind,
      closing: sub.closing,
      model: inst?.model ?? "",
      effort: inst?.effort ?? "",
      progress: sub.progress,
      startedAt: sub.startedAt,
      finishedAt: sub.kind === "finished" ? finished : null,
      hover: sub.hover,
      ...(sub.kind === "stopped" ? { idleSince: Number.isNaN(flip) ? null : flip } : {}),
      steps: inst?.progress?.plan?.map((st) => ({ text: st.text, status: st.status })) ?? null,
      ...(inst?.frozen && !inst.auto_frozen ? { pausedByYou: true } : {}),
      ...(sub.waitsOn ? { waitsOn: sub.waitsOn } : {}),
      ...(inst?.plan_line ? { planLine: { key: inst.plan_line.key, title: inst.plan_line.title } } : {}),
      ...(inst?.sub_kind ? { subKind: inst.sub_kind } : {}),
      ...(inst?.progress?.planned_steps?.length ? { plannedSteps: inst.progress.planned_steps } : {}),
    };
  });
}
