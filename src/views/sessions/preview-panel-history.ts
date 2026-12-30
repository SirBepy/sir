// The preview panel's two pickers: the name in the header opens the list of
// this chat's previews, and the version beside it opens the versions of the
// preview in view (Joe, 2026-10-30). Both share one PopoverShell, so opening
// one replaces the other.

import { escapeHtml } from "../../shared/escape-html";
import { chatMenuAttr } from "../../shared/chat/chat-menu-target";
import { formatRelativeMinutes } from "../../shared/formatters";
import { PopoverShell } from "./statusbar-popover-shell";
import type { PreviewMeta } from "../../types/ipc.generated";
import { hydrateProjectTechIcons } from "../../shared/projects";
import { inFamily, isHubScope, onScopeHost, ownerTag, projectFaceHtml, projectTagOf, type ProjectTag } from "./shared-mockup-scope";

export interface PvPickerDeps {
  /** The chat the panel is scoped to. */
  getScope: () => string | null;
  /** This chat's previews, newest first. */
  getSnapshots: () => PreviewMeta[];
  getSelectedId: () => string | undefined;
  /** The archived version in view, or null for the latest. */
  getSelectedVersion: () => number | null;
  onSelectPreview: (id: string) => void;
  /** null picks the latest. */
  onSelectVersion: (version: number | null) => void;
}

/** Past-tense relative time, reusing the shared forward-looking h/m breakdown.
 *  Exported because the Todos panel needs identical formatting on its cards. */
export function agoText(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  return formatRelativeMinutes(ms).replace(/^in /, "") + " ago";
}

function sourceDotClass(source: string): string {
  return source === "terminal" ? "pv-dot-terminal" : "pv-dot-chat";
}

/** A host on an older build lists previews with no `versions`, so a missing
 *  field means none are kept. */
export function versionsOf(meta: PreviewMeta): PreviewMeta["versions"] {
  return meta.versions ?? [];
}

/** The entries of a `list_previews` result that belong in the panel of the chat
 *  `sessionId`, in the list's order (newest first). The filter is needed even
 *  though the call names a chat: the daemon lists the whole store when it
 *  cannot route the read to the chat's host. Family-aware like the panel, so a
 *  main chat includes its subs' previews and a sub in view covers its family. */
export function previewsOfSession(list: unknown, sessionId: string | null): PreviewMeta[] {
  // A chat mirrored from a paired machine takes the host's own family scoping: a PC sub
  // shows on the Mac with no `subchat_of`, so `inFamily` alone would drop its pages.
  return (Array.isArray(list) ? (list as PreviewMeta[]) : []).filter((m) => inFamily(m.session_id, sessionId) || onScopeHost(m.session_id, sessionId));
}

type PickerKind = "projects" | "previews" | "versions";

const shell = new PopoverShell();
let openKind: PickerKind | null = null;

export function closePvHistory(): void {
  shell.close();
}

/** One project's pages in the Jarvis panel's picker, newest first; `tag` is null for pages whose chat is no longer listed. */
export interface ProjectGroup {
  key: string;
  tag: ProjectTag | null;
  pages: PreviewMeta[];
}

