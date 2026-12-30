/**
 * Session-control API: queue functions, select/close shortcuts.
 * Extracted from sessions.ts so keyboard/IPC callers can import without
 * pulling in the full view-mount module.
 */

import { state } from "./state";
import { selectSession } from "./active-session";
import { openProjectMainChat } from "./new-main-chat";
import { showToast } from "../../shared/toast";
import { startNewSession, startNewSessionWithFavorite } from "./pending-flow";
import { updateThinkingBar } from "./session-thinking-bar";
import { getActiveView, showView } from "../../shared/navigation";
import { closeSettingsPopup } from "../../shared/settings-popup";
import { refreshSessions } from "./sidebar";
import { closeChatWithConfirm } from "./close-chat";
import { askConfirm } from "../../shared/confirm";
import type { SessionConfig } from "../../shared/effort-presets";
import { projectDashboardOpener } from "./session-header";
import { dashboardPageRepo, leaveDashboardPage } from "./project-dashboard/dashboard-page";
import { leaveProjectPage, openProjectPage } from "./project-page";
import { newMainChatTarget, startNewMainChat } from "./new-main-chat";
import { goUp } from "./subchat-view";
import { isSubchat } from "./sessions-helpers";

// ── Shared pane + pending state ───────────────────────────────────────────────
// Written by sessions.ts via the setters below; read by the control functions.

let _pane: HTMLElement | null = null;
let _pendingOpenPicker = false;
let _pendingOpenMainPicker = false;
let _pendingFavoriteSlot: number | null = null;
let _pendingHistoryResume: string | null = null;
let _pendingNewChat: { project: { path: string; name: string }; config: SessionConfig } | null = null;
let _pendingDashboard: { cwd: string; projectId: string | null } | null = null;

// True once the mounted view's first load (which drains the queue) has finished.
let _paneReady = false;

export function setPaneRef(pane: HTMLElement | null): void { _pane = pane; _paneReady = false; }

/** The mount calls this once its first load, queued opens included, is done. A mount
 *  that settles late, after a newer one took the pane, marks nothing. */
export function setPaneReady(pane: HTMLElement): void { if (_pane === pane) _paneReady = true; }

/** True while another screen has queued a chat, a new chat or a project page for Chats. */
export function hasQueuedOpen(): boolean {
  return _pendingHistoryResume !== null || _pendingNewChat !== null || _pendingDashboard !== null;
}

export function consumePendingOpenPicker(): boolean {
  const v = _pendingOpenPicker;
  _pendingOpenPicker = false;
  return v;
}

export function consumePendingOpenMainPicker(): boolean {
  const v = _pendingOpenMainPicker;
  _pendingOpenMainPicker = false;
  return v;
}

export function consumePendingFavoriteSlot(): number | null {
  const v = _pendingFavoriteSlot;
  _pendingFavoriteSlot = null;
  return v;
}

export function consumePendingHistoryResume(): string | null {
  const v = _pendingHistoryResume;
  _pendingHistoryResume = null;
  return v;
}

export function consumePendingDashboard(): { cwd: string; projectId: string | null } | null {
  const v = _pendingDashboard;
  _pendingDashboard = null;
  return v;
}

export function consumePendingNewChat(): { project: { path: string; name: string }; config: SessionConfig } | null {
  const v = _pendingNewChat;
  _pendingNewChat = null;
  return v;
}

// ── Queue functions ───────────────────────────────────────────────────────────

export function queueHistoryResume(sessionId: string): void {
  _pendingHistoryResume = sessionId;
}

/**
 * Select an already-live session on the next Sessions-view mount. Used by the
 * chats-window cross-window open request and open-jarvis. Functionally the
 * same select-on-mount as history-resume (both target a session that's live in
 * the registry).
 */
export function queueSessionSelect(sessionId: string): void {
  _pendingHistoryResume = sessionId;
}

/**
 * Open a live chat by session id from outside the Sessions view (the Android
 * shell's notification tap, the Feed, the palette). Mounted: select it in the existing pane,
 * without re-navigating when Chats is the view on screen. Not mounted: queue it for the next
 * mount, which the view switch triggers.
 */
