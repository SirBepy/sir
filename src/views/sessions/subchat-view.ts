// Reading a hidden sub in the main chat's window, and the way out of it.
//
// A sub opened in place is the ordinary chat view of a row the sidebar hides: the
// same pane, renderer, composer and statusbar, selected by its own session id.
// Only the header differs (a back arrow and a line saying whose sub it is; "Pin to
// sidemenu" is a chat-menu item, chat-menu-items.ts), and everything that asks "which chat's window is this" goes
// through `windowIdOf`, so the sidebar marks the main chat and the prompt gate
// shows the main chat's cards. Whether a pane is a sub's is read from the
// instance's `subchat_of` each time, never kept as view state, so a reload, the
// phone and a restored selection all land in the right shape on their own.

import { invoke } from "../../shared/ipc";
import { getTransport } from "../../shared/transport";
import { showToast } from "../../shared/toast";
import type { Instance } from "../../types/ipc.generated";
import { tierLabel } from "../../shared/model-name";
import { markChatMenu } from "../../shared/chat/chat-menu-target";
import { isElNearBottom } from "../../shared/chat/chat-scroll";
import { state, windowIdOf } from "./state";
import { hydrateProjectTechIcons, renderGroupFace } from "../../shared/projects";
import { isSubchat, projectName, sessionSubtitle } from "./sessions-helpers";
import { groupOfMainChat } from "./project-main-chats";
import { inPutAwayFamily } from "./put-away";
import { projectFaceHtml, type SessionHeader } from "./session-header";
import { SubListButton } from "./sub-list";
import { refreshSessions, syncChats } from "./sidebar";

/** What the chrome needs from the pane that owns it, so this file never imports
 *  `selectSession` (it imports this file). */
export interface SubchatNav {
  /** Open this chat in the pane. */
  open(sessionId: string): Promise<void>;
  /** Open it again even though it is the selected one (its header must change). */
  reopen(sessionId: string): Promise<void>;
}

let list: SubListButton | null = null;

/** Where the main chat's transcript was scrolled to when a sub was opened over
 *  it. Going back restores it: a retained pane re-pins to the bottom on a
 *  reselect, which is right for a chat switch but not for "back". */
let mainScroll: { mainId: string; top: number; pinned: boolean } | null = null;

function messagesEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#session-pane .session-messages");
}

function rememberMainScroll(mainId: string): void {
  const el = messagesEl();
  if (!el || state.selectedId !== mainId) return;
  mainScroll = {
    mainId,
    top: el.scrollTop,
    pinned: isElNearBottom(el),
  };
}

function restoreMainScroll(mainId: string): void {
  const memo = mainScroll;
  mainScroll = null;
  if (!memo || memo.mainId !== mainId || memo.pinned) return;
  const el = messagesEl();
  if (!el) return;
  el.scrollTop = memo.top;
  // The pane's own re-pin runs on a frame after the swap; set it again after that.
  requestAnimationFrame(() => { el.scrollTop = memo.top; });
}

/** "Subchat of Auth refactor, Sonnet high, finished, can continue". The tier is
 *  the sub's current one, so it follows a change made from the model picker. */
export function subMetaText(sub: Instance, main: Instance | undefined): string {
  const parts = [`Subchat of ${main ? sessionSubtitle(main) : "its main chat"}`];
  const tier = tierLabel(sub.model, sub.effort);
  if (tier) parts.push(tier);
  if (sub.closing) parts.push("closing");
  else if (sub.subchat_finished) parts.push("finished, can continue");
  else if (sub.progress?.waiting_for) parts.push(sub.progress.waiting_for);
  else if (sub.progress?.declared_wait && !sub.busy) parts.push(`waiting for ${sub.progress.declared_wait}`);
  return parts.join(", ");
}

function iconButton(className: string, icon: string, label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = `<i class="ph ${icon}"></i>`;
  return b;
}

/** Opens `subId` over the main chat that is on screen. */
function openSub(mainId: string, subId: string, nav: SubchatNav): void {
  rememberMainScroll(mainId);
  void nav.open(subId);
}

/** Leaves a sub's view for its main chat. Closes nothing: the sub keeps running or
 *  stays finished, and the main chat's scroll is where Joe left it. */
export async function backToMain(sub: Instance, nav: Pick<SubchatNav, "open">): Promise<void> {
  const mainId = sub.subchat_of;
  if (!mainId) return;
  await nav.open(mainId);
  restoreMainScroll(mainId);
}

