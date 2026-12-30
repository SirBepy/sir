import { invoke } from "../../shared/ipc";
import type { ScheduledItem } from "../../types/ipc.generated";
import { scheduledCountsBySession } from "./sessions-helpers";

// How many scheduled messages each chat has waiting, for the chat card's "N scheduled" line.
// `schedule_list` returns every chat's items, so one read feeds every card; the card redraws every
// second while it is up, so the read is throttled and the card draws from the last answer.

const REFRESH_MS = 5000;

let counts = new Map<string, number>();
let lastRead = 0;
let reading = false;

/** Pending or firing scheduled messages of one chat, from the last read (0 before the first lands). */
export function scheduledCountFor(sessionId: string): number {
  return counts.get(sessionId) ?? 0;
}

/** Reads the schedule again unless a read is in flight or one landed a few seconds ago. */
export function refreshScheduledCounts(now: number = Date.now()): void {
  if (reading || now - lastRead < REFRESH_MS) return;
  reading = true;
  lastRead = now;
  void invoke<ScheduledItem[]>("schedule_list")
    .then((items) => { counts = scheduledCountsBySession(items ?? []); })
    // The line stays as it was: a failed read must not make a chat's scheduled messages vanish.
    .catch((err) => console.warn("[scheduled-counts] schedule_list failed", err))
    .finally(() => { reading = false; });
}
