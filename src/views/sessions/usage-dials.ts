// The account rows the Jarvis chat's Usage card draws, on the desktop and on the phone's Dashboard page
// (chat-dashboard/usage-card.ts): one row per configured account, each with the overlay window's dial-ring visuals
// (shared/usage-dial.ts + overlay.css) beside the real figures, percent used and time to reset for the 5-hour and the
// 7-day limit. The phone used to carry a row of dials in its header; Joe moved them to the Dashboard page (2026-12-31).
// The figures come from usage-source.ts.

import { escapeHtml } from "../../shared/escape-html";
import { valueColor, type ValueColorSettings } from "../../shared/formatters";
import { dialHtml } from "../../shared/usage-dial";
import { buildOverlayCodexRows, buildOverlayGoogleRows, buildOverlayRows, type OverlayMetric, type OverlayRow } from "../overlay/overlay-logic";
import { metricSentence, shortCountdown, type LimitWindow } from "./chat-dashboard/usage-tip-text";
import type { UsageSnapshot } from "./usage-source";

/** The card's dials: a little under the tray's own size, to leave the row room for its figures. */
const DIAL_SCALE = 0.95;
/** How long the one-shot entrance runs, the last row's stagger included. */
const ARRIVE_MS = 900;
const ARRIVE_STAGGER_MS = 40;

interface ProviderRow {
  /** `data-provider` and the tooltip's key. */
  key: "claude" | "gemini" | "chatgpt";
  name: string;
  row: OverlayRow;
}

/** Every provider's accounts in the tray's order, from one snapshot. */
function providerRows(snap: UsageSnapshot): ProviderRow[] {
  const tag = (key: ProviderRow["key"], name: string, rows: OverlayRow[]): ProviderRow[] => rows.map((row) => ({ key, name, row }));
  return [
    ...tag("claude", "Claude", buildOverlayRows(snap.accounts, snap.usageMap)),
    ...tag("gemini", "Gemini", buildOverlayGoogleRows(snap.accounts, snap.providerUsage)),
    ...tag("chatgpt", "ChatGPT", buildOverlayCodexRows(snap.accounts, snap.providerUsage)),
  ];
}

const unit = (pct: number | null): string => (pct === null ? "0" : String(Math.max(0, Math.min(100, pct)) / 100));

function metricHtml(win: LimitWindow, m: OverlayMetric, settings: ValueColorSettings, now: number): string {
  const colour = m.pct === null ? "var(--color-text-muted)" : valueColor(m.pct, m.safePct, settings, "overlay");
  const left = shortCountdown(m.resetIso, now);
  const facts = { win, pct: m.pct, safe: m.safePct, resetIso: m.resetIso };
  const safeStyle = m.safePct === null ? "" : `;--ug-safe:${unit(m.safePct)}`;
  return `<div class="ug-met" tabindex="0" role="group" data-tip="met" data-win="${win}" data-pct="${m.pct ?? ""}" data-safe="${m.safePct ?? ""}" data-reset="${escapeHtml(m.resetIso ?? "")}" aria-label="${escapeHtml(metricSentence(facts, now))}" style="--ug-col:${escapeHtml(colour)};--ug-pct:${unit(m.pct)}${safeStyle}">`
    + `<span class="ug-k" data-tip="key">${win}</span>`
    + `<span class="ug-bar" data-tip="bar"><span class="ug-track"><i class="ug-fill"></i></span>${m.safePct === null ? "" : '<i class="ug-tick"></i>'}</span>`
    + `<b class="ug-pct" data-tip="pct">${m.pct === null ? "--" : `${m.pct}%`}</b>`
    + `<span class="ug-reset" data-tip="reset">${left ?? "--"}</span>`
    + `</div>`;
}

