// The statusbar half of a session pane's mount, beside active-session-mount.ts
// (renderer) and active-session-composer.ts (composer).

import { invoke } from "../../shared/ipc";
import type { Instance } from "../../types/ipc.generated";
import { state } from "./state";
import { isMirrored } from "./sessions-helpers";
import { SessionStatusbar, loadStatuslineRows, loadStatuslineHideZero } from "./session-statusbar";
import { profileDefaultRows, activeProfile } from "./session-statusbar-helpers";
import { resolveGroupGit } from "./group-git-resolve";
import { loadCachedStatusline, saveCachedStatusline } from "./statusline-cache";
import { isRemote } from "../../shared/transport";
import { readLastChoice } from "../../shared/effort-presets";
import { perfPhase } from "../../shared/perf";

/** First phone open with no stored layout: how long to wait on settings before drawing the default. */
const SETTINGS_WAIT_MS = 1200;

/** The pane's statusbar slot. Jarvis gets none: its chat has no bar under the message box (Joe,
 * 2026-12-29), so mountStatusbar finds no host and every `state.statusbar?.` caller sees null. */
export function statusbarHostHtml(sess: Pick<Instance, "jarvis">): string {
  return sess.jarvis === true ? "" : `<div class="session-statusbar-host"></div>`;
}

/** Mount the statusbar for the session pane. Returns null if the host slot
 * isn't in the DOM, or if a newer mount/selectSession superseded this one
 * mid-await (same bail-out shape as mountRenderer). Sets `state.statusbar`
 * itself so renderer wiring (which runs right after) can read it off state,
 * same as before extraction. */
export async function mountStatusbar(
  pane: HTMLElement,
  sess: Instance,
  onAccountClick: () => void,
  onConfig?: (model: string | null, effort: string, effortEditable: boolean) => void,
): Promise<SessionStatusbar | null> {
  const myMount = state.mountId;
  const sessionId = sess.session_id;
  const sbHost = pane.querySelector<HTMLElement>(".session-statusbar-host");
  if (!sbHost) return null;
  // Both read the same in-memory settings blob; awaiting them in series put two
  // avoidable IPC round-trips in front of every chat open.
  // Runs before mountRenderer arms the ring and the 8s banner, so a stall here
  // is a blank pane with no feedback - this line is the only trace of it.
  const doneSettings = perfPhase("chat-open statusbar-settings", () => `session=${sessionId}`);
  // finally, not a trailing call: a rejected read would otherwise leave the
  // phase open, and the longtask observer would keep naming it long after.
  let rows: Awaited<ReturnType<typeof loadStatuslineRows>>;
  let hideZero: Awaited<ReturnType<typeof loadStatuslineHideZero>>;
  try {
    const read = Promise.all([loadStatuslineRows(), loadStatuslineHideZero()]);
    if (isRemote()) {
      // The settings blob crosses the tunnel before the transcript request even
      // starts, so the phone draws the last-known layout (or the default after a
      // short wait on a first open) and refreshes the stored copy behind it.
      void read.then(([r, h]) => saveCachedStatusline({ rows: r, hideZero: h })).catch(() => {});
      const known = loadCachedStatusline();
      if (known) {
        rows = known.rows;
        hideZero = known.hideZero;
      } else {
        const fallback = new Promise<null>((res) => setTimeout(() => res(null), SETTINGS_WAIT_MS));
        const got = await Promise.race([read, fallback]);
        [rows, hideZero] = got ?? [profileDefaultRows(activeProfile()), true];
      }
    } else {
      [rows, hideZero] = await read;
    }
  } finally {
    doneSettings();
  }
  let effortDisplay = sess.effort ?? "";
  // Not on the phone: a second settings read for a label, in front of the transcript.
  if (!effortDisplay && sess.kind === "external" && sess.cwd && !isRemote()) {
    try {
      const settings = await invoke<Record<string, unknown>>("get_settings");
      const last = readLastChoice(settings, String(sess.cwd));
      effortDisplay = last?.effort ?? "high";
    } catch { /* leave blank */ }
  }
  // Bail if a newer mount or selectSession superseded us during the awaits:
  // assigning here would leave wireRenderer's `state.statusbar === sb` checks
  // pointing at an orphan and silently drop the visible session's updates.
  if (state.mountId !== myMount || state.selectedId !== sessionId) return null;
  const sb = new SessionStatusbar(sbHost, sess.started_at, rows, {
    cwd: sess.cwd ? String(sess.cwd) : null,
    effort: effortDisplay,
    sessionId: sess.session_id,
    readOnly: sess.kind === "external",
    sessionModel: sess.model || null,
    hideZero,
    accountId: sess.account_id ?? null,
    onAccountClick,
    onConfig,
    mirrored: isMirrored(sess),
    machineId: sess.machine?.id ?? null,
    layoutEditable: true,
  });
  state.statusbar = sb;
  // A group's main chat swaps its git chip for the group's combined one; read after the bar is up.
  void resolveGroupGit(sess, state.sessions).then((spec) => {
    if (spec && state.statusbar === sb) sb.setGroupGit(spec);
  });
  // Git info is owned by the statusbar itself: it resolves the session's live
  // cwd (which may follow the AI into a worktree) via `session_live_cwd`, then
  // fetches against that. Fetching here too would race and clobber it with the
  // spawn-cwd branch.
  return sb;
}
