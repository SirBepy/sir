// A project's face on a Jarvis Feed card (docs/design/jarvis-home/, pictures 1, 3 and 6): every card another project's
// chat holds is led by that project's icon, the Projects card's own squircle, and a click on it opens the project. A
// desktop draws it in a column left of the card ("side"); a phone has no width for a column, so it leads the card's
// second line ("inline") and the title keeps the whole width. One project's chat and a sub draw none. Its rules are
// in feed-card.css.

import { escapeHtml } from "../../../shared/escape-html";
import { hydrateProjectTechIcons } from "../../../shared/projects";
import type { FeedProjectRef } from "../../../shared/chat/dashboard/feed-model";
import { openProject } from "./open-project";

/** Where a card's face goes: a column beside it (desktop), its second line (phone), or nowhere (not the Jarvis chat). */
export type FaceMode = "side" | "inline" | null;

/** What a drawn face stands for: the same value keeps the same node (and its loaded icon) across a patch. */
const sigOf = (a: FeedProjectRef): string => `${a.machineId ?? ""}|${a.cwd}|${a.openId}|${a.projectName}`;

/** The face button. The icon is the Projects card's (jarvis-zones.ts `face`): a monogram until a logo is found, so
 *  two projects of one stack still tell apart. */
export function faceHtml(a: FeedProjectRef, mode: Exclude<FaceMode, null>): string {
  const machine = a.machineId ? ` data-proj-face-machine="${escapeHtml(a.machineId)}"` : "";
  const name = escapeHtml(a.projectName);
  return `<button type="button" class="jv-face fd-face${mode === "inline" ? " is-inline" : ""}" data-act="fd-face" data-open="${escapeHtml(a.openId)}" data-cwd="${escapeHtml(a.cwd)}"${a.machineId ? ` data-machine="${escapeHtml(a.machineId)}"` : ""} data-face="${escapeHtml(sigOf(a))}"`
    + ` aria-label="${name}" data-tip-name="${name}" data-tip-meaning="Open this project">`
    + `<span class="proj-face" data-proj-face="${escapeHtml(a.cwd)}" data-proj-mono="${name}" data-proj-fit${machine}><i class="ph ph-folder"></i></span></button>`;
}

/** A Jarvis card with no other project behind it (Jarvis's own): an empty slot, so every card starts at one edge. */
export const FACE_SLOT_HTML = `<span class="fd-face is-slot" aria-hidden="true"></span>`;

/** The faces a patch would rebuild get their drawn node back: a face whose project did not change keeps its icon,
 *  focus and hover. `old` are the faces the item held before the patch. */
export function keepFaces(item: HTMLElement, old: readonly HTMLElement[]): void {
  const bySig = new Map(old.map((f) => [f.dataset.face ?? "", f]));
  for (const fresh of Array.from(item.querySelectorAll<HTMLElement>(".fd-face[data-face]"))) {
    const kept = bySig.get(fresh.dataset.face ?? "");
    if (kept && kept !== fresh) fresh.replaceWith(kept);
  }
}

/** The side face sits outside the row, which a patch never touches: it is synced here, the same node kept while it
 *  stands for the same project. */
export function syncSideFace(item: HTMLElement, fresh: HTMLElement): void {
  item.classList.toggle("has-face", fresh.classList.contains("has-face"));
  const have = item.querySelector<HTMLElement>(":scope > .fd-face");
  const next = fresh.querySelector<HTMLElement>(":scope > .fd-face");
  if (!next) {
    have?.remove();
    return;
  }
  if (have && have.dataset.face === next.dataset.face && have.classList.contains("is-slot") === next.classList.contains("is-slot")) return;
  if (have) have.replaceWith(next);
  else item.prepend(next);
}

/** Every face that still shows its placeholder gets its project's icon (cached per project, so a redraw is instant). */
export function hydrateFaces(root: HTMLElement): void {
  if (root.querySelector(".fd-face .proj-face:not([data-hydrated])")) void hydrateProjectTechIcons(root);
}

/** A face click goes into that project: its dashboard page, as the Projects card's Open does (open-project.ts). */
export function openFace(face: HTMLElement): void {
  const d = face.dataset;
  openProject({ cwd: d.cwd ?? "", machineId: d.machine ?? null, openId: d.open ?? "" });
}
