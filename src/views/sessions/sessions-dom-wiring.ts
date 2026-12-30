// DOM/UI wiring half of sessions-wiring.ts (ai_todo 463): click handlers,
// keyboard shortcuts, and document-level custom events. Event-transport
// wiring (daemon/instances listeners) stays in sessions-wiring.ts.

import { invoke } from "../../shared/ipc";
import * as shortcuts from "../../shared/shortcuts";
import { isRemote } from "../../shared/transport";
import { toggleChatView } from "./chat-dashboard/chat-view-pref";
import { mountPreviewTab, type PreviewController } from "./preview-panel";
import { mountFabDial } from "./fab-dial";
import { enterCodeMode } from "./code-mode/entry";
import { initHeaderMerge } from "./mobile-header-merge";
import { startNewSession, launchNewSession, discardDraft } from "./pending-flow";
// Registers the opener behind every [data-chat-menu-id] right-click (shared/chat/chat-menu-target.ts).
import "./chat-menu-open";
import { state, setActiveSession, clearLastSelectedSession } from "./state";
import { updateThinkingBar } from "./session-thinking-bar";
import { paneEmptyStateHtml } from "./sessions-helpers";
import { syncChats, refreshSessions } from "./sidebar";
import { initWhenDone, subscribeWhenDone } from "./when-done";
import { mountWhenDoneChip } from "./when-done-chip";
import { refreshMoreSheetIndicator, toggleMoreSheet } from "./more-sheet/more-sheet";
import { wireComposerPull } from "./more-sheet/composer-pull";
import { closeFocusedChat, openFocusedChatDashboard } from "./session-controls";
import { confirmPutAway } from "./close-chat";
import { registerOverlayBack } from "../../shared/back-button";
import { getActiveView } from "../../shared/navigation";
import { selectSession } from "./active-session";
import { goUp, leaveDraftForJarvis } from "./subchat-view";
import { leaveDashboardPage } from "./project-dashboard/dashboard-page";

function discardStuckPending(pane: HTMLElement): void {
  const pending = state.pendingNewSession;
  if (!pending) return;
  // No confirm() guard: native confirm routes through the dialog plugin, which
  // is blocked by the ACL in this window. The X is already explicit intent.
  void (async () => {
    // Except a draft that already became its project's main chat: that close is a put-away, which asks.
    if (pending.realId && !(await confirmPutAway(pending.realId))) return;
    const target = pending.realId ?? pending.placeholderId;
    try { await invoke<void>("cancel_turn", { sessionId: target }); } catch { /* best-effort */ }
    if (pending.realId) {
      try { await invoke<void>("clear_session", { sessionId: pending.realId, via: "stuck draft" }); } catch { /* best-effort */ }
    }
    discardDraft(pane);
    updateThinkingBar();
  })();
}

/** The chat pane's panels: Todos / Drafts / Backlog / Preview, in a split beside
 * the chat on desktop and a full-screen cover on the phone (fab-dial.ts).
 * Preview's controller is what the rest of the view drives Preview through. Owns its own host element
 * because active-session.ts rewrites the pane's innerHTML on every switch. */
export function wirePreviewPanel(root: HTMLElement, pane: HTMLElement): PreviewController | null {
  state.fabDial = mountFabDial(pane, {
    mountPreview: mountPreviewTab,
    onCode: () => void enterCodeMode(),
  });
  const previewController = state.fabDial.previewController();
  state.previewController = previewController;
  state.fabDial.setSessionScope(state.selectedId, null);
  initHeaderMerge(root);
  state.launchNewChatCallback = (project, config) => { void launchNewSession(pane, project, config); };
  // Test seam (ai_todo 402): create a draft directly, skipping pickProject and
  // the model modal, so the view-harness can drive discardDraft's scheduled-
  // item cancellation without simulating the whole new-chat UI chain.
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__launchDraftForTest = state.launchNewChatCallback;
  }
  return previewController;
}

/** Wires the two ways into the phone's bottom sheet (⋮ and a swipe up from the
 * message box) and the sleep/shutdown-when-done subscription behind ⋮'s
 * indicator dot. Returns a dispose function for all three. */
export async function wireOverflowMenu(root: HTMLElement): Promise<() => void> {
  const viewMoreBtn = root.querySelector<HTMLButtonElement>("#viewMoreBtn");
  // The button only exists on the phone (template.ts): the desktop opens the
  // command palette with Ctrl+Shift+P, and the phone has no keyboard.
  const onViewMoreClick = (e: MouseEvent) => {
    e.stopPropagation();
    toggleMoreSheet();
  };
  viewMoreBtn?.addEventListener("click", onViewMoreClick);
  const pane = root.querySelector<HTMLElement>("#session-pane");
  const unwirePull = viewMoreBtn && pane ? wireComposerPull(pane) : null;

  // Hydrate + subscribe to the global sleep/shutdown-when-done protocol state.
  // The subscriber refreshes the more-button indicator dot.
  const unlistenWhenDone = await initWhenDone();
  const unsubWhenDone = subscribeWhenDone(() => {
    refreshMoreSheetIndicator();
  });
  refreshMoreSheetIndicator();
  const disposeChip = mountWhenDoneChip(root);

  return () => {
    viewMoreBtn?.removeEventListener("click", onViewMoreClick);
    unwirePull?.();
    disposeChip();
    unsubWhenDone();
    unlistenWhenDone();
  };
}

