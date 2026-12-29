// Composer half of active-session-mount.ts (ai_todo 485): mountComposer plus
// its sendBundle closure, held-messages, and scheduled-chip wiring. Pure
// move, no behavior change.

import { invoke } from "../../shared/ipc";
import { hasSendInFlight } from "../../shared/send-lane";
import { sessionEvents } from "../../shared/chat/event-store";
import { Composer } from "../../shared/chat/composer";
import { HeldMessages } from "../../shared/chat/held-messages";
import { ScheduledChip } from "../../shared/chat/scheduled-chip";
import { formatFireAt, formatRecurrenceBadge } from "../../shared/chat/schedule-picker";
import { blocksToText } from "../../shared/chat/content-blocks";
import { showToast } from "../../shared/toast";
import type { ChatEvent, ContentBlock, Instance, ScheduledItem, ScheduledKind } from "../../types/ipc.generated";
import { state } from "./state";
import { saveScheduledEdit } from "./scheduled-edit-save";
import { api } from "../../shared/api";
import { isCurrentSessionBusy, isSessionBusyFor, updateThinkingBar } from "./session-thinking-bar";
import { isBlocked, formatClockLabel, capitalize, getCachedAccount } from "../../shared/chat/rate-limit-banner";
import { isIdleFrozen } from "./sessions-helpers";
import { isSubchat, loadHiddenSessions, saveHiddenSessions } from "./sessions-helpers";
import { inPutAwayFamily } from "./put-away";
import { syncChats } from "./sidebar";
import { sendWithFailureRecovery } from "./send-with-failure-recovery";
import { refreshNextChips } from "./next-chip-strip";
import { isTouchPhone } from "../../shared/mobile-viewport";
import { pageProjectFor, withMentionTags, withProjectTag } from "./project-page";
import { projectChoices } from "./project-main-chats";

/** The Jarvis chat's idle message box text. */
export const JARVIS_PLACEHOLDER = "Tell Jarvis what to do, any project";

/** Attach the composer + held-messages controller, including the `sendBundle`
 * closure both use to actually send to the daemon. */
