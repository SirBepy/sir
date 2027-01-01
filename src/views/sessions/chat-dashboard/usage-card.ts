// The Jarvis chat's Usage card: one row per subscription with its dial and the real figures beside it (percent used and
// time to reset for the 5-hour and the 7-day limit), and a tooltip on every part that says what it means (usage-tips.ts).
// On the phone it is the Dashboard page's only card (docs/design/phone-tabs/). The figures come from the window's shared
// usage source (usage-source.ts).
// Owns its DOM inside the zone's `.ug-host` and patches it in place: a poll rewrites only the text and style that changed,
// so nothing under the pointer is rebuilt and no animation replays.

import "./usage-card.css";
import "../../overlay/overlay.css";
import { api } from "../../../shared/api";
import { getSettings } from "../../../shared/state";
import { usageSource, type UsageSnapshot } from "../usage-source";
import { patchUsageRows, usageRowsHtml } from "../usage-dials";
import { attachUsageTips, type UsageTips } from "./usage-tips";

const SKELETON_ROWS = 3;

const SKELETON_ROW = '<div class="ug-skel-row"><span class="ug-skel-dial v-skeleton"></span><span class="ug-skel-lines"><span class="v-skeleton"></span><span class="v-skeleton"></span><span class="v-skeleton"></span></span></div>';

export class UsageCard {
  private host: HTMLElement | null = null;
  private stopSource: (() => void) | null = null;
  private tips: UsageTips | null = null;
  private readonly wired = new WeakSet<HTMLElement>();

  /** The zone is drawn: fill its host (once per host) and keep it current. */
  update(host: HTMLElement): void {
    if (this.host === host) return;
    this.detach();
    this.host = host;
    const card = host.closest<HTMLElement>(".cdash-usage");
    if (card) {
      this.tips = attachUsageTips(card);
      if (!this.wired.has(card)) {
        this.wired.add(card);
        card.addEventListener("click", (e) => this.onClick(e));
      }
    }
    this.stopSource = usageSource().subscribe((snap) => this.paint(snap));
  }

  /** The zone is gone (another chat, the phone layout). */
  detach(): void {
    this.stopSource?.();
    this.stopSource = null;
    this.tips?.destroy();
    this.tips = null;
    this.host = null;
  }

  /** Called when the dashboard is parked (chat-dashboard.ts): a card taken off screen under the pointer gets no
   *  pointerleave, so an open tooltip would stay up over the next chat. The name is from when the card ticked its countdowns. */
  stopTick(): void {
    this.tips?.hide();
  }

  private paint(snap: UsageSnapshot | null): void {
    const host = this.host;
    if (!host) return;
    if (!snap) {
      // A first read that failed with nothing cached: say so, never a placeholder that promises figures forever. The
      // poll tries again and paints the rows when it can.
      if (usageSource().settled()) {
        host.innerHTML = `<p class="ug-none">Usage did not load. Trying again every minute.</p>`;
        return;
      }
      // Until the first figures (cache first): one placeholder row per account, at a row's size, never an empty card.
      if (!host.querySelector(".ug-skel")) {
        host.innerHTML = `<div class="ug-list ug-skel" aria-busy="true" aria-label="Loading usage">${SKELETON_ROW.repeat(SKELETON_ROWS)}</div>`;
      }
      return;
    }
    if (!snap.accounts.length) {
      host.innerHTML = `<p class="ug-none">No accounts yet. Add one in Settings.</p>`;
      return;
    }
    let list = host.querySelector<HTMLElement>(".ug-list");
    if (!list) {
      host.innerHTML = `<div class="ug-list"></div>`;
      list = host.querySelector<HTMLElement>(".ug-list")!;
    }
    // The placeholders and the rows share one box, so patchUsageRows plays the rows' entrance over the placeholders.
    list.classList.remove("ug-skel");
    list.removeAttribute("aria-busy");
    list.removeAttribute("aria-label");
    patchUsageRows(list, usageRowsHtml(snap, getSettings()));
    this.tips?.refresh();
  }

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    // A dial: reads that account's figures again now, as a click on the tray's dial does.
    const row = target?.closest<HTMLElement>(".ug-dial")?.closest<HTMLElement>(".ug-acct");
    const id = row?.dataset["accId"];
    if (!row || !id || row.classList.contains("is-refreshing")) return;
    row.classList.add("is-refreshing");
    const reread = row.dataset["kind"] === "provider" ? Promise.resolve() : api.refreshUsageLive(id).then(() => undefined);
    void reread
      .catch((err) => console.error("usage-card: refresh failed", err))
      .then(() => usageSource().refresh())
      .finally(() => this.host?.querySelector(`.ug-acct[data-acc-id="${CSS.escape(id)}"]`)?.classList.remove("is-refreshing"));
  }
}
