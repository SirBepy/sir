// The Projects card's right-click menu on a project row: open the project, start a chat in it, its settings, an
// "Open in" flyout (editor, terminal, file manager) and its folder path. Each action is the one the project page
// already offers (project-dashboard/dash-menu.ts, dash-actions.ts); this file only decides which apply to a row.
// A project on a paired machine offers only what works from here (its chat, a new chat on that machine): its
// folder and settings live on the other PC. A group's home row stands for the group, so its editor entry opens
// every member repo.

import { invoke } from "../../../shared/ipc";
import { showToast } from "../../../shared/toast";
import { isRemote } from "../../../shared/transport";
import { pointAt } from "../../../shared/point-anchor";
import type { JarvisProject } from "../../../shared/chat/dashboard/jarvis-model";
import { createMoreMenu } from "../more-menu-base";
import { positionSubmenu } from "../position-dropdown";
import { resolveNewChatConfig } from "../new-chat-config";
import { state } from "../state";
import { openProjectSettingsModal } from "../project-dashboard/project-config";
import "./projects-card-menu.css";

export interface MenuItem {
  icon: string;
  label: string;
  run?: () => void;
  /** A flyout: the item opens these beside itself instead of running. */
  sub?: readonly MenuItem[];
}
/** A null entry draws a divider. */
export type MenuEntry = MenuItem | null;

export interface ProjectMenuDeps {
  /** Opens the project's own chat (the card's Open button does the same). */
  open(): void;
}

const OPEN_COMMANDS = { vscode: "open_in_vscode", terminal: "open_terminal_in_directory", explorer: "open_in_explorer" } as const;

async function openIn(kind: keyof typeof OPEN_COMMANDS, p: JarvisProject): Promise<void> {
  try {
    await invoke<void>(OPEN_COMMANDS[kind], { path: p.cwd });
  } catch (err) {
    showToast(`Could not open ${p.name}: ${String(err)}`);
  }
}

async function openGroupInVSCode(groupId: string): Promise<void> {
  try {
    await invoke<void>("open_group_in_vscode", { groupId });
  } catch (err) {
    showToast(`Could not open the group in VS Code: ${String(err)}`);
  }
}

async function newChat(p: JarvisProject): Promise<void> {
  try {
    const config = await resolveNewChatConfig(p.cwd, p.machineId);
    state.launchNewChatCallback?.({ path: p.cwd, name: p.group?.name ?? p.name }, config);
  } catch (err) {
    showToast(`Could not start the chat: ${String(err)}`);
  }
}

function copyPath(p: JarvisProject): void {
  void navigator.clipboard.writeText(p.cwd).then(
    () => showToast("Copied the path"),
    (err) => showToast(`Could not copy: ${String(err)}`),
  );
}

/** What the menu offers for one project row. `remote` is this window being a phone: no desktop app to open. */
export function projectMenuEntries(p: JarvisProject, deps: ProjectMenuDeps, remote: boolean = isRemote()): MenuEntry[] {
  const out: MenuEntry[] = [
    { icon: "arrow-square-out", label: "Open project", run: deps.open },
    { icon: "plus", label: "New chat", run: () => void newChat(p) },
  ];
  if (remote || p.machineId) return out;
  out.push(
    { icon: "gear", label: "Project settings...", run: () => openProjectSettingsModal(p.cwd) },
    null,
    {
      icon: "folder-open", label: "Open in",
      sub: [
        p.group
          ? { icon: "code", label: "VS Code, all repos", run: () => void openGroupInVSCode(p.group!.id) }
          : { icon: "code", label: "VS Code", run: () => void openIn("vscode", p) },
        { icon: "terminal-window", label: "Terminal", run: () => void openIn("terminal", p) },
        { icon: "folder-open", label: "Explorer", run: () => void openIn("explorer", p) },
      ],
    },
    { icon: "copy", label: "Copy path", run: () => copyPath(p) },
  );
  return out;
}

let flyout: HTMLElement | null = null;
let flyOwner: HTMLElement | null = null;

function closeFlyout(): void {
  flyout?.remove();
  flyout = null;
  flyOwner?.setAttribute("aria-expanded", "false");
  flyOwner = null;
}

function itemButton(it: MenuItem): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "smore-item";
  b.setAttribute("role", "menuitem");
  b.innerHTML = `<i class="ph ph-${it.icon}" aria-hidden="true"></i><span></span>`;
  b.querySelector("span")!.textContent = it.label;
  return b;
}

const menu = createMoreMenu<[readonly MenuEntry[], string, boolean]>({
  className: "session-more-menu jpc-menu",
  position: { align: "left" },
  // The flyout is a sibling on the body (the menu clips its own overflow), so a press inside it is not outside.
  isOutside: (target, m, btn) => !m.contains(target) && !flyout?.contains(target) && target !== btn,
  beforeClose: closeFlyout,
  build(el, close, entries, label, focus) {
    el.setAttribute("role", "menu");
    el.setAttribute("aria-label", label);
    const openFlyout = (host: HTMLButtonElement, items: readonly MenuItem[], viaKey: boolean): void => {
      if (flyOwner === host) return;
      closeFlyout();
      const f = document.createElement("div");
      f.className = "session-more-menu jpc-menu jpc-flyout";
      f.setAttribute("role", "menu");
      for (const sub of items) {
        const b = itemButton(sub);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          close();
          sub.run?.();
        });
        f.appendChild(b);
      }
      // A pointer leaving for another top-level item closes it; moving into it keeps it.
      f.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft") return;
        e.preventDefault();
        e.stopPropagation();
        closeFlyout();
        host.focus();
      });
      document.body.appendChild(f);
      flyout = f;
      flyOwner = host;
      host.setAttribute("aria-expanded", "true");
      positionSubmenu(f, host);
      if (viaKey) f.querySelector<HTMLElement>(".smore-item")?.focus({ preventScroll: true });
    };
    for (const it of entries) {
      if (!it) {
        const hr = document.createElement("div");
        hr.className = "smore-sep";
        hr.setAttribute("role", "separator");
        el.appendChild(hr);
        continue;
      }
      const b = itemButton(it);
      const items = it.sub;
      if (items) {
        b.classList.add("smore-has-sub");
        b.setAttribute("aria-haspopup", "menu");
        b.setAttribute("aria-expanded", "false");
        b.insertAdjacentHTML("beforeend", `<i class="ph ph-caret-right smore-sub-caret" aria-hidden="true"></i>`);
        b.addEventListener("mouseenter", () => openFlyout(b, items, false));
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          openFlyout(b, items, e.detail === 0);
        });
        b.addEventListener("keydown", (e) => {
          if (e.key !== "ArrowRight") return;
          e.preventDefault();
          openFlyout(b, items, true);
        });
      } else {
        b.addEventListener("mouseenter", closeFlyout);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          close();
          it.run?.();
        });
      }
      el.appendChild(b);
    }
    if (focus) el.querySelector<HTMLElement>(".smore-item")?.focus({ preventScroll: true });
  },
});

export function closeProjectMenu(): void {
  menu.close();
}

/** Opens the menu at the click for a project row. The caller has already checked the click was on a row. */
export function openProjectMenu(e: MouseEvent, p: JarvisProject, deps: ProjectMenuDeps): void {
  e.preventDefault();
  menu.open(pointAt(e.clientX, e.clientY), projectMenuEntries(p, deps), p.group?.name ?? p.name, e.button !== 2);
}
