// Multi-account usage dials in the phone's header (remote only - see sessions-wiring.ts's `isRemote()` mount guard).
// Replaces the old single-account text "usage-chip": Joe wanted to see BOTH configured payment accounts at a
// glance, each with its own colour icon, reusing the overlay window's exact dial-ring visuals (shared/usage-dial.ts +
// overlay.css) instead of a new component drifting from that look. Tapping a dial opens its real dashboard account
// card (account-selector.ts) in a popover - a phone has no hover, so that's the touch-reachable replacement for the
// desktop overlay's hover-only `.oc-info`. A hand-built detail layout was tried first and twice rejected as
// "ugly"/"awkward" (Joe, 2026-10-18) before landing on reusing the real, already-shipped home-screen component
// instead of a third custom one.
//
// The row sits in the Chats header while no chat is open and moves into the Jarvis chat's own header (agreed
// picture docs/design/jarvis-home/6-phone-all-projects.png): usage is Jarvis's, so every other chat's header leaves
// it out. The figures come from usage-source.ts, which the desktop Jarvis Usage card shares.

import { api, type UsageRecord } from "../../shared/api";
import type { Account, ProviderUsage } from "../../types/ipc.generated";
import { isHarnessAccount } from "../../shared/account-chip";
import { getSettings } from "../../shared/state";
import "../overlay/overlay.css";
import "../dashboard/dashboard.css";
import { cellHtml, providerGroupsHtml, tickOverlayResetPopups } from "../../shared/usage-dial";
import { buildOverlayCodexRows, buildOverlayGoogleRows, buildOverlayRows, type OverlayRow } from "../overlay/overlay-logic";
import { visibleInterval } from "../../shared/visible-interval";
import { isMobileViewport, onMobileViewportChange } from "../../shared/mobile-viewport";
import { createMoreMenu } from "./more-menu-base";
import { buildAccountCardsHTML, buildGoogleCardsHTML, wireAccountCardClicks, wireGoogleCardClicks, tickAccountCardCountdowns } from "../dashboard/account-selector";
import { usageSource, type UsageSnapshot } from "./usage-source";

const RESET_TICK_MS = 1_000;
// Compact size for the header row - no backing disc (the row itself sits
// inline in the header, not floating over the desktop), scaled down from the
// overlay's full-size dial.
const DIAL_SCALE = 0.6;
/** One placeholder per dial until the first figures land, so the header never shows an empty gap. */
const SKELETON_DIALS = 3;

/** Every provider's dials, a hairline apart, from one snapshot. `cell` draws one account's dial. */
export function dialGroupsHtml(snap: UsageSnapshot, cell: (row: OverlayRow, provider: boolean) => string, showNames: boolean): string {
  return providerGroupsHtml([
    { name: "Claude", cells: buildOverlayRows(snap.accounts, snap.usageMap).map((r) => cell(r, false)).join("") },
    { name: "Gemini", cells: buildOverlayGoogleRows(snap.accounts, snap.providerUsage).map((r) => cell(r, true)).join("") },
    { name: "ChatGPT", cells: buildOverlayCodexRows(snap.accounts, snap.providerUsage).map((r) => cell(r, true)).join("") },
  ], showNames);
}

/** Plays the dials' one-shot entrance (sessions.css `ud-arrive`) and takes the class off once it ran, so a dial a
 *  later poll swaps in does not play it again. */
function arrive(el: HTMLElement): void {
  el.classList.add("ud-arrive");
  const done = (): void => el.classList.remove("ud-arrive");
  el.addEventListener("animationend", done, { once: true });
  // No animationend when nothing animates (reduced motion off by the OS, a hidden row).
  setTimeout(done, 600);
}

/** Puts new dial markup into `el`, replacing only the dials whose figures changed when the accounts are the same, so
 *  a poll never rebuilds the dial under Joe's finger or pointer and no hover fade replays on an unchanged dial. */
export function patchDials(el: HTMLElement, html: string): void {
  const next = document.createElement("template");
  next.innerHTML = html;
  const ids = (root: ParentNode): string => [...root.querySelectorAll<HTMLElement>(".oc-cell")].map((c) => c.dataset["accId"] ?? "").join(",");
  const oldCells = [...el.querySelectorAll<HTMLElement>(".oc-cell")];
  if (oldCells.length === 0 || ids(el) !== ids(next.content) || el.querySelectorAll(".oc-prov").length !== next.content.querySelectorAll(".oc-prov").length) {
    const fromPlaceholders = !!el.querySelector(".v-skeleton");
    el.innerHTML = html;
    if (fromPlaceholders) arrive(el);
    return;
  }
  const newCells = [...next.content.querySelectorAll<HTMLElement>(".oc-cell")];
  oldCells.forEach((old, i) => {
    const fresh = newCells[i]!;
    if (old.outerHTML === fresh.outerHTML) return;
    // A dial mid-refresh keeps its spinner until the refresh that set it ends.
    if (old.classList.contains("oc-refreshing")) fresh.classList.add("oc-refreshing");
    old.replaceWith(fresh);
  });
}

/** Tap-opened detail panel for one account - the real dashboard account card
 *  (account-selector.ts's buildAccountCardsHTML), not a one-off layout. Built
 *  with createMoreMenu so it gets the same floating-panel chrome, outside-
 *  click dismiss, and Escape handling every other menu in this view already
 *  has. Clicking the card does the same live-refresh poll the dial itself
 *  used to do on tap (api.refreshUsageLive), via wireAccountCardClicks. */