export function openChatById(sessionId: string): void {
  void openChatByIdThen(sessionId);
}

/** `openChatById` that resolves once the chat is selected, for a caller that then acts inside it (opens its
 *  Backlog panel, or a commit in its Code mode). Resolves at once when the open is only queued for the next mount. */
export async function openChatByIdThen(sessionId: string): Promise<void> {
  // Navigating to the Chats view already on screen would tear a desktop pane down and mount a fresh one
  // (state and list reset); the switch it skips is what closes Settings over Chats (as selectInChats).
  if (getActiveView() === "sessions") closeSettingsPopup();
  else showView("sessions");
  if (_pane) {
    // This open wins over one queued earlier (boot's Jarvis landing), which would
    // otherwise replace it on the first load or the next shown-again.
    _pendingHistoryResume = null;
    await selectSession(sessionId, _pane);
    updateThinkingBar();
  } else {
    queueSessionSelect(sessionId);
  }
}

/**
 * Select a live chat in Chats. A loaded Chats view on screen selects it in place:
 * navigating to the view it already shows would remount it. Otherwise it is
 * queued for the mount's first load, or, for the phone's kept screen, the
 * shown-again hook, and the view is shown if another one is up.
 */
export function selectInChats(sessionId: string): void {
  const onScreen = getActiveView() === "sessions";
  if (_pane && _paneReady && onScreen) {
    // The view switch this skips is what closes Settings over Chats.
    closeSettingsPopup();
    _pendingHistoryResume = null;
    void selectKnown(sessionId, _pane);
    return;
  }
  queueSessionSelect(sessionId);
  if (!onScreen) showView("sessions");
}

/** A chat just spawned (Jarvis on its first open) is in the list only after a refresh,
 *  and selecting an id the list lacks draws "not found" for good. A chat picked, or a
 *  remount, while the list refreshes wins. */
async function selectKnown(sessionId: string, pane: HTMLElement): Promise<void> {
  const listed = (): boolean => state.sessions.some((s) => s.session_id === sessionId);
  if (!listed()) {
    const before = state.selectedId;
    await refreshSessions();
    if (state.selectedId !== before || _pane !== pane || !_paneReady || !listed()) return;
  }
  await selectSession(sessionId, pane);
  updateThinkingBar();
}

/**
 * Launch a brand-new chat for a known project on the next Sessions-view mount.
 * The project + model/effort config are resolved by the caller (e.g. the
 * project-detail "+" button) so no project-picker is shown here.
 */
export function queueNewChat(project: { path: string; name: string }, config: SessionConfig): void {
  _pendingNewChat = { project, config };
}

/** Show a repo's dashboard page (its group's, when it has one): from the chat
 *  header's project name, the chat menu, Ctrl+Shift+D, or the Home screen via
 *  the Chats window's cross-window request. Not mounted: queued for the next mount. */
export function openProjectDashboard(cwd: string, projectId: string | null = null): void {
  // Navigating to the Chats view it already shows would remount it, and the page's Back would
  // find no chat to return to (as selectInChats).
  if (_pane && _paneReady && getActiveView() === "sessions") {
    closeSettingsPopup();
    void openProjectPage(cwd, projectId);
    return;
  }
  showView("sessions");
  if (_pane) void openProjectPage(cwd, projectId);
  else _pendingDashboard = { cwd, projectId };
}

/** Ctrl+Shift+D: the open chat's project. A draft already shows its dashboard, so it is left alone. */
export function openFocusedChatDashboard(): void {
  const id = state.selectedId;
  if (!id || state.pendingNewSession?.placeholderId === id) return;
  const s = state.sessions.find((x) => x.session_id === id);
  // The header's opener already refuses a mirrored chat, whose cwd is a path on another machine.
  if (!s || !projectDashboardOpener(s)) return;
  openProjectDashboard(String(s.cwd), s.project_id || null);
}

// ── Global triggers ───────────────────────────────────────────────────────────

