// The chat sheet (status icon, sheet, sub split) is how every main-chat dashboard draws,
// on the desktop and on the phone; this one gate says whether a chat does.

import { isRemote } from "../../../shared/transport";
import type { DashLayout } from "./chat-view-pref";

/** Whether a chat draws the sheet's pieces: the dashboard draws its desktop layout (never a
 *  remote window) or the phone's pages, and the chat is not a sub (a sub keeps its strip and
 *  Plan-card status line, Joe 2026-12-11; the phone never pages a sub either). */
export function chatSheetOn(
  layout: DashLayout | null,
  isSub: boolean,
  remote: boolean = isRemote(),
): boolean {
  if (isSub) return false;
  return layout === "pages" || (!remote && layout === "desktop");
}
