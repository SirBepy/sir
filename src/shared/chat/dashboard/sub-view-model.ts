// What a sub's own dashboard reads beyond the cards every chat has (Joe, 2026-12-31, pc-2054 variant C): the Brief card
// (what the main chat asked of it) and the Checks card (the commands it ran that say whether the work holds). Pure: no DOM.

import type { RenderedMessage } from "../chat-classifiers";

/** The parts of the stored brief the Brief card draws (`get_sub_brief`). */
export interface SubBrief {
  task: string;
  goal: string;
  doneWhen: string;
}

export type CheckStatus = "running" | "passed" | "failed";

export interface CheckRun {
  /** The command as the Checks card names it: no `cd ... &&` lead, no redirect tail. */
  label: string;
  status: CheckStatus;
}

export interface ChecksState {
  runs: CheckRun[];
  passed: number;
  failed: number;
  running: number;
}

/** A shell command that says whether the work holds: a test runner, the type checker, a linter, a build, a
 *  `check:` script. Anything else the chat runs (git, ls, a dev server) is not a check. */
const CHECK_RE = /^(?:\$env:\w+\s*=\s*\S+\s*;\s*|\w+=\S+\s+)*(?:(?:npx|pnpm(?:\s+exec|\s+dlx)?|python\d*\s+-m|uv\s+run)\s+|(?:\.\/|\S*[\\/])?node_modules[\\/]\.bin[\\/])?(?:vitest|jest|pytest|tsc|eslint|clippy|playwright|wdio|cargo\s+(?:test|check|build|clippy)|(?:pnpm|npm|yarn)(?:\s+run)?\s+(?:test[\w:.-]*|typecheck[\w:.-]*|lint[\w:.-]*|build[\w:.-]*|check[\w:.-]*|visual-review)|pnpm\s+exec\s+vite\s+build|go\s+test|dotnet\s+test)(?![\w-])/;

export const CHECKS_SHOWN = 6;

/** The part of a command the card shows: what it runs, not where it ran or where its output went. Never clipped here: a run is
 *  keyed by this text, and two runs of one runner with different filters (`cargo test ... -- a` and `-- b`) must stay two lines,
 *  or a later pass would hide an earlier failure. The card clips it with CSS and keeps the whole text as its title. */
export function checkLabel(command: string): string {
  const first = command.replace(/\r?\n[\s\S]*$/, "").trim();
  const bare = first.replace(/^(?:(?:cd|Set-Location)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/i, "");
  // A `>` inside a quoted argument is not a redirect: only an even count of quotes before it makes it one.
  let cut = bare;
  for (const m of bare.matchAll(/\s+(?:\d?>|&>)(?=\s*\S)/g)) {
    if ((bare.slice(0, m.index).match(/"/g)?.length ?? 0) % 2 === 0) { cut = bare.slice(0, m.index); break; }
  }
  return cut.replace(/\s+2>&1\s*$/, "").trim();
}

/** Whether a command is a check: a runner starts one of its chained parts (after env assignments or a launcher), so
 *  `cd x && cargo fmt && cargo test` is one, while `git commit -m "fix tsc errors"` or `rg vitest src` is not. */
function isCheck(label: string): boolean {
  // Quoted text is blanked first: `git commit -m "fix; cargo test"` is one git part, not a cargo test after a `;`.
  return label.replace(/"[^"]*"|'[^']*'/g, '""').split(/\s*(?:&&|\|\||[;|])\s*/).some((part) => CHECK_RE.test(part.replace(/^\(\s*/, "")));
}

/** Every check the chat ran, newest first; one line per command, so a rerun replaces its earlier result. A check with no
 *  result row yet is running (or was cut off with the chat), which reads as running while the chat is. */
export function deriveChecksOf(msgs: readonly RenderedMessage[]): ChecksState | null {
  const results = new Map<string, boolean>();
  for (const m of msgs) if (m.kind === "tool_result" && m.tool_use_id) results.set(m.tool_use_id, !!m.is_error);
  const byLabel = new Map<string, CheckRun>();
  for (const m of msgs) {
    if (m.kind !== "tool_use" || (m.tool !== "Bash" && m.tool !== "PowerShell") || m.parentToolUseId) continue;
    const command = (m.input as { command?: unknown } | undefined)?.command;
    if (typeof command !== "string") continue;
    const label = checkLabel(command);
    if (!label || !isCheck(label)) continue;
    const err = m.id ? results.get(m.id) : undefined;
    // Deleted first, so a rerun moves to the end (newest) instead of keeping its old place.
    byLabel.delete(label);
    byLabel.set(label, { label, status: err === undefined ? "running" : err ? "failed" : "passed" });
  }
  if (byLabel.size === 0) return null;
  const all = [...byLabel.values()];
  return {
    runs: all.slice(-CHECKS_SHOWN).reverse(),
    passed: all.filter((r) => r.status === "passed").length,
    failed: all.filter((r) => r.status === "failed").length,
    running: all.filter((r) => r.status === "running").length,
  };
}
