// The chat sheet (status icon, sheet, sub split) is how every dashboard draws, a sub's own included
// (Joe, 2026-12-31, pc-2054: "the icon in the input field that lets me see the chat"), on the desktop and on the
// phone; this one gate says whether a chat does.

import { isRemote } from "../../../shared/transport";
import type { DashLayout } from "./chat-view-pref";

/** Whether a chat draws the sheet's pieces: the dashboard draws its desktop layout (never a remote window) or the phone's
 *  pages. A sub is no exception any more: its dashboard has no chat on it, so the icon in its message box is how the chat opens. */
export function chatSheetOn(
  layout: DashLayout | null,
  remote: boolean = isRemote(),
): boolean {
  return layout === "pages" || (!remote && layout === "desktop");
}
