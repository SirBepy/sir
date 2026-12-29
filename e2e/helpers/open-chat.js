/* global browser */
// Opens a chat without the chat heads, through the `chats-open-session` event the app itself sends when another
// window asks the Chats window to show a chat (src/boot/chats-window-messaging.ts). The e2e build is a production
// bundle, so a source module cannot be imported to call selectSession the way the view harness does.
//
// The pane carries no chat id, so the open is read from `cc_last_selected_session`, which the helper clears before
// sending. selectSession writes it (state.ts setActiveSession) and rebuilds the pane with this chat's composer in the
// same tick (active-session.ts), so once it names the chat the composer on screen is this chat's. Clearing it also
// keeps the mount the event causes from restoring the previously open chat (loadLastSelectedSession) instead.
//
// The event queues the chat and mounts the Chats view again, so it is sent again only while the chat has not been
// selected: the list may not hold a just-seeded chat yet, and the open is then dropped. A send after the select
// would mount the view once more and wipe a pane that is still loading.
// What the window shows right now, for a timeout message: a red run on a loaded PC otherwise says only that
// something never appeared, with no way to tell a slow mount from a pane that holds another chat.
export async function paneDiag() {
  return browser.execute(() => ({
    selected: localStorage.getItem("cc_last_selected_session"),
    view: document.querySelector(".view-sessions")?.getAttribute("data-mobile-pane") ?? null,
    chatsMode: document.body.classList.contains("chats-window-mode"),
    composer: !!document.querySelector("#session-pane .session-composer"),
    headerId: document.querySelector("#session-pane .session-header .title")?.getAttribute("data-chat-menu-id") ?? null,
    users: document.querySelectorAll(".msg.user").length,
    assistants: document.querySelectorAll(".msg.assistant").length,
  })).then((d) => JSON.stringify(d), (e) => `diag failed: ${e}`);
}

export async function openChat(sessionId, { timeout = 20000 } = {}) {
  const send = () => browser.execute((id) => {
    localStorage.removeItem("cc_last_selected_session");
    return window.__TAURI__.event.emit("chats-open-session", { sessionId: id, mode: "live" });
  }, sessionId);
  const state = () => browser.execute((id) => ({
    selected: localStorage.getItem("cc_last_selected_session") === id,
    composer: !!document.querySelector("#session-pane .session-composer"),
  }), sessionId);

  await send();
  let sentAt = Date.now();
  const opened = browser.waitUntil(
    async () => {
      const s = await state();
      if (s.selected && s.composer) return true;
      // Long enough for a mount's first list read, so a slow mount is not cut off by the next one.
      if (!s.selected && Date.now() - sentAt > 5000) {
        await send();
        sentAt = Date.now();
      }
      return false;
    },
    { timeout, interval: 250, timeoutMsg: `chat ${sessionId} never opened` },
  );
  await opened.catch(async (e) => {
    throw new Error(`${e.message}; pane: ${await paneDiag()}`);
  });
}
