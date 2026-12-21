/**
 * The paged commit list of one folder, shared by the git chip's commits popover and
 * the group popover's right side. It owns the history state, the paging on scroll,
 * the row markup and its copy buttons; where the html lands is the host's business
 * (`paint`), so each host keeps its own frame.
 */

import { escapeHtml } from "../../shared/escape-html";
import { timeAgo } from "../../shared/time";
import { loadCommitHistoryPage } from "./code-mode/data";
import type { CommitHistoryEntry } from "../../types/ipc.generated";

/** Distance from the list's bottom edge that triggers the next page. */
const LOAD_MARGIN_PX = 48;

export interface CommitsPaneHooks {
  /** Draws `html` and calls `wire` with the element that now holds it (the list is inside). */
  paint(html: string, wire: (el: HTMLElement) => void): void;
  /** The header's html for `cwd`. */
  header(cwd: string): string;
  /** A click or Enter on a row. Absent: the rows are plain text with copy buttons. */
  onOpen?: (sha: string, title: string) => void;
}

export class CommitsPane {
  private cwd: string | null = null;
  // Set when the chat is hosted on a paired peer machine (G10 in
  // docs/multi-machine.md): sent alongside `cwd` on every `get_commit_history`
  // page so the daemon forwards the read to the owning peer.
  private sessionId: string | null = null;
  private popEl: HTMLElement | null = null;

  private history: CommitHistoryEntry[] = [];
  private historyLoaded = false;
  private historyMore = false;
  private historyLoading = false;
  /** Increments each reset() call; a page from a superseded open() can't append. */
  private historyGen = 0;

  constructor(private hooks: CommitsPaneHooks) {}

  get folder(): string | null { return this.cwd; }

  open(cwd: string, sessionId: string | null = null): void {
    this.cwd = cwd;
    this.sessionId = sessionId;
    this.reset();
    this.repaint();
    void this.loadPage();
  }

  close(): void {
    this.cwd = null;
    this.sessionId = null;
    this.popEl = null;
    this.reset();
  }

  /** Draws the pane again from what it already read, no new page. */
  repaint(): void {
    if (!this.cwd) return;
    this.hooks.paint(this.buildHtml(this.cwd), (el) => this.wire(el));
  }

  private reset(): void {
    this.history = [];
    this.historyLoaded = false;
    this.historyMore = false;
    this.historyLoading = false;
    this.historyGen++;
  }