/** One level up from `sess`, for the header's back arrow and the phone's back button: a sub goes
 *  to its main chat, every other chat to Jarvis, and Jarvis is the top (Joe, 2026-12-25: one
 *  arrow a level up, never a breadcrumb). A sub whose main chat is not in the list goes to
 *  Jarvis too: opening a missing id draws a "not found" pane with no way back out. */
export function upTarget(sess: Instance): "main" | "jarvis" | null {
  if (sess.jarvis) return null;
  if (!isSubchat(sess)) return "jarvis";
  return state.sessions.some((s) => s.session_id === sess.subchat_of) ? "main" : "jarvis";
}

/** Goes one level up from `sess`; false when there is none (Jarvis). Jarvis's opener is
 *  imported on use: open-jarvis.ts reaches back into this file through session-controls.ts. */
export function goUp(sess: Instance, nav: Pick<SubchatNav, "open">): boolean {
  const target = upTarget(sess);
  if (target === "main") void backToMain(sess, nav);
  else if (target === "jarvis") {
    void import("./open-jarvis").then((m) => m.openJarvis())
      .catch((err) => console.error("[subchats] opening Jarvis failed", err));
  }
  return target !== null;
}

/** Pins `subId` to the sidemenu, or takes the pin off. A pin only adds a sidebar
 *  shortcut: the sub keeps its main chat, its cards and its place in the list
 *  (Joe: "if it was spawned as a subchat, its forever a subchat"), so unlike the
 *  old Move to sidebar nothing about the pane or its parked cards changes. */
export async function setSubPinned(subId: string, pinned: boolean): Promise<void> {
  try {
    await invoke<void>("set_sub_pinned", { sessionId: subId, pinned });
  } catch (err) {
    console.error("[subchats] set_sub_pinned failed", err);
    showToast(`Could not ${pinned ? "pin" : "unpin"} it: ${err}`);
    return;
  }
  await refreshSessions();
  syncChats();
  list?.update(state.sessions);
}

/** The header dressed last: the one under the pane, which follows its chat in place. */
let dressed: SessionHeader | null = null;

/** The header's one back arrow, a level up from `sess`. */
function prependBack(header: SessionHeader, label: string, sess: Instance, nav: SubchatNav): void {
  const back = iconButton("icon-btn sub-back-btn", "ph-arrow-left", label);
  back.addEventListener("click", () => { goUp(sess, nav); });
  header.leadSlot.prepend(back);
}

/** A new-chat draft's header lead: the arrow back to Jarvis every live chat but Jarvis has. A draft is not in
 *  the chat list yet, so `goUp` has no instance to step from; the arrow opens Jarvis directly. */
export function decorateDraftHeader(header: SessionHeader): void {
  const back = iconButton("icon-btn sub-back-btn", "ph-arrow-left", "Back to Jarvis");
  back.dataset.draftBack = "1";
  back.addEventListener("click", leaveDraftForJarvis);
  header.leadSlot.prepend(back);
}

/** The draft's arrow and the phone's back button: open Jarvis, which parks the draft as picking any other chat does. */
export function leaveDraftForJarvis(): void {
  void import("./open-jarvis").then((m) => m.openJarvis())
    .catch((err) => console.error("[subchats] opening Jarvis failed", err));
}

/** A promoted draft is dressed as a live chat, which brings its own arrow: the draft's goes first. */
export function undecorateDraftHeader(header: SessionHeader): void {
  header.leadSlot.querySelector("[data-draft-back]")?.remove();
}

/** A sub's back control: the arrow and the face of the project it goes back to, in one pill
 *  (Joe, 2026-12-30: "2: Arrow + project face pill"; Jarvis is never drawn as a crumb). Back stays one
 *  step: to the project's main chat. */
function prependBackPill(header: SessionHeader, label: string, sub: Instance, main: Instance, nav: SubchatNav): void {
  const group = groupOfMainChat(main, state.sessions);
  const machineId = main.machine?.id ?? null;
  const cwd = main.cwd ? String(main.cwd) : null;
  const face = group
    ? renderGroupFace({ path: cwd }, { machineId, className: "is-group" })
    : projectFaceHtml(cwd, projectName(main), machineId);
  const back = document.createElement("button");
  back.type = "button";
  back.className = "sub-back-btn sub-back-pill";
  back.title = label;
  back.setAttribute("aria-label", label);
  back.innerHTML = `<i class="ph ph-arrow-left"></i><span class="session-header-project-face" aria-hidden="true">${face}</span>`;
  back.addEventListener("click", () => { goUp(sub, nav); });
  header.leadSlot.prepend(back);
  // The face fills in its own icon (else the monogram) once it is in the page, like the main chat's header face.
  void hydrateProjectTechIcons(back);
}

