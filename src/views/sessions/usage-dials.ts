// The account cards the Jarvis chat's Usage card draws, on the desktop and on the phone's Dashboard page
// (chat-dashboard/usage-card.ts): one card per configured account in the look of the old Dashboard's account cards,
// a header (icon badge, name, provider), then a big ring per limit with its percent used and safe pace inside, the
// window under it, and the time to reset and its clock. The phone used to carry a row of dials in its header; Joe moved
// them to the Dashboard page (2026-12-31). The figures come from usage-source.ts.

import { escapeHtml } from "../../shared/escape-html";
import { RESET_HOT_MS, RESET_NEAR_MS, valueColor, type ValueColorSettings } from "../../shared/formatters";
import { buildOverlayCodexRows, buildOverlayGoogleRows, buildOverlayRows, type OverlayMetric, type OverlayRow } from "../overlay/overlay-logic";
import { metricSentence, shortClock, shortCountdown, type LimitWindow } from "./chat-dashboard/usage-tip-text";
import type { UsageSnapshot } from "./usage-source";

/** How long the one-shot entrance runs, the last card's stagger included. */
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

/** The ring's fill as four custom properties usage-card.css draws a conic-gradient from (and transitions): a solid arc up to
 *  the nearer of the fill and the safe pace, then a second arc to the farther one. Under the pace that second arc is a faded
 *  ghost of the room left; over it the first is darker and the second is the bright overshoot. */
function ringVars(m: OverlayMetric, colour: string): string {
  if (m.pct === null) return "--ug-a:0deg;--ug-b:0deg;--ug-c1:transparent;--ug-c2:transparent";
  const clamp = (n: number): number => Math.max(0, Math.min(100, n));
  const cur = clamp(m.pct);
  const safe = m.safePct === null ? cur : clamp(m.safePct);
  const ghost = `color-mix(in srgb, ${colour} 30%, var(--color-surface-alt))`;
  const darker = `color-mix(in srgb, ${colour} 52%, #08060c)`;
  const c1 = cur <= safe ? colour : darker;
  const c2 = cur < safe ? ghost : colour;
  return `--ug-a:${(Math.min(cur, safe) * 3.6).toFixed(1)}deg;--ug-b:${(Math.max(cur, safe) * 3.6).toFixed(1)}deg;--ug-c1:${c1};--ug-c2:${c2}`;
}

function metricHtml(win: LimitWindow, m: OverlayMetric, settings: ValueColorSettings, now: number): string {
  const colour = m.pct === null ? "var(--color-text-muted)" : valueColor(m.pct, m.safePct, settings, "dashboard");
  const left = shortCountdown(m.resetIso, now);
  const clock = shortClock(m.resetIso, now);
  const ms = m.resetIso ? Date.parse(m.resetIso) - now : Infinity;
  const urgency = ms <= RESET_HOT_MS ? "hot" : ms <= RESET_NEAR_MS ? "near" : "";
  const facts = { win, pct: m.pct, safe: m.safePct, resetIso: m.resetIso };
  return `<div class="ug-met" tabindex="0" role="group" data-tip="met" data-win="${win}" data-pct="${m.pct ?? ""}" data-safe="${m.safePct ?? ""}" data-reset="${escapeHtml(m.resetIso ?? "")}" aria-label="${escapeHtml(metricSentence(facts, now))}">`
    + `<span class="ug-ring" data-tip="ring" style="${escapeHtml(ringVars(m, colour))}"><span class="ug-hole">`
    + `<b class="ug-pct" style="color:${escapeHtml(colour)}">${m.pct === null ? "--" : `${m.pct}%`}</b>`
    + `<span class="ug-safe">${m.pct === null || m.safePct === null ? "" : `/${m.safePct}%`}</span>`
    + `</span></span>`
    + `<span class="ug-k" data-tip="key">${win}</span>`
    + `<span class="ug-time" data-tip="reset" data-urgency="${urgency}"><b class="ug-reset">${left ?? "--"}</b><span class="ug-clock">${clock ?? ""}</span></span>`
    + `</div>`;
}

function accountHtml({ key, name, row }: ProviderRow, index: number, settings: ValueColorSettings, now: number): string {
  // A Google or ChatGPT card's click re-reads the daemon's own poll (data-kind "provider"), as in the tray.
  const kind = key === "claude" ? "" : ' data-kind="provider"';
  const label = escapeHtml(row.label);
  return `<div class="ug-acct" data-acc-id="${escapeHtml(row.id)}"${kind} data-label="${label}" data-provider="${key}" role="group" aria-label="${label}" style="--acc:${escapeHtml(row.colour)};--i:${Math.min(index, 5)}">`
    + `<div class="ug-ah">`
    + `<button type="button" class="ug-ref" data-tip="name" aria-label="${label}: read its usage again"><span class="ug-badge"><i class="ph ph-${escapeHtml(row.icon)}"></i></span><span class="ug-name">${label}</span></button>`
    + `<span class="ug-prov" data-tip="prov" data-prov="${key}">${escapeHtml(name)}</span>`
    + `</div>`
    + `<div class="ug-rings">`
    + (row.sessionLimited ? metricHtml("5h", row.session, settings, now) : "")
    + metricHtml("7d", row.weekly, settings, now)
    + `</div></div>`;
}

/** Every account's row from one snapshot. */
export function usageRowsHtml(snap: UsageSnapshot, settings: ValueColorSettings, now: number = Date.now()): string {
  return providerRows(snap).map((r, i) => accountHtml(r, i, settings, now)).join("");
}

/** Copies `to` onto `from` in place, so an element the pointer or the keyboard is on is never replaced while its text or
 *  style changes (a style change on the ring's custom properties is what its transition animates). */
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