/** Registers the chats-view keyboard shortcuts (close-chat, the project page, model and effort,
 * the chat view switch). Returns a dispose function that unregisters everything. Ctrl+Shift+1-9
 * (new chat from a favourite project slot) and the favourites strip shown while Ctrl+Shift is held
 * live in boot.ts instead, since they must work even when this view isn't mounted. */
// Haiku, Sonnet, Opus, Fable: shortcuts.ts declares set-model-1..4.
const MODEL_SLOTS = 4;

export function wireKeyboardShortcuts(): () => void {
  shortcuts.register("close-chat", closeFocusedChat);
  shortcuts.register("project-dashboard", openFocusedChatDashboard);
  // Draft and live chat alike: the open pane's statusbar owns both values.
  for (let i = 0; i < MODEL_SLOTS; i++) {
    shortcuts.register(`set-model-${i + 1}`, () => state.statusbar?.pickModelSlot(i));
  }
  shortcuts.register("effort-up", () => state.statusbar?.stepEffort(1));
  shortcuts.register("effort-down", () => state.statusbar?.stepEffort(-1));
  // The phone always draws Messages, so a switch there would only flip the desktop's setting.
  const desktop = !isRemote();
  if (desktop) {
    shortcuts.register("toggle-chat-view", () => toggleChatView().catch((err) => console.error("[chat-view] saving the chat view failed", err)));
  }

  return () => {
    shortcuts.unregister("close-chat");
    shortcuts.unregister("project-dashboard");
    for (let i = 1; i <= MODEL_SLOTS; i++) shortcuts.unregister(`set-model-${i}`);
    shortcuts.unregister("effort-up");
    shortcuts.unregister("effort-down");
    if (desktop) shortcuts.unregister("toggle-chat-view");
  };
}

/** The phone's back button on an open chat steps a level up, as the header's arrow does: a sub to
 * its main chat, any other chat to Jarvis (subchat-view.ts goUp). On Jarvis, or with another screen
 * up (they stay mounted), it falls through to the app's own back (back-button.ts). Registered at
 * mount, so every sheet or card opened later still closes first. */
export function wireChatBack(pane: HTMLElement): () => void {
  return registerOverlayBack(() => {
    if (getActiveView() !== "sessions") return false;
    if (document.querySelector(".view-sessions")?.getAttribute("data-mobile-pane") !== "chat") return false;
    // A project's page holds no selected chat (it dismounts the pane), so only its own state says it is up;
    // back leaves it as the page's on-screen arrow does.
    if (state.dashboardOpen) {
      leaveDashboardPage(true);
      return true;
    }
    // A draft is in no chat list yet, so it has no instance to step up from, but its arrow goes to Jarvis too.
    if (state.pendingNewSession && state.pendingNewSession.placeholderId === state.selectedId) {
      leaveDraftForJarvis();
      return true;
    }
    const sess = state.sessions.find((s) => s.session_id === state.selectedId);
    return !!sess && goUp(sess, { open: (id) => selectSession(id, pane) });
  });
}

/** Wires the hidden +New button (the end-to-end helper's way to start a chat). No dispose function
 * needed: the next mount's `render(template(), root)` discards the node wholesale. */
export function wireStaticListeners(pane: HTMLElement, newBtn: HTMLButtonElement | null): void {
  if (!newBtn) return;
  newBtn.disabled = false;
  newBtn.title = "New session";
  newBtn.addEventListener("click", () => void startNewSession(pane));
}

/** Subscribes the three document-level custom events the rest of the app
 * dispatches at this pane (session-closed from elsewhere, sort-preference
 * change from Settings, "delete draft" from the view-more menu). Returns a
 * dispose function that removes all three. */
export function wireDocumentListeners(pane: HTMLElement, myMount: number): () => void {
  const onSessionClosed = (e: Event) => {
    if (state.mountId !== myMount) return;
    const { sessionId } = (e as CustomEvent<{ sessionId: string }>).detail;
    if (state.selectedId !== sessionId) return;
    if (state.renderer) state.renderer.detach();
    state.renderer = null;
    state.composer?.destroy();
    state.composer = null;
    setActiveSession(null);
    // Explicit close: forget the persisted chat so a restart doesn't re-open it.
    clearLastSelectedSession();
    pane.innerHTML = paneEmptyStateHtml(state.daemonConnected, state.daemonSetupStalled);
    // Optimistic removal: drop the row immediately without waiting for
    // instances-changed from the daemon (which takes a few seconds).
    state.sessions = state.sessions.filter(s => s.session_id !== sessionId);
    syncChats();
    // Backstop: by the time clear_session resolved (performClose awaits it),
    // the daemon's cached_instances already excludes this session - re-pull
    // from that source of truth too, so the row can't survive the optimistic
    // removal above if anything (a stale concurrent render, a missed filter)
    // undid it.
    void refreshSessions().then(() => {
      if (state.mountId !== myMount) return;
      syncChats();
    });
  };
  document.addEventListener("cc:session-closed", onSessionClosed);

  // The phone sheet dispatches this when a draft's "Delete draft" is tapped.
  const onDiscardPendingDraft = () => {
    if (state.mountId !== myMount) return;
    if (state.pendingNewSession?.firstMessageSent) discardStuckPending(pane);
    else { discardDraft(pane); updateThinkingBar(); }
  };
  document.addEventListener("discard-pending-draft", onDiscardPendingDraft);

  return () => {
    document.removeEventListener("cc:session-closed", onSessionClosed);
    document.removeEventListener("discard-pending-draft", onDiscardPendingDraft);
  };
}
