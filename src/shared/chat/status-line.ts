/** What the one status line of a chat says. The thinking bar paints it and the
 *  status icon's hover tip repeats it, so both read this one function and can
 *  never drift apart. */
export interface StatusLineInput {
  /** A turn is in flight. False means the line is up only to anchor held messages. */
  busy: boolean;
  /** The chat is frozen (and not just idle-frozen): held messages wait for an unfreeze. */
  frozen: boolean;
  /** The turn ended and only a background task or subagent still runs. */
  idleOnBackground: boolean;
  /** The bare "Thinking…" branch ran past the silence budget with no event. */
  silent: boolean;
  /** The dashboard's action line: the tool label wins over the plan step. */
  dash: boolean;
  activity: string | null;
  /** The tool `activity` describes has returned. */
  activityIdle: boolean;
  todoActivity: string | null;
  progressN: number | null;
  progressM: number;
}

export function statusLine(i: StatusLineInput): string {
  // Not busy: the line is up only to anchor the held list, so every label below
  // it would describe a turn that is not running (`activity` keeps the last tool name).
  if (!i.busy) return i.frozen ? "Frozen - will send once unfrozen" : "Waiting to send";
  if (i.idleOnBackground) return "Idle - waiting on a background task";
  if (i.dash) {
    if (i.activity) return i.activityIdle ? `${i.activity} - thinking…` : i.activity;
    return i.silent ? "Not responding - no output from the session" : "Thinking…";
  }
  if (i.todoActivity !== null) return i.todoActivity;
  if (i.progressN !== null) return `Step ${i.progressN} of ${i.progressM}`;
  if (i.activity) return i.activityIdle ? `${i.activity} - thinking…` : i.activity;
  return i.silent ? "Not responding - no output from the session" : "Thinking…";
}