function accountHtml({ key, name, row }: ProviderRow, index: number, settings: ValueColorSettings, now: number): string {
  // A Google or ChatGPT dial's click re-reads the daemon's own poll (data-kind "provider"), as in the tray.
  const kind = key === "claude" ? "" : ' data-kind="provider"';
  const label = escapeHtml(row.label);
  return `<div class="ug-acct" data-acc-id="${escapeHtml(row.id)}"${kind} data-label="${label}" data-provider="${key}" role="group" aria-label="${label}" style="--i:${Math.min(index, 5)}">`
    + `<button type="button" class="ug-dial" data-tip="dial" aria-label="${label}: read its usage again">${dialHtml(row, settings, false, DIAL_SCALE)}</button>`
    + `<div class="ug-body">`
    + `<div class="ug-head"><span class="ug-name" data-tip="name">${label}</span><span class="ug-prov" data-tip="prov" data-prov="${key}">${escapeHtml(name)}</span></div>`
    + (row.sessionLimited ? metricHtml("5h", row.session, settings, now) : "")
    + metricHtml("7d", row.weekly, settings, now)
    + `</div></div>`;
}

/** Every account's row from one snapshot. */
export function usageRowsHtml(snap: UsageSnapshot, settings: ValueColorSettings, now: number = Date.now()): string {
  return providerRows(snap).map((r, i) => accountHtml(r, i, settings, now)).join("");
}

/** Copies `to` onto `from` in place, so an element the pointer or the keyboard is on is never replaced while its text or
 *  style changes (a style change on the bar's fill is what its transition animates). */
function morph(from: Element, to: Element): void {
  for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
  for (const a of [...to.attributes]) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  const was = [...from.childNodes];
  const now = [...to.childNodes];
  // A different shape (a plan that gained a 5-hour limit, a ring drawn another way): replace just that subtree.
  if (was.length !== now.length) {
    from.replaceChildren(...now.map((n) => n.cloneNode(true)));
    return;
  }
  now.forEach((n, i) => {
    const old = was[i]!;
    if (old.nodeType === Node.TEXT_NODE && n.nodeType === Node.TEXT_NODE) {
      if (old.nodeValue !== n.nodeValue) old.nodeValue = n.nodeValue;
    } else if (old instanceof Element && n instanceof Element && old.tagName === n.tagName) {
      morph(old, n);
    } else {
      old.replaceWith(n.cloneNode(true));
    }
  });
}

/** Plays the rows' one-shot entrance (usage-card.css `ug-arrive`) and takes the class off once it ran, so a poll that
 *  patches a row later never plays it again. */
function arrive(el: HTMLElement): void {
  el.classList.add("ug-arrive");
  setTimeout(() => el.classList.remove("ug-arrive"), ARRIVE_MS + ARRIVE_STAGGER_MS * 5);
}

/** Puts new row markup into `el`. The same accounts in the same order patch in place (text and style only), so a poll
 *  never rebuilds the row under Joe's pointer and no animation replays; anything else rebuilds. */
export function patchUsageRows(el: HTMLElement, html: string): void {
  const next = document.createElement("template");
  next.innerHTML = html;
  const ids = (root: ParentNode): string => [...root.querySelectorAll<HTMLElement>(".ug-acct")].map((c) => `${c.dataset["accId"]}/${c.dataset["provider"]}`).join(",");
  const oldRows = [...el.querySelectorAll<HTMLElement>(".ug-acct")];
  if (oldRows.length === 0 || ids(el) !== ids(next.content)) {
    const fromPlaceholders = !!el.querySelector(".v-skeleton");
    el.innerHTML = html;
    if (fromPlaceholders) arrive(el);
    return;
  }
  const newRows = [...next.content.querySelectorAll<HTMLElement>(".ug-acct")];
  oldRows.forEach((old, i) => {
    // A dial mid-refresh keeps its spinner until the refresh that set it ends.
    const refreshing = old.classList.contains("is-refreshing");
    morph(old, newRows[i]!);
    if (refreshing) old.classList.add("is-refreshing");
  });
}