/** The Jarvis panel's pages grouped by the project that pushed them, the project with the newest page first. */
export function groupByProject(snapshots: readonly PreviewMeta[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const s of snapshots) {
    const tag = projectTagOf(s.session_id);
    const key = tag ? `${tag.machineId ?? ""}|${tag.cwd}` : "";
    const group = groups.get(key) ?? { key, tag, pages: [] };
    group.pages.push(s);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** A group's face: the project's own, or a folder for pages whose chat is no longer listed. */
export function groupFaceHtml(tag: ProjectTag | null): string {
  return tag ? projectFaceHtml(tag) : `<span class="proj-face pvh-face"><i class="ph ph-folder"></i></span>`;
}

function pagesWord(n: number): string {
  return `${n} ${n === 1 ? "page" : "pages"}`;
}

/** The pages of the project the page `selectedId` belongs to, which is what the Jarvis panel's page picker lists
 *  (the project picker chooses the project); every page when none is in view. */
export function projectPagesOf(snapshots: readonly PreviewMeta[], selectedId: string | undefined): PreviewMeta[] {
  const group = groupByProject(snapshots).find((g) => g.pages.some((p) => p.id === selectedId));
  return group ? group.pages : [...snapshots];
}

/** The Jarvis panel's project picker: one row per project, a pick opens that project's newest page (Joe, 2026-12-30). */
function projectsHtml(deps: PvPickerDeps): string {
  const selectedId = deps.getSelectedId();
  return `<div class="pv-hist-lbl">Projects</div>${groupByProject(deps.getSnapshots()).map((g) => {
    const sel = g.pages.some((p) => p.id === selectedId) ? " sel" : "";
    return `<button type="button" class="pv-snap pv-proj${sel}" data-id="${escapeHtml(g.pages[0]!.id)}">${groupFaceHtml(g.tag)}`
      + `<div class="pv-proj-body"><div class="pv-snap-title">${escapeHtml(g.tag?.project ?? "Closed chats")}</div>`
      + `<div class="pv-snap-meta">${pagesWord(g.pages.length)}</div></div></button>`;
  }).join("")}`;
}

/** The Jarvis panel's page picker: the pages of the project in view, each with the chat that pushed it. */
function hubPagesHtml(deps: PvPickerDeps): string {
  const selectedId = deps.getSelectedId();
  return `<div class="pv-hist-lbl">Previews</div>${projectPagesOf(deps.getSnapshots(), selectedId).map((s) => {
    const from = projectTagOf(s.session_id);
    const sel = selectedId === s.id ? " sel" : "";
    return `<button type="button" class="pv-snap${sel}" data-id="${escapeHtml(s.id)}">
      <div class="pv-snap-title">${escapeHtml(s.title || s.slug)}</div>
      <div class="pv-snap-meta"${chatMenuAttr(from?.chatId)}><span class="pvh-from">${escapeHtml(from?.chat ?? "Closed chat")}</span><span class="pvh-ago">${agoText(s.created_at)}</span></div>
    </button>`;
  }).join("")}`;
}

function previewsHtml(deps: PvPickerDeps): string {
  if (isHubScope(deps.getScope())) return hubPagesHtml(deps);
  const selectedId = deps.getSelectedId();
  const snapshots = deps.getSnapshots();
  const row = (s: PreviewMeta): string => {
    const sel = selectedId === s.id ? " sel" : "";
    // A sub's dedicated page says whose it is; the main chat's own needs no tag.
    const tag = s.shared ? null : ownerTag(s.session_id);
    const icon = s.shared ? `<i class="ph ph-tree-structure"></i> ` : tag ? `<i class="ph ph-lock-simple"></i> ` : "";
    const meta = tag
      ? `${tag.avatarHtml}${escapeHtml(tag.name)}`
      : `<span class="pv-dot ${sourceDotClass(s.source)}"></span>${agoText(s.created_at)}`;
    return `<button type="button" class="pv-snap${sel}" data-id="${escapeHtml(s.id)}">
      <div class="pv-snap-title">${icon}${escapeHtml(s.title || s.slug)}</div>
      <div class="pv-snap-meta"${chatMenuAttr(tag?.id)}>${meta}</div>
    </button>`;
  };
  // With no shared mockup the list keeps its single "Previews" heading.
  if (!snapshots.some((s) => s.shared)) return `<div class="pv-hist-lbl">Previews</div>${snapshots.map(row).join("")}`;
  const dedicated = snapshots.filter((s) => !s.shared);
  return `<div class="pv-hist-lbl">Shared</div>${snapshots.filter((s) => s.shared).map(row).join("")}`
    + (dedicated.length ? `<div class="pv-hist-lbl">Dedicated</div>${dedicated.map(row).join("")}` : "");
}

function versionsHtml(deps: PvPickerDeps): string {
  const meta = deps.getSnapshots().find((s) => s.id === deps.getSelectedId());
  if (!meta) return `<div class="pv-hist-lbl">Versions</div><div class="pv-hist-empty">No other versions yet.</div>`;
  const selected = deps.getSelectedVersion();
  const row = (label: string, iso: string, version: number | null) => {
    const sel = selected === version ? " sel" : "";
    return `<button type="button" class="pv-snap${sel}" data-version="${version ?? ""}">
      <div class="pv-snap-title">${label}</div>
      <div class="pv-snap-meta">${agoText(iso)}</div>
    </button>`;
  };
  const rows = [row("Latest", meta.created_at, null), ...versionsOf(meta).map((v) => row(`v${v.version}`, v.created_at, v.version))];
  return `<div class="pv-hist-lbl">Versions</div>${rows.join("")}`;
}

/** Picking a row closes the popover, since the choice is made. */
export function togglePvPicker(kind: PickerKind, anchor: HTMLElement, deps: PvPickerDeps): void {
  if (shell.isOpen && openKind === kind) {
    shell.close();
    return;
  }
  openKind = kind;
  shell.open(anchor, kind === "projects" ? projectsHtml(deps) : kind === "previews" ? previewsHtml(deps) : versionsHtml(deps), {
    className: "pv-history-popover",
    onClose: () => { openKind = null; },
    wire: (el) => {
      void hydrateProjectTechIcons(el);
      el.addEventListener("click", (e) => {
        const snap = (e.target as HTMLElement).closest<HTMLElement>(".pv-snap");
        if (!snap) return;
        if (kind !== "versions") {
          if (!snap.dataset.id) return;
          deps.onSelectPreview(snap.dataset.id);
        } else {
          deps.onSelectVersion(snap.dataset.version ? Number(snap.dataset.version) : null);
        }
        shell.close();
      });
    },
  });
}