const usageDetailMenu = createMoreMenu<[Account, UsageRecord | undefined, ProviderUsage | undefined, () => Promise<void>]>({
  className: "session-more-menu usage-detail-menu",
  build: (menu, close, account, usage, providerUsage, render) => {
    const settings = getSettings();
    // A Google or ChatGPT account's card holds its groups of models; a tap on it only reads the limits again.
    if (isHarnessAccount(account)) {
      menu.innerHTML = `<div class="view-dashboard">${buildGoogleCardsHTML([account], { [account.id]: providerUsage }, settings)}</div>`;
      wireGoogleCardClicks(menu, () => {
        close();
        void render();
      });
      return;
    }
    // dashboard.css's .dash-* rules are deliberately scoped under
    // .view-dashboard (not globally) so they can't leak into other views -
    // wrap in it here too, rather than ungating the real rules, to get the
    // genuine cascade instead of an unstyled card.
    menu.innerHTML = `<div class="view-dashboard">${buildAccountCardsHTML([account], usage ? { [account.id]: usage } : {}, account.id, settings)}</div>`;
    wireAccountCardClicks(menu, () => {
      close();
      void api.refreshUsageLive(account.id)
        .catch((e) => console.error("usage-dials: refreshUsageLive failed", e))
        .then(() => render());
    });
  },
});

/** Where the row stands: the Jarvis chat's header on a phone, else its home in the Chats header. */
export interface DialPlacement {
  /** The sessions view's chat pane; its `.session-header` is rebuilt per chat. */
  pane: HTMLElement;
  /** The chat on screen is the Jarvis chat. */
  jarvisOpen(): boolean;
}

/** Moves the row into the Jarvis chat's header trail (ahead of the ⋮ mobile-header-merge.ts parks there) or back
 *  home. Returns a stop that sends it home. The node moves, never a copy: its tap listener stays bound. */
function followJarvisHeader(host: HTMLElement, place: DialPlacement): () => void {
  const home = host.parentElement;
  const view = place.pane.closest(".view-sessions");
  const goHome = (): void => {
    host.classList.remove("is-in-chat");
    if (!home || host.parentElement === home) return;
    if (!home.isConnected) {
      host.remove();
      return;
    }
    // Its place in the Chats header: after the when-done chip, before the ⋮ when that is home too.
    const anchor = home.querySelector(":scope > #when-done-chip-host");
    if (anchor) anchor.after(host);
    else home.append(host);
  };
  const apply = (): void => {
    const trail = place.pane.querySelector<HTMLElement>(":scope > .session-header .session-header-trail");
    const chatShowing = view?.getAttribute("data-mobile-pane") === "chat";
    if (!trail || !chatShowing || !isMobileViewport() || !place.jarvisOpen()) {
      goHome();
      return;
    }
    host.classList.add("is-in-chat");
    if (trail.firstElementChild !== host) trail.prepend(host);
  };
  apply();
  // The pane is rebuilt for every chat (its header with it), and several paths flip list and chat.
  const paneObserver = new MutationObserver(apply);
  paneObserver.observe(place.pane, { childList: true });
  const viewObserver = new MutationObserver(apply);
  if (view) viewObserver.observe(view, { attributes: true, attributeFilter: ["data-mobile-pane"] });
  const offViewport = onMobileViewportChange(apply);
  return () => {
    paneObserver.disconnect();
    viewObserver.disconnect();
    offViewport();
    goHome();
  };
}

/** Mounts the dial row into an already-present header host element; returns a teardown that stops listening. Safe to
 *  call with a host that stays hidden (no accounts yet): it shows once the source has figures. */
export function mountUsageDials(host: HTMLElement, place?: DialPlacement): () => void {
  const source = usageSource();
  let last: UsageSnapshot | null = null;

  const paint = (snap: UsageSnapshot | null): void => {
    last = snap;
    if (!snap) {
      // Before the first answer: placeholders. A first read that failed with nothing cached hides the row, as a
      // tunnel that cannot answer has no figures to promise.
      if (source.settled()) {
        host.hidden = true;
        return;
      }
      host.hidden = false;
      if (!host.querySelector(".usage-dial-skel")) {
        host.innerHTML = Array.from({ length: SKELETON_DIALS }, () => '<span class="usage-dial-skel v-skeleton" aria-hidden="true"></span>').join("");
      }
      return;
    }
    const settings = getSettings();
    // Google's and ChatGPT's dials follow Claude's behind a hairline; no provider name, a phone header has no room.
    const html = dialGroupsHtml(snap, (r) => cellHtml(r, settings, false, DIAL_SCALE, true), false);
    patchDials(host, html);
    host.hidden = !host.querySelector(".oc-cell");
  };
  const stopSource = source.subscribe(paint);

  const onClick = (e: MouseEvent): void => {
    const cell = (e.target as HTMLElement | null)?.closest<HTMLElement>(".oc-cell[data-acc-id]");
    const id = cell?.dataset["accId"];
    const account = last?.accounts.find((a) => a.id === id);
    if (cell && account) usageDetailMenu.toggle(cell, account, last?.usageMap[account.id], last?.providerUsage[account.id], () => source.refresh());
  };
  host.addEventListener("click", onClick);

  const disposeTick = visibleInterval(() => {
    tickOverlayResetPopups(host);
    const menu = usageDetailMenu.element();
    if (menu) tickAccountCardCountdowns(menu);
  }, RESET_TICK_MS);
  const stopPlacement = place ? followJarvisHeader(host, place) : null;

  return () => {
    stopSource();
    disposeTick();
    stopPlacement?.();
    host.removeEventListener("click", onClick);
    usageDetailMenu.close();
  };
}
