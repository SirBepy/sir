// Ctrl+N and the project page's "+ New main chat": a new main chat of its own in the project on
// screen. Jarvis is the one main chat, so an ordinary new chat in a project goes to Jarvis; this is
// the way to talk to a project directly, in its own folder with its own account and API services.
// The draft carries `newMainChat`, which keeps it from routing (draft-subchats.ts).
import { showToast } from "../../shared/toast";
import { resolveNewChatConfig } from "./new-chat-config";
import { newMainChatHome } from "./project-main-chats";
import { state } from "./state";

export interface MainChatHome {
  path: string;
  name: string;
}

/** The project Ctrl+N starts a main chat in: the project page on screen (`page`), else the open
 *  chat's or draft's project. Null on Jarvis, a paired machine's chat, the "No project" folder and
 *  an empty pane, where Ctrl+N opens the project picker as it always did. */
export function newMainChatTarget(page: { cwd: string; projectId: string | null } | null): MainChatHome | null {
  if (page) return newMainChatHome(page.cwd, page.projectId);
  const id = state.selectedId;
  if (!id) return null;
  const pending = state.pendingNewSession;
  if (pending?.placeholderId === id) return pending.config.machineId ? null : newMainChatHome(pending.projectPath, null);
  const s = state.sessions.find((x) => x.session_id === id);
  if (!s || s.jarvis === true || s.machine) return null;
  return newMainChatHome(String(s.cwd ?? ""), s.project_id || null);
}

// A second press while the config loads would open a second draft and park the first, empty.
let inFlight = false;

/** Opens the draft of a new main chat in `home`. `beforeLaunch` runs once the config is in hand,
 *  so a project page leaves only when the draft is about to take the pane. A pane remount or a
 *  chat picked while the config loads wins: the draft is dropped rather than replace that chat. */
export async function startNewMainChat(home: MainChatHome, beforeLaunch?: () => void): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  const myMount = state.mountId;
  const mySelected = state.selectedId;
  // A project page closed with no chat to go back to leaves selectedId null as before, so the
  // page's own state is compared too.
  const myPage = state.dashboardOpen;
  try {
    const config = await resolveNewChatConfig(home.path);
    if (state.mountId !== myMount || state.selectedId !== mySelected || state.dashboardOpen !== myPage) return;
    beforeLaunch?.();
    state.launchNewChatCallback?.(home, { ...config, newMainChat: true });
  } catch (err) {
    showToast(`Could not start the chat: ${String(err)}`);
  } finally {
    inFlight = false;
  }
}
