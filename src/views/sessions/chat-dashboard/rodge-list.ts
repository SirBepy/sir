// rodge's waiting Gmail drafts as pointer rows (ids and headers, never the text), read through the daemon's
// `rodge_drafts_list`. Every chat window draws a dashboard, so the read is shared: one call in flight at a time and
// a result no older than FRESH_MS answers the rest. A rodge that is closed, signed out or switched off answers with
// an error, which reads as "nothing waiting" (null) unless a card is open on it; the list is Joe's mail, whichever project is open.
// The method has no phone route (daemon/remote_transport_table.rs), so a remote window never asks.

import { invoke } from "../../../shared/ipc";
import { isRemote } from "../../../shared/transport";
import type { RodgeDraftPointer } from "../../../types/ipc.generated";

/** A read this young answers a dashboard that only mounted or got the window's focus back. */
const FRESH_MS = 8_000;

let cached: { at: number; drafts: RodgeDraftPointer[] | null } | null = null;
let inflight: Promise<RodgeDraftPointer[] | null> | null = null;
let queued: Promise<RodgeDraftPointer[] | null> | null = null;

/** The pointer rows, or null when rodge could not be asked (closed, signed out, switched off); the caller decides what
 *  an unreadable list leaves standing. `force` skips the freshness window (after a save or a send). Never rejects. */
export function readRodgeDrafts(force = false): Promise<RodgeDraftPointer[] | null> {
  if (isRemote()) return Promise.resolve([]);
  if (!force && cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.drafts);
  if (inflight) {
    if (!force) return inflight;
    // A forced read follows the one running instead of joining it: that one may have started before the save or send
    // that asked, and would bring back a pointer the change just removed. Several forced callers share one follow-up.
    queued ??= inflight.then(() => {
      queued = null;
      return readRodgeDrafts(true);
    });
    return queued;
  }
  inflight =invoke<{ drafts: RodgeDraftPointer[] }>("rodge_drafts_list", {}, { background: true })
    .then((view) => (Array.isArray(view?.drafts) ? view.drafts : []))
    .catch(() => null as RodgeDraftPointer[] | null)
    .then((drafts) => {
      cached = { at: Date.now(), drafts };
      inflight = null;
      return drafts;
    });
  return inflight;
}

/** For tests: forgets the last read. */
export function forgetRodgeDrafts(): void {
  cached = null;
  inflight = null;
  queued = null;
}
