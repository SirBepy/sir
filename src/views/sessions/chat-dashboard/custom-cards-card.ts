// The cards chats made for a project (the `dashboard_card` tool), on the merged project page (mock "Project page additions", Joe,
// 2026-12-30). Each is its own card in the right column under the Ship card, drawn with the old page's own card body
// (project-dashboard/dash-cards.ts: stats, list rows, progress, headline, run button, or a sandboxed html frame). Owns its DOM inside
// the zone's `.cc-host` and patches it with lit, so a refresh or pager click never reloads an html card's frame. A card older than its
// refresh interval re-runs itself while the page is open, as on the old page.

import "../project-dashboard/pd-dashboard.css";
import "../project-dashboard/pd-cards.css";
import "./custom-cards-card.css";
import { html, nothing, render, type TemplateResult } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import type { CustomCardsState } from "../../../shared/chat/dashboard/dashboard-model";
import { invoke } from "../../../shared/ipc";
import { api } from "../../../shared/api";
import { showToast } from "../../../shared/toast";
import { cardBody } from "../project-dashboard/dash-cards";
import { cardRefreshSecs, fetchedLabel, staleCardIds } from "../project-dashboard/format";
import { startCardChat } from "../project-dashboard/dash-actions";
import type { CardBodyCtx } from "../project-dashboard/dash-parts";
import type { CardResult, CardView } from "../project-dashboard/types";

/** How often the open page looks for a card past its refresh interval (the old page's own sweep). */
export const CARD_STALE_CHECK_MS = 60_000;

export class CustomCardsCard {
  private host: HTMLElement | null = null;
  private state: CustomCardsState | null = null;
  private cwd = "";
  private name = "";
  /** Results fetched here, newer than the snapshot's: the snapshot is re-read only every couple of minutes. */
  private fresh = new Map<string, CardResult>();
  private refreshing = new Set<string>();
  /** The pager page per card, in memory only: one click to redo. */
  private pages = new Map<string, number>();
  /** When each card was last auto-run, so a card that failed waits its own interval before the next try. */
  private lastAuto = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  private readonly ctx: CardBodyCtx = {
    pages: this.pages,
    act: {
      // The message embeds third-party card text, so startCardChat opens a plain chat that never inherits auto-accept.
      runCardAction: (_anchor, message) => { void startCardChat({ leave: () => {} }, { cwd: this.cwd, name: this.name }, message); },
      openUrl: (url) => { void api.openExternal(url).catch((err) => showToast(`Could not open the link: ${String(err)}`)); },
      setPage: (key, page) => { this.pages.set(key, Math.max(0, page)); this.paint(); },
    },
  };

  /** The zone is drawn: paint its host (the same host again patches in place). */
  update(host: HTMLElement, state: CustomCardsState, cwd: string, name: string): void {
    if (cwd !== this.cwd) {
      this.fresh.clear();
      this.refreshing.clear();
      this.pages.clear();
      this.lastAuto.clear();
    }
    this.host = host;
    this.state = state;
    this.cwd = cwd;
    this.name = name;
    this.paint();
    this.timer ??= setInterval(() => this.tick(), CARD_STALE_CHECK_MS);
    void this.sweep();
  }

  /** The zone is gone (another page, the phone layout). */
  detach(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    if (this.host) render(nothing, this.host);
    this.host = null;
    this.state = null;
  }

  /** The cards with whichever result is newest: a refresh here, or the snapshot's. */
  private views(): CardView[] {
    // The generated card types are loose strings where the page's own (project-dashboard/types.ts) narrows a tone to a union; the
    // daemon only writes the narrow values, which types.ts asserts it fits.
    const cards = (this.state?.cards ?? []) as unknown as CardView[];
    return cards.map((v) => {
      const f = this.fresh.get(v.config.id);
      return f && (!v.result || f.fetched_at_ms >= v.result.fetched_at_ms) ? { ...v, result: f } : v;
    });
  }

  private tick(): void {
    if (!this.host?.isConnected) { this.detach(); return; }
    // The "fetched 5m ago" words age with the clock: repainting patches only the text that changed.
    this.paint();
    void this.sweep();
  }

  /** One card at a time, never one already refreshing, and a failed card waits its own interval. */
  private async sweep(): Promise<void> {
    if (this.sweeping || !this.host) return;
    this.sweeping = true;
    const cwd = this.cwd;
    try {
      for (const id of staleCardIds(this.views())) {
        // A switch to another project mid-sweep ends this one: the rest of its ids are the old project's, and the new
        // project's own sweep starts at the next derive or tick.
        if (!this.host?.isConnected || this.cwd !== cwd) return;
        const cfg = this.views().find((v) => v.config.id === id)?.config;
        if (!cfg?.enabled || this.refreshing.has(id)) continue;
        const tried = this.lastAuto.get(id);
        if (tried && Date.now() - tried < cardRefreshSecs(cfg.refresh_secs) * 1000) continue;
        await this.refresh(id, false);
      }
    } finally { this.sweeping = false; }
  }

  private async refresh(id: string, manual: boolean): Promise<void> {
    if (this.refreshing.has(id)) return;
    const cwd = this.cwd;
    // Marked for a manual run too: a card whose run keeps failing must not be re-run by every derive's sweep.
    this.lastAuto.set(id, Date.now());
    this.refreshing.add(id);
    this.paint();
    try {
      const result = await invoke<CardResult>("dashboard_card_refresh", { id });
      if (cwd === this.cwd && result) this.fresh.set(id, result);
    } catch (err) {
      if (manual) showToast(`Could not refresh the card: ${String(err)}`);
      else console.warn("[custom-cards] card auto-refresh failed", id, err);
    } finally {
      if (cwd === this.cwd) this.refreshing.delete(id);
      this.paint();
    }
  }

  private paint(): void {
    if (!this.host || !this.state) return;
    render(html`${repeat(this.views(), (v) => v.config.id, (v) => this.card(v))}`, this.host);
  }

  private card(v: CardView): TemplateResult {
    const id = v.config.id;
    const busy = this.refreshing.has(id);
    const { body, pager } = cardBody(this.ctx, v);
    const when = v.result ? fetchedLabel(v.result.fetched_at_ms) : "";
    return html`<section class="cdash-zone cdash-card cc-card" data-card-id=${id}>
      <h4 class="cdash-h"><i class="ph ph-squares-four"></i><span class="cdash-h-t">${v.config.title}</span>
        <span class="cdash-count cc-tools"><span class="pd-fetched">${when}</span>${pager}
          <button type="button" class="pd-ib sm ${busy ? "is-spinning" : ""}" title="Refresh" ?disabled=${busy}
            @click=${() => { void this.refresh(id, true); }}><i class="ph ph-arrows-clockwise"></i></button></span></h4>
      ${body}
    </section>`;
  }
}