/** The palette's New chat (no default keys): a new main chat in the project on screen (its page, or the open chat's project), since
 *  Jarvis is the one main chat and a plain new chat there goes to Jarvis. Elsewhere (Jarvis, the
 *  "No project" folder, an empty pane) the project picker, as before. */
export function triggerNewSessionGlobal(): void {
  // The merged page keeps Jarvis selected, which has no project of its own to read: its scope is the page's project.
  const page = dashboardPageRepo() ?? (state.projectPage ? { cwd: state.projectPage.cwd, projectId: state.projectPage.projectId } : null);
  const home = _pane ? newMainChatTarget(page) : null;
  if (home) {
    void startNewMainChat(home, () => {
      if (state.dashboardOpen) leaveDashboardPage(false);
      leaveProjectPage();
    });
    return;
  }
  if (_pane) {
    void startNewSession(_pane);
  } else {
    _pendingOpenPicker = true;
    showView("sessions");
  }
}

/** Ctrl+O, what Ctrl+N was before Jarvis became the one main chat (Joe, 2026-12-30: "it was meant to
 *  open up a project... a main chat of a project"): the project picker from anywhere, then the picked
 *  project's main chat, a new one when it has none. */
export function triggerOpenMainChatGlobal(): void {
  if (_pane) {
    void openMainChatViaPicker(_pane);
  } else {
    _pendingOpenMainPicker = true;
    showView("sessions");
  }
}

/** The picker, then the pick's main chat. A pick on another machine is refused: its main chat is not
 *  in this PC's list, and a draft here would start one on this PC in a folder that is not there. */
export function openMainChatViaPicker(pane: HTMLElement): Promise<void> {
  return startNewSession(pane, async (_p, picked) => {
    if (picked.machineId) {
      showToast("That project lives on another machine: open it from there.");
      return;
    }
    // The project's own folder, not the worktree or start folder the picker's location step chose.
    const home = { path: picked.rootPath ?? picked.path, name: picked.name };
    const leave = (): void => { if (state.dashboardOpen) leaveDashboardPage(false); };
    await openProjectMainChat(home, async (id) => {
      leave();
      await selectSession(id, pane);
      updateThinkingBar();
    }, leave);
  });
}

/** Ctrl+Shift+1..9 global shortcut: same pane-not-mounted fallback as
 *  triggerNewSessionGlobal, queued separately since it carries a slot. */
export function triggerNewSessionFavoriteGlobal(slot: number): void {
  if (_pane) {
    void startNewSessionWithFavorite(_pane, slot);
  } else {
    _pendingFavoriteSlot = slot;
    showView("sessions");
  }
}

// ── Keyboard shortcut handlers ────────────────────────────────────────────────

/** Ctrl+W on a not-yet-sent draft: closeChatWithConfirm's clear_session call
 *  is a no-op here (no real session exists yet for the placeholder id), so it
 *  never reached the "discard-pending-draft" path the X button and 3-dot menu
 *  use - route there instead, same confirm the shortcut always shows. */
function closeFocusedDraft(): void {
  void (async () => {
    const ok = await askConfirm("Close this chat?", { confirmLabel: "Close", focusConfirm: true });
    if (!ok) return;
    document.dispatchEvent(new CustomEvent("discard-pending-draft"));
  })();
}

export function closeFocusedChat(): void {
  const id = state.selectedId;
  if (!id) return;
  if (state.pendingNewSession?.placeholderId === id) {
    closeFocusedDraft();
    return;
  }
  // Ctrl+W in a sub's view means "leave", not "end this job": the sub's work and
  // context are the main chat's, and closing it would drop both with no note.
  // Closing a sub on purpose is the header menu's Close. `goUp` is the header arrow's own
  // path, so a sub whose main chat is gone goes to Jarvis instead of a "not found" pane.
  const open = state.sessions.find((s) => s.session_id === id);
  const pane = _pane;
  if (open && isSubchat(open) && pane) {
    goUp(open, { open: (mainId) => selectSession(mainId, pane) });
    return;
  }
  void closeChatWithConfirm(id, "close shortcut");
}
