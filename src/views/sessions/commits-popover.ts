/**
 * The git chip's popover: the chat's branch as a paged list of commits, pushed
 * and unpushed marked. A row opens that commit in Code mode; hovering a row
 * swaps its age for the absolute time and shows copy buttons for the hash and
 * the subject. Push, pull and branch switching live in Code mode only.
 * The list itself is `CommitsPane`, shared with the group popover.
 */

import { escapeHtml } from "../../shared/escape-html";
import { openInCodeMode } from "../../shared/chat/code-mode-bridge";
import { PopoverShell } from "./statusbar-popover-shell";
import { CommitsPane } from "./commits-pane";
import "./commits-popover.css";

export class CommitsPopover {
  private shell = new PopoverShell();
  private anchor: HTMLElement | null = null;
  private pane = new CommitsPane({
    paint: (html, wire) => this.paint(html, wire),
    header: (cwd) => this.header(cwd),
    onOpen: (sha, title) => {
      this.close();
      openInCodeMode({ kind: "commit", sha, title });
    },
  });

  get isOpen(): boolean { return this.shell.isOpen; }

  open(anchor: HTMLElement, cwd: string, sessionId: string | null = null): void {
    this.anchor = anchor;
    this.pane.open(cwd, sessionId);
  }

  close(): void {
    this.shell.close();
    this.reset();
  }

  private reset(): void {
    this.anchor = null;
    this.pane.close();
  }

  reanchor(anchor: HTMLElement): void {
    this.anchor = anchor;
    this.shell.reanchor(anchor);
  }

  private paint(html: string, wire: (el: HTMLElement) => void): void {
    if (!this.anchor) return;
    // A session switch can detach the chip mid-fetch; placing against a
    // detached node parks the popover in the window's top-left corner.
    if (!this.anchor.isConnected) { this.close(); return; }
    // A dismissal by outside click or Escape also ends the read, so a page landing later cannot reopen it.
    this.shell.open(this.anchor, html, { className: "cp-popover", wire, onClose: () => this.reset() });
  }

  private header(cwd: string): string {
    const repo = cwd.split(/[\\/]+/).filter(Boolean).pop() ?? "";
    return `<div class="cp-header"><i class="ph ph-git-commit"></i>Commits${repo ? ` &mdash; ${escapeHtml(repo)}` : ""}</div>`;
  }
}
