// The Ship card on a project's page (agreed mock "Project page additions", Joe, 2026-12-30): each repo's branch with what it has
// not shipped yet, and for a single repo its newest commit under it. The words are the old page's own (project-dashboard/
// dash-sections.ts shipPending); the figures are the project's daemon snapshot's `ship` rows (project-scope-source.ts).

import { escapeHtml } from "../../../shared/escape-html";
import type { ShipState } from "../../../shared/chat/dashboard/dashboard-model";
import { shipPending } from "../project-dashboard/dash-sections";
import type { RepoShip } from "../../../types/ipc.generated";

/** The repo's status words: what is unpushed or changed, how far behind, or "clean" when level. */
export function shipStatus(r: RepoShip): { text: string; warn: boolean } {
  const parts = [shipPending(r), r.behind > 0 ? `${r.behind} behind` : ""].filter(Boolean);
  return parts.length ? { text: parts.join(", "), warn: true } : { text: "clean", warn: false };
}

/** The newest commit the snapshot carries (it is newest first, but the order is the daemon's, so the stamp decides). */
export function lastCommit(r: RepoShip): RepoShip["recent_commits"][number] | null {
  return r.recent_commits.reduce<RepoShip["recent_commits"][number] | null>((best, m) => (!best || m.timestamp_ms > best.timestamp_ms ? m : best), null);
}

function repoRow(r: RepoShip, named: boolean): string {
  const s = shipStatus(r);
  return `<div class="shp-row" data-repo="${escapeHtml(r.name)}"><span class="shp-b">${named ? `${escapeHtml(r.name)} <code>${escapeHtml(r.branch)}</code>` : escapeHtml(r.branch)}</span>`
    + `<span class="shp-s${s.warn ? " is-warn" : ""}">${escapeHtml(s.text)}</span></div>`;
}

/** The card's body. `repos` null is the first read still out: two bars at the loaded card's height, so nothing shifts. */
export function shipBodyHtml(s: ShipState): string {
  if (!s.repos) return `<div class="shp-skel" aria-busy="true" aria-label="Loading ship state"><span class="v-skeleton shp-skel-a"></span><span class="v-skeleton shp-skel-b"></span></div>`;
  const single = s.repos.length === 1;
  const rows = s.repos.map((r) => repoRow(r, !single)).join("");
  const last = single ? lastCommit(s.repos[0]!) : null;
  // The title carries the whole message and the hash: the line itself is one ellipsised row.
  const line = last ? `<div class="shp-last" title="${escapeHtml(last.message)} (${escapeHtml(last.short_sha)})">Last: ${escapeHtml(last.message)}</div>` : "";
  return `<div class="shp-body">${rows}${line}</div>`;
}
