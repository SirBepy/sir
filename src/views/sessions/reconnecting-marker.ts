// The quiet "Reconnecting" line above the composer of a chat whose turn ended on a
// network error and that the daemon is about to resend by itself (`daemon/net_retry`,
// `Instance.reconnecting`). No button and no Feed card: there is nothing for Joe to
// do, and the line goes the moment the retry streams or the tries run out (the one
// card for that case is the daemon's own).

import type { Instance } from "../../types/ipc.generated";
import "./reconnecting-marker.css";

export function needsReconnectingMarker(sess: Instance | undefined): boolean {
  return !!sess && sess.reconnecting === true && !sess.ended_at && !sess.machine;
}

export function reconnectingMarkerHtml(): string {
  return `<div class="reconnecting-marker" role="status"><i class="ph ph-wifi-slash rc-icon"></i><span>Reconnecting, trying again on its own</span></div>`;
}

/** Paint or clear the marker in `slot`. Repaints only when the markup would differ. */
export function syncReconnectingMarker(slot: HTMLElement, sess: Instance | undefined): void {
  if (!needsReconnectingMarker(sess)) {
    if (slot.innerHTML) slot.innerHTML = "";
    return;
  }
  const html = reconnectingMarkerHtml();
  if (slot.innerHTML !== html) slot.innerHTML = html;
}
