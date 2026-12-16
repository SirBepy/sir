// The reminder cards' source (PLAN-topic-cards.md round 13): reads the daemon's reminders for the shown chat and sends Joe's
// Done, Snooze and undo. The daemon's own clock writes a reminder when it is due (daemon/reminders/timer.rs) and starts no
// chat, so a read is how the Feed learns of one: on every derive (spaced out), on a timer while the dashboard is open, and when
// the window gets its focus back.
//
// A Done or a Snooze shows at once and is sent in the same breath; Ctrl+Z (or the toast) sends `reminder_undo` after it, which
// the daemon keeps as one step. The undo waits for the first send to land, so it never races the call it takes back.

import { invoke } from "../../../shared/ipc";
import { showToast } from "../../../shared/toast";
import { remindersOf, type ReminderItem, type ReminderSide } from "../../../shared/chat/dashboard/reminder-model";

/** The timer's read, while the dashboard is open. A reminder is at most this late on screen. */
const POLL_MS = 10_000;
/** Derives can come in bursts (a streaming chat): reads are never closer than this. */
const MIN_GAP_MS = 2500;

export interface ReminderDeps {
  sessionId(): string | null;
  /** The dashboard derives again. */
  schedule(): void;
  /** A Done or Snooze never reached the daemon: the card comes back as it was. `key` is the card's key. */
  unsent(key: string): void;
}

/** What `reminder_done`, `reminder_snooze` and `reminder_undo` answer. */
interface ReminderReply {
  ok?: boolean;
  error?: string;
}

export type ReminderAction = "done" | "snooze";

export class ReminderSource {
  private items: ReminderItem[] = [];
  private chat: string | null = null;
  private readAt = 0;
  private reading = false;
  private rerun = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  /** Counts every local change, so a read that started before one never writes over it. */
  private edits = 0;
  /** Daemon calls of Joe's in flight (Done, Snooze, undo), and how many have ended. */
  private busy = 0;
  private settled = 0;
  private readonly onFocus = (): void => void this.read(true);

  constructor(private readonly deps: ReminderDeps) {}

  /** What the derive reads. */
  side(): ReminderSide {
    return { items: this.items };
  }

  /** Called before each derive: follows the shown chat and reads again when the last read is old enough. */
  ensure(): void {
    if (this.disposed) return;
    const sid = this.deps.sessionId();
    // A rebuild can leave the id unset for a moment: that is not another chat.
    if (!sid) return;
    if (sid !== this.chat) {
      this.chat = sid;
      this.items = [];
      this.readAt = 0;
      // The old chat's read may still be in flight and is dropped on arrival: the new chat is read again when it ends.
      if (this.reading) this.rerun = true;
    }
    if (this.timer === null && typeof window !== "undefined") {
      this.timer = setInterval(() => void this.read(false), POLL_MS);
      window.addEventListener("focus", this.onFocus);
    }
    void this.read(false);
  }

  private async read(force: boolean): Promise<void> {
    const sid = this.chat;
    // While Joe's Done, Snooze or undo is on its way the daemon's list is about to change, so it is not read: what it says now
    // would put a card back that he just cleared. `settle` reads once the last call is over.
    if (this.disposed || !sid || this.busy > 0) return;
    if (this.reading) {
      // A forced read (after Joe's action) that meets an older read in flight runs again when that one ends: the older answer is
      // dropped by the stamp check, so without this the page would keep its guess until the next poll.
      if (force) this.rerun = true;
      return;
    }
    if (!force && (Date.now() - this.readAt < MIN_GAP_MS || (typeof document !== "undefined" && document.visibilityState === "hidden"))) return;
    this.reading = true;
    this.readAt = Date.now();
    const stamp = `${this.edits}.${this.settled}`;
    try {
      const answer = await invoke<unknown>("reminders_list", { sessionId: sid }, { background: true });
      // A read that began before one of Joe's actions never writes over it.
      if (this.disposed || this.chat !== sid || this.busy > 0 || stamp !== `${this.edits}.${this.settled}`) return;
      const next = remindersOf(answer);
      const sig = (l: readonly ReminderItem[]): string => l.map((r) => `${r.id}@${r.fired_ms}:${r.state}`).join("|");
      if (sig(next) === sig(this.items)) return;
      this.items = next;
      this.deps.schedule();
    } catch (err) {
      console.warn("[feed] reading the reminders failed; the cards stay as they were", err);
    } finally {
      this.reading = false;
      if (this.rerun) {
        this.rerun = false;
        void this.read(true);
      }
    }
  }

  /** Joe cleared a card (Done) or moved it (Snooze): it is so now, and the daemon is told. Returns what takes it back. */
  act(kind: ReminderAction, id: string, key: string): { undo: () => boolean } {
    const before = this.items.find((r) => r.id === id);
    this.edits++;
    // Done keeps the item (as cleared) so History can name it; a snoozed reminder is no card until it is due again.
    this.items = kind === "done"
      ? this.items.map((r) => (r.id === id ? { ...r, state: "done" as const } : r))
      : this.items.filter((r) => r.id !== id);
    this.busy++;
    const sent = this.call(kind === "done" ? "reminder_done" : "reminder_snooze", id).then((ok) => {
      if (!ok) {
        this.putBack(before);
        this.deps.unsent(key);
      }
      this.settle();
      return ok;
    });
    return {
      undo: () => {
        this.putBack(before);
        this.busy++;
        void sent.then(async (landed) => {
          // The first send failed: nothing happened at the daemon, so there is nothing to take back.
          if (landed) await this.call("reminder_undo", id);
          this.settle();
        });
        return true;
      },
    };
  }

  /** One daemon call is over. The list is read again once none is in flight, so the page ends up showing what the daemon holds. */
  private settle(): void {
    this.busy--;
    this.settled++;
    if (this.busy > 0) return;
    this.readAt = 0;
    void this.read(true);
  }

  /** The reminder is as it was before Joe's action (a refused send, or his undo). */
  private putBack(before: ReminderItem | undefined): void {
    if (!before) return;
    this.edits++;
    this.items = this.items.some((r) => r.id === before.id) ? this.items.map((r) => (r.id === before.id ? before : r)) : [...this.items, before];
    this.deps.schedule();
  }

  /** One of the three daemon calls; true when the daemon did it. A refusal or a failed link says so in a toast. */
  private async call(method: "reminder_done" | "reminder_snooze" | "reminder_undo", id: string): Promise<boolean> {
    try {
      // The chat id rides along so a mirrored chat's call is forwarded to the machine that holds the reminder.
      const reply = await invoke<ReminderReply>(method, { id, sessionId: this.chat });
      if (reply?.ok === true) return true;
      showToast(`Not saved: ${reply?.error ?? "the daemon refused it"}`);
    } catch (err) {
      console.warn(`[feed] ${method} failed`, err);
      showToast("Could not reach your PC. The reminder is as it was.");
    }
    return false;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    if (typeof window !== "undefined") window.removeEventListener("focus", this.onFocus);
  }
}
