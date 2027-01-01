// The Jarvis chat's Usage card (agreed pictures docs/design/jarvis-home/4-usage-spot.png,
// 1-desktop-all-projects.png, 5-desktop-loading.png): the tray's dials, one per subscription, grouped by provider with
// its name, the reset popup on hover, and a chart button that opens the Dashboard view (the full usage page). On the
// phone it is the Dashboard page's only card (docs/design/phone-tabs/). The figures come from the window's shared
// usage source (usage-source.ts).
// Owns its DOM inside the zone's `.ug-host` and patches it in place: a poll swaps only the dials whose figures
// changed, so nothing under the pointer is rebuilt and no hover fade replays.

import "./usage-card.css";
import "../../overlay/overlay.css";
import { api } from "../../../shared/api";
import { getSettings } from "../../../shared/state";
import { showView } from "../../../shared/navigation";
import { cellHtml, tickOverlayResetPopups } from "../../../shared/usage-dial";
import { usageSource, type UsageSnapshot } from "../usage-source";
import { dialGroupsHtml, patchDials } from "../usage-dials";

/** The card's dials: the tray's own size, so the card reads as the tray's twin. */
const DIAL_SCALE = 1.15;
const SKELETON_DIALS = 3;
const RESET_TICK_MS = 1_000;

export class UsageCard {
  private host: HTMLElement | null = null;
  private stopSource: (() => void) | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private readonly wired = new WeakSet<HTMLElement>();

  /** The zone is drawn: fill its host (once per host) and keep it current. */
  update(host: HTMLElement): void {
    if (this.host === host) return;
    this.detach();
    this.host = host;
    const card = host.closest<HTMLElement>(".cdash-usage");
    if (card && !this.wired.has(card)) {
      this.wired.add(card);
      card.addEventListener("click", (e) => this.onClick(e));
      // The reset countdowns tick only while a dial can show them.
      card.addEventListener("pointerenter", () => this.startTick());
      card.addEventListener("pointerleave", () => this.stopTick());
    }
    this.stopSource = usageSource().subscribe((snap) => this.paint(snap));
    // A card drawn under a resting pointer gets no pointerenter.
    if (card?.matches(":hover")) this.startTick();
  }

  /** The zone is gone (another chat, the phone layout). */
  detach(): void {
    this.stopSource?.();
    this.stopSource = null;
    this.stopTick();
    this.host = null;
  }

  private paint(snap: UsageSnapshot | null): void {
    const host = this.host;
    if (!host) return;
    if (!snap) {
      // A first read that failed with nothing cached: say so, never a placeholder that promises figures forever. The
      // poll tries again and paints the dials when it can.
      if (usageSource().settled()) {
        host.innerHTML = `<p class="ug-none">Usage did not load. Trying again every minute.</p>`;
        return;
      }
      // Until the first figures (cache first): one placeholder per dial, at a dial's size, never an empty card.
      if (!host.querySelector(".ug-skel")) {
        host.innerHTML = `<div class="ug-dials ug-skel" aria-busy="true" aria-label="Loading usage">${Array.from({ length: SKELETON_DIALS }, () => '<span class="ug-skel-dial v-skeleton"></span>').join("")}</div>`;
      }
      return;
    }
    if (!snap.accounts.length) {
      host.innerHTML = `<p class="ug-none">No accounts yet. Add one in Settings.</p>`;
      return;
    }
    const settings = getSettings();
    // A Google or ChatGPT dial's click re-reads the daemon's own poll (data-kind "provider"), as in the tray.
    const html = dialGroupsHtml(snap, (r, provider) => cellHtml(r, settings, false, DIAL_SCALE, false, provider ? "provider" : ""), true);
    let dials = host.querySelector<HTMLElement>(".ug-dials");
    if (!dials) {
      host.innerHTML = `<div class="ug-dials"></div>`;
      dials = host.querySelector<HTMLElement>(".ug-dials")!;
    }
    // The placeholders and the dials share one box, so patchDials plays the dials' entrance over the placeholders.
    dials.classList.remove("ug-skel");
    dials.removeAttribute("aria-busy");
    dials.removeAttribute("aria-label");
    patchDials(dials, html);
    if (this.tick !== null) tickOverlayResetPopups(dials);
  }

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".ug-open")) {
      showView("dashboard");
      return;
    }
    // A dial: reads that account's figures again now, as a click on the tray's dial does.
    const cell = target?.closest<HTMLElement>(".oc-cell[data-acc-id]");
    const id = cell?.dataset["accId"];
    if (!cell || !id || cell.classList.contains("oc-refreshing")) return;
    cell.classList.add("oc-refreshing");
    const reread = cell.dataset["kind"] === "provider" ? Promise.resolve() : api.refreshUsageLive(id).then(() => undefined);
    void reread
      .catch((err) => console.error("usage-card: refresh failed", err))
      .then(() => usageSource().refresh())
      .finally(() => this.host?.querySelector(`.oc-cell[data-acc-id="${CSS.escape(id)}"]`)?.classList.remove("oc-refreshing"));
  }

  private startTick(): void {
    if (this.tick !== null || !this.host) return;
    tickOverlayResetPopups(this.host);
    this.tick = setInterval(() => {
      if (this.host) tickOverlayResetPopups(this.host);
    }, RESET_TICK_MS);
  }

  /** Also called when the dashboard is parked: a card taken off screen under the pointer gets no pointerleave. */
  stopTick(): void {
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
  }
}
