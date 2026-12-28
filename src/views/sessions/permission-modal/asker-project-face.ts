// The icon that leads a question card's asker chip and its "from" chip: the asking chat's PROJECT icon (the same face the
// Projects card and a Jarvis Feed card draw), never the chat's own type icon. On the Jarvis chat, cards from many projects
// share one window, and the project is what tells them apart (Joe, 2026-12-28).

import { afterPaint } from "../../../shared/after-paint";
import { escapeHtml } from "../../../shared/escape-html";
import { hydrateProjectTechIcons } from "../../../shared/projects";
import type { Instance } from "../../../types/ipc.generated";
import { isNoProjectPath } from "../../../shared/no-project";
import { cwdToProjectName } from "../sessions-helpers";
import { state } from "../state";

/** The repo a chat's folder belongs to: a writing sub runs in its own worktree, `<repo>/.claude/worktrees/<name>/tree`. */
export function repoOfFolder(folder: string): string {
  return folder.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/i, "");
}

/** A sub's name without a leading repo name ("claude_conductor-fix-header" or "Claude conductor fix header" for the
 *  claude_conductor repo reads "fix-header" / "Fix header"): the project icon in front of it already says the repo
 *  (Joe, 2026-12-28). A name that is only the repo name is kept. */
export function withoutRepoPrefix(name: string, repo: string): string {
  const words = repo.split(/[\s_.-]+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return name;
  const m = new RegExp(`^${words.join("[\\s_.-]+")}[\\s_.-]+(?=\\S)`, "i").exec(name);
  if (!m) return name;
  const rest = name.slice(m[0].length);
  return /^[A-Z]/.test(name) ? rest.charAt(0).toUpperCase() + rest.slice(1) : rest;
}

/** The project folder and name a chat belongs to: the repo of its own folder (a writing sub's worktree maps back to its repo).
 *  Never its main chat's folder: Jarvis's subs work in every project while Jarvis itself sits in its own home folder. A chat
 *  with no folder of its own falls back to its main chat's. Null when the chat is not in the session list. */
export function projectOfChat(sessions: readonly Instance[], chatId: string | null | undefined): { cwd: string; name: string; machineId: string | null } | null {
  const own = chatId ? sessions.find((s) => s.session_id === chatId) : undefined;
  if (!own) return null;
  const parent = own.subchat_of ?? own.worker_of;
  const home = own.cwd ? own : (parent ? sessions.find((s) => s.session_id === parent) : undefined);
  const cwd = home?.cwd ? repoOfFolder(String(home.cwd)) : "";
  if (!cwd) return null;
  return { cwd, name: cwdToProjectName(cwd), machineId: home?.machine?.id ?? null };
}

/** A chat's name as its question card chips show it: without a leading repo name, which its project icon already says. */
export function askerLabel(chatId: string | null | undefined, name: string): string {
  const p = projectOfChat(state.sessions, chatId);
  // A chat in no project has no repo name on its icon to stand in for.
  return p && !isNoProjectPath(p.cwd) ? withoutRepoPrefix(name, p.cwd.split(/[\\/]/).filter(Boolean).pop() ?? "") : name;
}

let hydrating = false;

/** Fills every project face placeholder on the page once the markup that holds it is in the DOM. The card draws its chips in
 *  several places (first render, the strip patch, the secret and permission cards), so the fill is requested here, where the
 *  placeholder is made, instead of at each of them; hydrating is idempotent per face. */
function hydrateSoon(): void {
  if (hydrating) return;
  hydrating = true;
  afterPaint(() => {
    hydrating = false;
    void hydrateProjectTechIcons(document);
  }, 2);
}

/** The chat's project face as markup, or null when its project is unknown (the caller keeps the chat type icon then). */
export function askerProjectFaceHtml(chatId: string | null | undefined): string | null {
  const p = projectOfChat(state.sessions, chatId);
  if (!p) return null;
  hydrateSoon();
  const machine = p.machineId ? ` data-proj-face-machine="${escapeHtml(p.machineId)}"` : "";
  return `<span class="proj-face prompt-proj-face" data-proj-face="${escapeHtml(p.cwd)}" data-proj-mono="${escapeHtml(p.name)}"${machine} aria-hidden="true"><i class="ph ph-folder"></i></span>`;
}