export function mountComposer(
  pane: HTMLElement,
  sess: Instance,
  sessionId: string,
  readOnly: boolean,
): void {
  const composerEl = pane.querySelector<HTMLElement>(".session-composer");
  if (!composerEl) return;

  // The real send-to-daemon path. Shared by the composer and the held-messages
  // controller. Unfreezes first if still frozen at call time - background
  // auto-flush (sidebar.ts) only reaches here once already unfrozen, so this
  // only fires for an explicit "send now" click.
  const sendBundle = async (typed: ContentBlock[]): Promise<void> => {
    // On a project's page the message is about that project (project-page.ts).
    // "@name" picked in Jarvis's box tags the project too, so a message that names another project goes there.
    const isJarvis = !!(state.sessions.find((s) => s.session_id === sessionId) ?? sess).jarvis;
    const blocks = withMentionTags(withProjectTag(typed, sessionId), isJarvis ? projectChoices() : [], pageProjectFor(sessionId)?.path ?? null);
    const inst = state.sessions.find((s) => s.session_id === sessionId);
    if (inst?.frozen) {
      try {
        await invoke<void>("unfreeze_session", { sessionId, skipContinue: true });
      } catch (err) {
        console.error("[sessions] unfreeze_session failed", err);
        showToast(`Failed to unfreeze: ${err}`);
        throw err;
      }
    }

    // Messaging a hidden chat brings it back into the stack (docs/chat-heads-design.md, Hide stays).
    const hidden = loadHiddenSessions();
    if (hidden.delete(sessionId)) {
      saveHiddenSessions(hidden);
      syncChats();
    }

    // Optimistically push the user's message via the store; claude -p
    // doesn't echo it back via stream-json. Cache stays consistent.
    const optimisticEvent = {
      type: "user_message",
      content: blocks,
      timestamp: BigInt(Date.now()),
    } as ChatEvent;
    sessionEvents.pushSynthetic(sessionId, optimisticEvent);

    // The daemon owns the close lifecycle: it sets Instance.closing itself when a
    // main chat's close is held for its subs (broadcast via instances_changed, read
    // by the sidebar) and tears the session down (mark_ended + kill process) on an
    // explicit signal. The frontend does not watch this turn for it.
    const cwd = String(sess.cwd ?? ".");

    await sendWithFailureRecovery(sessionId, cwd, blocks, optimisticEvent);
  };

  state.composer?.destroy();
  const composer = new Composer(composerEl, {
    projectDir: sess.cwd ?? null,
    getAccountId: () => state.sessions.find((s) => s.session_id === sessionId)?.account_id ?? sess.account_id ?? null,
    getRenderer: () => state.renderer,
    onSend: sendBundle,
    readOnlyReason: () => (inPutAwayFamily(sess, state.sessions) ? "Put away - read-only until it is reopened" : null),
    // Jarvis takes work for every project, so its box says so (docs/design/jarvis-home/ picture 1).
    // "@" lists projects in Jarvis's box (empty elsewhere, where "@" stays on files).
    atProjects: () => ((state.sessions.find((s) => s.session_id === sessionId) ?? sess).jarvis ? projectChoices() : []),
    idlePlaceholder: () => {
      const page = pageProjectFor(sessionId);
      if (page) return `Tell Jarvis what to do in ${page.name}`;
      return (state.sessions.find((s) => s.session_id === sessionId) ?? sess).jarvis ? JARVIS_PLACEHOLDER : null;
    },
    // While busy, Enter stages instead of sends; when not busy but a held set
    // exists, a normal send bundles it with the draft as one message.
    isBusy: () => isCurrentSessionBusy(),
    isSendPending: () => hasSendInFlight(sessionId),
    isBlocked: () => {
      const inst = state.sessions.find((s) => s.session_id === sessionId);
      if (!inst || !isBlocked(inst)) return null;
      const resetsAtMs = Number(inst.rate_limited_resets_at) * 1000;
      const delayedMs = resetsAtMs + 60_000;
      const accLabel = capitalize(getCachedAccount(inst.account_id)?.label ?? "This account");
      return {
        resetsAtIso: new Date(delayedMs).toISOString(),
        resetsAtLabel: formatClockLabel(delayedMs),
        placeholder: `${accLabel} is out of usage until ${formatClockLabel(resetsAtMs)}. Your message will be sent when it resets.`,
      };
    },
    isFrozen: () => {
      const inst = state.sessions.find((s) => s.session_id === sessionId);
      // An idle freeze is invisible: the send wakes the chat, no choice card.
      return !!inst?.frozen && !isIdleFrozen(inst);
    },
    isOffline: () => {
      const inst = state.sessions.find((s) => s.session_id === sessionId);
      return inst?.machine && inst.machine.online === false ? inst.machine.label : null;
    },
    onStage: (blocks) => state.heldMessages?.stage(blocks) ?? false,
    hasHeld: () => !!state.heldMessages?.hasItemsForActive(),
    popLastHeld: () => state.heldMessages?.popLastForActive() ?? null,
    flushHeldWithDraft: (draftBlocks) => state.heldMessages?.flushHeldWithDraft(draftBlocks) ?? false,
    sendQueuedNow: () => { void state.heldMessages?.sendNow(); },
    onDraftActivity: () => {
      state.heldMessages?.notifyDraftActivity();
      refreshNextChips(pane);
    },
    onAttachmentsChange: () => refreshNextChips(pane),
    getNextTokenReset: async () => {
      if (!sess.account_id) return null;
      const map = await api.getUsageMap();
      const resetsAt = map[sess.account_id]?.session_resets_at;
      return resetsAt ? new Date(new Date(resetsAt).getTime() + 60_000) : null;
    },
    onSchedule: async (blocks, fireAtUtcIso, recurrence) => {
      const prompt = blocksToText(blocks);
      if (!prompt.trim()) return;
      const kind: ScheduledKind = { type: "message", session_id: sess.session_id, cwd: String(sess.cwd ?? ".") };
      // Awaited and rethrown: the composer already cleared the draft and only
      // a rejection from here puts the text back (and keeps it from announcing
      // a schedule that never happened).
      try {
        const item = await invoke<ScheduledItem>("schedule_create", { kind, prompt, fireAt: fireAtUtcIso, recurrence });
        showToast(`Scheduled for ${formatFireAt(item.fire_at)}`);
        void state.scheduledChip?.refresh();
      } catch (err) {
        console.error("[sessions] schedule_create failed", err);
        showToast(`Failed to schedule: ${err}`);
        throw err;
      }
    },
  });
  state.composer = composer;
  composer.setSessionId(sessionId, { readOnly });

  state.scheduledChip?.destroy();
  const scheduledChipSlot = pane.querySelector<HTMLElement>(".scheduled-chip-slot");
  state.scheduledChip = scheduledChipSlot
    ? new ScheduledChip({
        root: scheduledChipSlot,
        sessionId,
        // Pencil-edit: the prompt goes into the composer in edit mode; the item
        // stays scheduled until Send re-saves it (same time and repeat) or the
        // edit is cancelled.
        onEdit: (item) =>
          composer.beginScheduledEdit(item.prompt, {
            label: `${formatFireAt(item.fire_at)}${item.recurrence ? `, ${formatRecurrenceBadge(item.recurrence)}` : ""}`,
            onSave: async (blocks) => {
              await saveScheduledEdit(item, blocks);
              void state.scheduledChip?.refresh();
            },
          }),
      })
    : null;
  // Held-messages controller is a singleton (its per-session set survives
  // session switches); re-attach it to this freshly-mounted pane + session.
  if (!state.heldMessages) state.heldMessages = new HeldMessages();
  const thinkingBar = pane.querySelector<HTMLElement>(".session-thinking");
  const chipSlot = pane.querySelector<HTMLElement>(".composer-send-wrap .held-chip-slot");
  if (thinkingBar && chipSlot) {
    state.heldMessages.attach({
      sessionId,
      chipSlot,
      anchor: thinkingBar,
      send: sendBundle,
      interrupt: (opts) => invoke<boolean>("cancel_turn", { sessionId, ...opts }),
      // A draft that answers a sub's row goes to that sub: bundling it into this chat's held messages would send it here.
      getDraftBlocks: () => (composer.hasSubReply() ? [] : composer.getDraftBlocks()),
      isDraftEmpty: () => composer.isDraftEmpty() || composer.hasSubReply(),
      isComposing: () => composer.isComposing(),
      clearComposer: (refreshStrip, parked) => composer.clearComposer(refreshStrip, parked),
      focusComposer: () => composer.focus(),
      // This chat's own turn: the selection moves to the next chat before its pane mounts.
      getIsBusy: () => isSessionBusyFor(sessionId),
      pcSendsToo: () => state.sessions.some((s) => s.session_id === sessionId && isSubchat(s)),
      onChange: () => updateThinkingBar(),
    });
    // Switching back to a chat that already finished while it wasn't
    // selected shouldn't require an unrelated instances-changed event to
    // notice the held set is flushable — check right away.
    if (!isCurrentSessionBusy() && state.heldMessages.hasItemsForActive()) {
      const freshSess = state.sessions.find((s) => s.session_id === sessionId);
      const isQuestion = freshSess?.awaiting === "question";
      state.heldMessages.onCompletion(sessionId, isQuestion);
    }
  }
  updateThinkingBar();

  // Opening a chat should leave you able to paste, not just type: the
  // type-anywhere relay covers keystrokes, but a real focus is what makes
  // Ctrl+V, drag-drop and the caret land where you expect. Last, so nothing
  // wired above takes the focus back. Not on a phone: Android WebView then
  // connects the keyboard as a raw key stream (no voice, swipe or
  // suggestions) and a tap on the already-focused box never reconnects it.
  if (!readOnly && !isTouchPhone()) composer.focus();
}