/** Dresses the header being built for `sess`: a sub gets its back arrow and
 *  whose-sub line; any other chat but Jarvis gets an arrow back to Jarvis, and
 *  the sub count, which stays hidden until the chat has a sub. Called once per `selectSession`. */
export function decorateSubchatHeader(header: SessionHeader, sess: Instance, nav: SubchatNav): void {
  list?.destroy();
  list = null;
  dressed = header;
  header.el.dataset.subOf = sess.subchat_of ?? "";
  // The open chat's own avatar and title open its menu, like its sidebar row does.
  for (const el of header.el.querySelectorAll(".session-header-avatar-wrap, .title")) markChatMenu(el, sess.session_id);

  if (!isSubchat(sess)) {
    // Every chat but Jarvis leads with the way home: the chat heads that used to be it are gone.
    if (upTarget(sess) === "jarvis") prependBack(header, "Back to Jarvis", sess, nav);
    list = new SubListButton(
      header.trailSlot,
      sess.session_id,
      {
        open: (subId) => openSub(sess.session_id, subId, nav),
        popOut: (subId) => {
          invoke<void>("detach_window", { sessionId: subId }).catch((err) => {
            console.error("[subchats] detach_window failed", err);
            showToast(`Could not open it in a new window: ${err}`);
          });
        },
      },
      () => state.sessions,
    );
    list.update(state.sessions);
    return;
  }

  const main = state.sessions.find((s) => s.session_id === sess.subchat_of);
  header.el.classList.add("is-sub-view");
  header.onProjectClick = null;
  header.setMeta(subMetaText(sess, main));

  if (main) prependBackPill(header, `Back to ${sessionSubtitle(main)}`, sess, main, nav);
  else prependBack(header, "Back to Jarvis", sess, nav);

  // "Pin to sidemenu" is in the chat menu (chat-menu-items.ts), not a header button:
  // Joe once clicked the old Move to sidebar by accident and it is not a move he makes often.
}

/** Follows an instances update for the chat on screen. "rebuild" means its role
 *  changed under the pane (a sub moved to the sidebar), so the header must be
 *  built again; otherwise the count or the whose-sub line is refreshed in place. */
export function syncSubchatChrome(sess: Instance): "ok" | "rebuild" {
  const header = document.querySelector<HTMLElement>(".session-pane .session-header");
  if (!header) return "ok";
  if ((header.dataset.subOf ?? "") !== (sess.subchat_of ?? "")) return "rebuild";
  // Put away or reopened under the pane: the composer and banner are built per mount (active-session.ts).
  if ((header.dataset.putAway ?? "") !== (inPutAwayFamily(sess, state.sessions) ? "1" : "")) return "rebuild";
  if (isSubchat(sess)) {
    const main = state.sessions.find((s) => s.session_id === sess.subchat_of);
    const meta = header.querySelector<HTMLElement>(".meta-proj");
    if (meta) meta.textContent = subMetaText(sess, main);
  } else {
    if (dressed?.el === header) dressed.syncPlace(sess);
    // Only the button built for THIS chat: the module keeps one, and a header that was
    // never dressed (a draft promoted in place) must not be fed another chat's count.
    if (list?.belongsTo(sess.session_id)) list.update(state.sessions);
  }
  return "ok";
}

/** The main chat to fall back to when the sub on screen is gone (ended, or its
 *  row left the list), so the pane is never an empty state under a chat that
 *  still exists. Read BEFORE the refresh that drops the row. */
export function viewedSubsMainId(): string | null {
  const sub = state.sessions.find((s) => s.session_id === state.selectedId);
  return sub?.subchat_of ?? null;
}

/** Listens for the daemon's "open this" requests from its cards. Only the window
 *  that is showing `display_session_id` acts, so a second window stays still. */
export async function installSubchatRequestListeners(nav: SubchatNav): Promise<() => void> {
  const transport = getTransport();
  const inThisWindow = (displayId: unknown): boolean =>
    typeof displayId === "string" && windowIdOf(state.selectedId) === displayId;
  const offOpen = await transport.listen<{ display_session_id?: string; sub_id?: string }>(
    "subchat-open-requested",
    (p) => {
      if (!p?.sub_id || !inThisWindow(p.display_session_id) || state.selectedId === p.sub_id) return;
      openSub(p.display_session_id!, p.sub_id, nav);
    },
  );
  return () => {
    offOpen();
  };
}
