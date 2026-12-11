// The desktop chat sheet (status icon, sheet, sub split) is behind one switch
// while it is built round by round: off by default, stored in settings.json's
// extra map like `chatView`, so it needs no Rust field. Round 7 turns it on for
// good and deletes this file.

import { getSettings } from "../../../shared/state";
import { updateSettings } from "../../../shared/settings-update";
import { isRemote } from "../../../shared/transport";
import { CHAT_VIEW_CHANGED, type DashLayout } from "./chat-view-pref";

export const CHAT_SHEET_KEY = "chatSheet";

export function readChatSheet(settings: Record<string, unknown>): boolean {
  return settings[CHAT_SHEET_KEY] === true;
}

/** Saves the switch and redraws the open chat in place (the same event the chat view fires). */
export function saveChatSheet(on: boolean): Promise<void> {
  return updateSettings((fresh) => ({ ...fresh, [CHAT_SHEET_KEY]: on }))
    .then(() => { document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)); });
}

/** Whether a chat draws the sheet's pieces: the setting is on, this is the desktop
 *  app (never a remote window or the phone), the dashboard draws its desktop
 *  layout, and the chat is not a sub (a sub keeps today's layout, Joe 2026-12-11).
 *  Later rounds reuse this one gate. */
export function chatSheetOn(
  layout: DashLayout | null,
  isSub: boolean,
  settings: Record<string, unknown> = getSettings(),
  remote: boolean = isRemote(),
): boolean {
  return readChatSheet(settings) && !remote && layout === "desktop" && !isSub;
}
