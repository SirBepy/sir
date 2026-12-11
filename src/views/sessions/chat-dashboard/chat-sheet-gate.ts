// The desktop chat sheet (status icon, sheet, sub split) is how every desktop chat
// in Dashboard view draws; this one gate says whether a chat does.

import { isRemote } from "../../../shared/transport";
import type { DashLayout } from "./chat-view-pref";

/** Whether a chat draws the sheet's pieces: this is the desktop app (never a remote
 *  window or the phone), the dashboard draws its desktop layout, and the chat is not
 *  a sub (a sub keeps its strip and Plan-card status line, Joe 2026-12-11). */
export function chatSheetOn(
  layout: DashLayout | null,
  isSub: boolean,
  remote: boolean = isRemote(),
): boolean {
  return !remote && layout === "desktop" && !isSub;
}
