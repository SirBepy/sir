/**
 * The popover of a group's combined git chip: the group's repos down the left (each with
 * its commits to push and pull and its uncommitted files, the branch under them, muted
 * when there is nothing to do), the picked repo's commits on the right. It opens on the
 * repo with something to push. On a phone the two stack. Opens in the shared chip-popover
 * shell, which keeps it under the chip and inside the window; the commit list is
 * `CommitsPane`, the single-repo popover's own.
 */

import { escapeHtml } from "../../shared/escape-html";
import { monogramHue } from "../../shared/monogram";
import { PopoverShell } from "./statusbar-popover-shell";
import { CommitsPane } from "./commits-pane";
import { repoHasChanges, type GroupGitRow, type GroupGitView } from "./group-git";
import "./commits-popover.css";
import "./group-git-popover.css";

const DASH = `<span class="gg-nil">-</span>`;

/** The repo the popover opens on: the first with commits to push, else the first with any
 *  change, else the first. Rows are in the group's order, home repo first. */
export function initialRepoId(rows: readonly GroupGitRow[]): string | null {
  const pick = rows.find((r) => (r.info?.ahead ?? 0) > 0) ?? rows.find(repoHasChanges) ?? rows[0];
  return pick?.id ?? null;
}

/** "↑1 · 1 changed": what a repo has to push, pull and commit; empty when nothing. */
export function repoCountsHtml(r: GroupGitRow): string {
  const ahead = r.info?.ahead ?? 0;
  const behind = r.info?.behind ?? 0;
  const parts: string[] = [];
  if (ahead > 0) parts.push(`<span class="gg-up">↑${ahead}</span>`);
  if (behind > 0) parts.push(`<span class="gg-down">↓${behind}</span>`);
  if (r.dirty && r.dirty > 0) parts.push(`${r.dirty} changed`);
  return parts.join(" · ");
}

function repoRowHtml(r: GroupGitRow, on: boolean): string {
  const branch = r.info?.branch ? `<i class="ph ph-git-branch"></i>${escapeHtml(r.info.branch)}` : DASH;
  const noUp = r.info?.branch && r.info.ahead === null && r.info.behind === null;
  const cls = `gg-rrow${on ? " is-on" : ""}${repoHasChanges(r) ? "" : " is-clean"}`;
  return `<button type="button" class="${cls}" data-repo="${escapeHtml(r.id)}" aria-pressed="${on}"${noUp ? ` title="No upstream branch"` : ""}>`
    + `<span class="gg-rtop"><span class="gg-repo" style="--gg-h:hsl(${monogramHue(r.path)} 48% 48%)">${escapeHtml(r.name)}</span>`
    + `<span class="gg-rn">${repoCountsHtml(r)}</span></span>`
    + `<span class="gg-rbr">${branch}</span></button>`;
}

export class GroupGitPopover {
  private shell = new PopoverShell();
  private anchor: HTMLElement | null = null;
  private view: GroupGitView | null = null;
  private sel: string | null = null;
  private root: HTMLElement | null = null;
  private pane = new CommitsPane({
    paint: (html, wire) => this.paintMain(html, wire),
    header: (cwd) => this.header(cwd),
  });

  get isOpen(): boolean { return this.shell.isOpen; }

  /** Opens, or refreshes in place when already open (a refresh landed, or the chip row was
   *  repainted under a new anchor): the picked repo and the commit list stay as they are, only
   *  the repo list and the counts are patched. */
  open(anchor: HTMLElement, view: GroupGitView): void {
    this.view = view;
    if (!this.sel || !view.rows.some((r) => r.id === this.sel)) this.sel = initialRepoId(view.rows);
    this.anchor = anchor;
    if (this.shell.isOpen) {
      this.shell.reanchor(anchor);
      this.patch();
      return;
    }
    // An outside click or Escape closes the shell alone; the state goes with it so the next open starts fresh.
    this.shell.open(anchor, this.frameHtml(view), { className: "gg-popover gg-split", wire: (el) => this.wire(el), onClose: () => this.reset() });
    this.pickFolder();
  }

  reanchor(anchor: HTMLElement): void {
    this.shell.reanchor(anchor);
  }

  close(): void {
    this.shell.close();
    this.reset();
  }

  private reset(): void {
    this.pane.close();
    this.anchor = null;
    this.view = null;
    this.sel = null;
    this.root = null;
  }

  private selected(): GroupGitRow | null {
    return this.view?.rows.find((r) => r.id === this.sel) ?? null;
  }

  private frameHtml(view: GroupGitView): string {
    return `<div class="gg-repos"><div class="gg-rtitle">Repos</div>${view.rows.map((r) => repoRowHtml(r, r.id === this.sel)).join("")}</div>`
      + `<div class="gg-main"></div>`;
  }

  private wire(el: HTMLElement): void {
    this.root = el;
    el.querySelector(".gg-repos")?.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[data-repo]");
      if (!row?.dataset.repo || row.dataset.repo === this.sel) return;
      this.sel = row.dataset.repo;
      this.markPicked();
      this.pickFolder();
    });
  }

  /** Moves the picked mark in place. The clicked row must stay in the document: the shell's
   *  outside-click check runs after this handler and would read a replaced row as a click
   *  outside, closing the popover. */
  private markPicked(): void {
    this.root?.querySelectorAll<HTMLElement>("[data-repo]").forEach((b) => {
      const on = b.dataset.repo === this.sel;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }

  /** Points the commit list at the picked repo's folder. */
  private pickFolder(): void {
    const row = this.selected();
    if (row) this.pane.open(row.path);
    else this.pane.close();
  }

  private paintMain(html: string, wire: (el: HTMLElement) => void): void {
    // A chip repainted mid-read leaves the popover standing; one whose chip is gone is not drawn into.
    const main = this.anchor?.isConnected ? this.root?.querySelector<HTMLElement>(".gg-main") : null;
    if (!main) return;
    main.innerHTML = html;
    wire(main);
    this.shell.reanchor();
  }

  private header(cwd: string): string {
    const row = this.selected();
    const name = row?.name ?? cwd.split(/[\\/]+/).filter(Boolean).pop() ?? "";
    return `<div class="cp-header gg-head"><i class="ph ph-git-commit"></i>Commits &mdash; ${escapeHtml(name)}`
      + `<span class="gg-hsub">${row ? repoCountsHtml(row) : ""}</span></div>`;
  }

  private patchRepos(): void {
    const box = this.root?.querySelector<HTMLElement>(".gg-repos");
    if (!box || !this.view) return;
    // The rows are replaced, so a keyboard user's focus is handed to the same repo's new row.
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-repo]")?.dataset.repo;
    const list = this.view.rows.map((r) => repoRowHtml(r, r.id === this.sel)).join("");
    box.innerHTML = `<div class="gg-rtitle">Repos</div>${list}`;
    if (focused && box.contains(document.activeElement) === false) {
      Array.from(box.querySelectorAll<HTMLElement>("[data-repo]")).find((b) => b.dataset.repo === focused)?.focus();
    }
  }

  private patch(): void {
    this.patchRepos();
    const sub = this.root?.querySelector<HTMLElement>(".gg-hsub");
    const row = this.selected();
    if (sub && row) sub.innerHTML = repoCountsHtml(row);
    // A selected repo that left the group picks the first again, so the right side follows.
    if (row && this.pane.folder !== row.path) this.pickFolder();
  }
}
