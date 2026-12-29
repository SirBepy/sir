// The head of a project's page (project-page.ts): a back arrow to Jarvis, the project's face and name, and a menu holding the
// project settings, which open in a popup instead of a side rail (Joe, 2026-12-29: "myb 3 dots has settings inside of it").

import { invoke } from "../../../shared/ipc";
import { showToast } from "../../../shared/toast";
import { getSettings } from "../../../shared/state";
import { renderAvatar, hydrateProjectTechIcons } from "../../../shared/projects";
import type { ProjectScope } from "../../../shared/chat/dashboard/project-scope";
import { createMoreMenu } from "../more-menu-base";

// The popups are loaded when a row is picked: project-config reaches the whole chat pane, which this card is part of.
const config = (): Promise<typeof import("../project-dashboard/project-config")> => import("../project-dashboard/project-config");

/** The daemon commands that open a project's folder (the old page's OPEN_COMMANDS, which cannot be imported here: its module reaches the pane). */
const OPEN_COMMANDS = { vscode: "open_in_vscode", terminal: "open_terminal_in_directory", explorer: "open_in_explorer" } as const;

interface Item { icon: string; label: string; run: () => void }

const menu = createMoreMenu<[Item[]]>({
  build: (m, close, items) => {
    for (const it of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "smore-item";
      b.innerHTML = `<i class="ph ph-${it.icon}"></i><span></span>`;
      b.querySelector("span")!.textContent = it.label;
      b.onclick = () => { close(); it.run(); };
      m.appendChild(b);
    }
  },
});

/** What the menu offers: the project's settings first, then its folder's openers, then the old stats page (its todos, ship
 *  state, usage and charts have no place on the new page yet). */
export function scopeMenuItems(scope: ProjectScope, onStats: () => void): Item[] {
  const open = (kind: keyof typeof OPEN_COMMANDS): void => {
    void invoke<void>(OPEN_COMMANDS[kind], { path: scope.cwd }).catch((err) => showToast(`Could not open ${scope.name}: ${String(err)}`));
  };
  return [
    { icon: "gear", label: "Project settings...", run: () => void config().then((m) => m.openProjectSettingsModal(scope.cwd)) },
    { icon: "pencil-simple", label: "Rename project...", run: () => void config().then((m) => m.openRenameModal(scope.cwd, () => { /* the page reads the name on its next draw */ })) },
    { icon: "user-circle", label: "Character...", run: () => void config().then((m) => m.openCharacterModal(scope.cwd)) },
    { icon: "code", label: "Open in VS Code", run: () => open("vscode") },
    { icon: "terminal-window", label: "Open a terminal here", run: () => open("terminal") },
    { icon: "folder-open", label: "Show in Explorer", run: () => open("explorer") },
    { icon: "chart-bar", label: "Project stats", run: onStats },
  ];
}

export interface ScopeHeadDeps {
  back(): void;
  stats(): void;
}

/** Fills `el` for `scope`, or hides it for none. Redrawn only when the project changes, so an open menu is never rebuilt. */
export function renderScopeHead(el: HTMLElement, scope: ProjectScope | null, deps: ScopeHeadDeps): void {
  const key = scope ? `${scope.projectId}|${scope.name}` : "";
  if (el.dataset.scope === key) return;
  el.dataset.scope = key;
  el.hidden = !scope;
  if (!scope) { el.replaceChildren(); return; }
  const avatar = getSettings()?.projects?.find((p) => p.path === scope.cwd)?.avatar;
  el.innerHTML = `<button type="button" class="cds-ib" data-scope-btn="back" title="Back to Jarvis"><i class="ph ph-arrow-left"></i></button>`
    + `<div class="cds-face">${renderAvatar(avatar, scope.cwd)}</div><h3 class="cds-name"></h3><span class="cds-grow"></span>`
    + `<button type="button" class="cds-ib" data-scope-btn="menu" title="More"><i class="ph ph-dots-three-vertical"></i></button>`;
  el.querySelector(".cds-name")!.textContent = scope.name;
  el.querySelector<HTMLButtonElement>("[data-scope-btn='back']")!.onclick = () => deps.back();
  el.querySelector<HTMLButtonElement>("[data-scope-btn='menu']")!.onclick = (e) => {
    menu.toggle(e.currentTarget as HTMLElement, scopeMenuItems(scope, deps.stats));
  };
  void hydrateProjectTechIcons(el);
}
