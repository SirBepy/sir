// What the status icon's tip says, as fixed rows: the action and the time on one line, the file, command
// or plain note under it. Pure (no DOM), so the wording is unit-tested without a browser.

import { formatElapsed } from "../../../shared/time";
import { localTime } from "../../../shared/formatters";
import type { ThinkingSnapshot } from "../session-thinking-bar";

/** `tool`: a call is running, with its file or command. `thinking`: no call (or the last one returned).
 *  `label`: a status with a sentence of its own (a retry, a question waiting). The rest are plain states. */
export type TipKind = "tool" | "thinking" | "label" | "silent" | "background" | "idle";

export interface TipRows {
  kind: TipKind;
  /** The first row's name of the action. */
  action: string;
  /** The first row's clock, "" when there is none. */
  time: string;
  /** The second row: the file, command or pattern (cut in the middle), or "". */
  target: string;
  /** The uncut target, for the title. */
  full: string;
  /** The second row when there is no target: one plain sentence. */
  note: string;
}

// Tool name -> what the tip's first row says while it runs, and what to call it once it has returned.
const VERBS: Record<string, [doing: string, after: string]> = {
  Read: ["Reading a file", "the file"],
  Edit: ["Editing a file", "the edit"],
  MultiEdit: ["Editing a file", "the edit"],
  NotebookEdit: ["Editing a notebook", "the edit"],
  Write: ["Writing a file", "the file"],
  Bash: ["Running a command", "the command"],
  PowerShell: ["Running a command", "the command"],
  Grep: ["Searching for text", "the search"],
  Glob: ["Finding files", "the search"],
  WebFetch: ["Fetching a page", "the page"],
  WebSearch: ["Searching the web", "the search"],
  Agent: ["Running a subagent", "the subagent"],
  Task: ["Running a subagent", "the subagent"],
};

/** Longest second row, in characters, that fits the tip's width in its monospace size. */
export const TIP_TARGET_MAX = 40;

/** Cuts `s` to `max` characters with the ellipsis in the middle, keeping the end (a file name, a command's last
 *  argument) and as much of the start as is left. */
export function midTruncate(s: string, max = TIP_TARGET_MAX): string {
  if (s.length <= max) return s;
  const slash = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  const name = slash >= 0 ? s.length - slash : 0;
  const tail = Math.max(0, Math.min(max - 8, Math.max(Math.floor((max - 1) * 0.6), name)));
  return `${s.slice(0, max - 1 - tail)}…${s.slice(s.length - tail)}`;
}

type Snap = Pick<ThinkingSnapshot, "busy" | "startedAt" | "activity" | "activityIdle" | "detail" | "silent" | "background">;

export function tipRows(snap: Snap, idleAt: number | null, now: number): TipRows {
  const rows = (kind: TipKind, action: string, time: string, full = "", note = ""): TipRows =>
    ({ kind, action, time, target: midTruncate(full), full, note });
  if (!snap.busy) {
    return rows("idle", "Idle", "", "", idleAt ? `Since ${localTime(new Date(idleAt))}` : "Nothing is running");
  }
  const time = snap.startedAt ? formatElapsed(now - snap.startedAt) : "";
  if (snap.background) return rows("background", "Waiting", time, "", "On a background task, Claude itself is idle");
  const verbs = snap.detail ? VERBS[snap.detail.tool] : undefined;
  if (snap.activity && snap.activityIdle) {
    // The call returned and nothing new has started: Claude is reading what it got back.
    return rows("thinking", "Thinking", time, "", `Finished with ${verbs?.[1] ?? "the last call"}, now thinking it over`);
  }
  if (snap.activity && snap.detail) {
    const full = (snap.detail.text ?? "").replace(/\s+/g, " ").trim();
    return rows("tool", verbs?.[0] ?? snap.detail.tool, time, full, full ? "" : "No file or command for this call");
  }
  // A status with its own sentence ("Retrying…", "Waiting for your answer…"): it is the action, and the second row says there is nothing to open.
  if (snap.activity) return rows("label", snap.activity, time, "", "Nothing to open for this step");
  if (snap.silent) return rows("silent", "Not responding", time, "", "No output from the session for a while");
  return rows("thinking", "Thinking", time, "", "No file or command, Claude is only thinking");
}

/** The one line a screen reader gets for the button (the tip itself is a tooltip role, hidden until hover). */
export function tipLabel(r: TipRows): string {
  return [r.action, r.time, r.full || r.note].filter(Boolean).join(", ");
}