  private wire(el: HTMLElement): void {
    this.popEl = el;
    const list = el.querySelector<HTMLElement>(".cp-list");
    if (!list) return;
    // A copy button sits inside the row, so it must not also open the commit.
    const activate = (e: Event) => {
      const target = e.target as Element;
      if (target.closest(".cp-copy")) return;
      const row = target.closest<HTMLElement>(".cp-row[data-sha]");
      if (!row?.dataset.sha || !this.hooks.onOpen) return;
      e.preventDefault();
      e.stopPropagation();
      this.hooks.onOpen(row.dataset.sha, row.dataset.title ?? row.dataset.sha);
    };
    list.addEventListener("click", (e) => {
      const copy = (e.target as Element).closest<HTMLElement>(".cp-copy");
      if (!copy) return;
      e.stopPropagation();
      void navigator.clipboard?.writeText(copy.dataset.copy ?? "").catch(() => {});
    });
    list.addEventListener("click", activate);
    list.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") activate(e);
    });
    list.addEventListener("scroll", () => {
      if (list.scrollTop + list.clientHeight >= list.scrollHeight - LOAD_MARGIN_PX) void this.loadPage();
    });
    this.fillViewport(list);
  }

  /** A page that doesn't overflow the list never emits a scroll event, so the
   *  next page would be unreachable. clientHeight is 0 pre-layout (and in
   *  jsdom), where "not scrollable" is meaningless - skip rather than spin. */
  private fillViewport(list: HTMLElement): void {
    if (!this.historyMore || this.historyLoading) return;
    if (list.clientHeight <= 0) return;
    if (list.scrollHeight <= list.clientHeight + LOAD_MARGIN_PX) void this.loadPage();
  }

  /** Appends the next page in place, so the scroll position that asked for it holds.
   *  Shares Code mode's page loader but not its loadOlderCommits state: that one
   *  keeps only pushed commits below the unpushed rows, this list shows every commit. */
  private async loadPage(): Promise<void> {
    if (this.historyLoading || !this.cwd) return;
    if (this.historyLoaded && !this.historyMore) return;
    const cwd = this.cwd;
    const gen = this.historyGen;
    const offset = this.history.length;
    this.historyLoading = true;
    this.paintSentinel();
    try {
      const page = await loadCommitHistoryPage(cwd, offset, this.sessionId);
      if (this.cwd !== cwd || this.historyGen !== gen) return;
      this.historyLoading = false;
      this.historyMore = page.has_more;
      this.history = this.history.concat(page.entries);
      if (!this.historyLoaded) {
        this.historyLoaded = true;
        this.repaint();
      } else {
        this.appendRows(page.entries);
      }
    } catch (err) {
      if (this.cwd !== cwd || this.historyGen !== gen) return;
      this.historyLoading = false;
      this.historyLoaded = true;
      this.historyMore = false;
      console.error("[commits-popover] get_commit_history failed", err);
      this.repaint();
    }
  }

  private appendRows(entries: CommitHistoryEntry[]): void {
    const list = this.popEl?.querySelector<HTMLElement>(".cp-list");
    if (!list) { this.repaint(); return; }
    list.querySelector(".cp-sentinel")?.remove();
    list.insertAdjacentHTML("beforeend", entries.map((c) => this.rowHtml(c)).join("") + this.sentinelHtml());
    this.fillViewport(list);
  }

  private paintSentinel(): void {
    this.popEl?.querySelector<HTMLElement>(".cp-list .cp-sentinel")?.replaceWith(this.sentinelEl());
  }

  private sentinelEl(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.innerHTML = this.sentinelHtml();
    return wrap.firstElementChild as HTMLElement;
  }

  rowHtml(c: CommitHistoryEntry): string {
    const state = c.pushed ? "pushed" : "unpushed";
    const icon = c.pushed ? "ph-check" : "ph-arrow-up";
    const ms = Number(c.timestamp) * 1000;
    const hasTime = Number(c.timestamp) > 0;
    const age = hasTime ? timeAgo(new Date(ms).toISOString()) : "";
    const abs = hasTime ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
    const mark = c.pushed ? "Pushed to upstream" : "Not pushed yet";
    // A row that opens something is a button; one that only reads is not announced as one.
    const press = this.hooks.onOpen ? ` role="button" tabindex="0"` : ` tabindex="0"`;
    return `<div class="cp-row ${state}${this.hooks.onOpen ? "" : " is-static"}"${press} data-sha="${escapeHtml(c.short_sha)}" data-title="${escapeHtml(c.message)}">`
      + `<i class="ph ${icon} cp-mark" title="${mark}"></i>`
      + `<span class="cp-sha">${escapeHtml(c.short_sha)}</span>`
      + `<span class="cp-msg">${escapeHtml(c.message)}</span>`
      + `<span class="cp-age">${escapeHtml(age)}</span>`
      + `<span class="cp-abs">${escapeHtml(abs)}</span>`
      + `<span class="cp-tools">`
      + `<button class="cp-copy" data-copy="${escapeHtml(c.short_sha)}" title="Copy hash" aria-label="Copy hash"><i class="ph ph-hash"></i></button>`
      + `<button class="cp-copy" data-copy="${escapeHtml(c.message)}" title="Copy name" aria-label="Copy name"><i class="ph ph-copy"></i></button>`
      + `</span></div>`;
  }

  private sentinelHtml(): string {
    if (this.historyLoading) {
      return `<div class="cp-sentinel loading"><i class="ph ph-spinner-gap cp-spin"></i></div>`;
    }
    if (this.historyMore) return `<div class="cp-sentinel"></div>`;
    return `<div class="cp-sentinel end">End of history</div>`;
  }

  private buildHtml(cwd: string): string {
    const header = this.hooks.header(cwd);
    if (!this.historyLoaded) {
      return header + `<div class="cp-empty"><i class="ph ph-spinner-gap cp-spin"></i> Loading commits&hellip;</div>`;
    }
    if (this.history.length === 0) {
      return header + `<div class="cp-empty">No commits on this branch yet</div>`;
    }
    return header + `<div class="cp-list">${this.history.map((c) => this.rowHtml(c)).join("")}${this.sentinelHtml()}</div>`;
  }
}
