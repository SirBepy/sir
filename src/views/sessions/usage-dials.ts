// The usage dials the Jarvis chat's Usage card draws, on the desktop and on the phone's Dashboard page
// (chat-dashboard/usage-card.ts): the overlay window's own dial-ring visuals (shared/usage-dial.ts + overlay.css), one
// per configured account, grouped by provider. The phone used to carry a row of them in its header; Joe moved them to
// the Dashboard page (2026-12-31), so nothing mounts a header row any more. The figures come from usage-source.ts.

import { providerGroupsHtml } from "../../shared/usage-dial";
import { buildOverlayCodexRows, buildOverlayGoogleRows, buildOverlayRows, type OverlayRow } from "../overlay/overlay-logic";
import type { UsageSnapshot } from "./usage-source";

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
