// The checklist of a Feed card (PLAN-topic-cards.md round 8, frame q-clear.png: "A multi-step job gets a
// checklist instead of more buttons"). A card whose newest message asks for two or more things shows them as
// steps; ticking the last one clears the card (feed-card.ts owns the marks and the undo). Pure string builders
// plus the one DOM helper that keeps the drawn list alive across a patch, so a tick animates instead of
// being rebuilt under the finger.

import { escapeHtml } from "../../../shared/escape-html";
import type { CardStep } from "../../../shared/chat/dashboard/topic-clearing";
import "./feed-checklist.css";

/** How long the last tick's check shows before the card leaves, so Joe sees it land. */
export const LAST_TICK_MS = 260;

/** A step's words without markdown marks. An underscore inside a word (TRELLO_API_KEY) is part of the word. */
export function plainStep(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/(^|[\s(])_+(?=\S)/g, "$1")
    .replace(/(\S)_+(?=$|[\s).,;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** One step as a real button: a checkbox to a screen reader, a tap target to a finger. */
function stepHtml(s: CardStep): string {
  return `<button type="button" class="fd-step${s.ticked ? " is-ticked" : ""}" role="checkbox" aria-checked="${s.ticked}" data-act="fd-tick" data-step="${escapeHtml(s.key)}">`
    + `<span class="fd-step-box" aria-hidden="true"><i class="ph ph-check"></i></span><span class="fd-step-t">${escapeHtml(plainStep(s.text))}</span></button>`;
}

/** The list of steps, Empty for a card with none. */
export function checklistHtml(steps: readonly CardStep[] | undefined): string {
  if (!steps || steps.length === 0) return "";
  return `<div class="fd-steps" role="group" aria-label="Steps">${steps.map(stepHtml).join("")}</div>`;
}

/** The keys a drawn list holds, in order. */
function keysOf(list: Element): string[] {
  return Array.from(list.querySelectorAll<HTMLElement>(".fd-step")).map((b) => b.dataset.step ?? "");
}

/** Brings the drawn list to the new one's state without replacing a node, so the check that was just ticked runs its
 *  transition. A list whose steps changed (a newer message brought new ones) is rebuilt: those are new steps. */
export function syncSteps(drawn: HTMLElement, next: HTMLElement): void {
  const a = keysOf(drawn);
  const b = keysOf(next);
  if (a.length !== b.length || a.some((k, i) => k !== b[i])) {
    drawn.replaceChildren(...Array.from(next.childNodes));
    return;
  }
  const old = Array.from(drawn.querySelectorAll<HTMLElement>(".fd-step"));
  const now = Array.from(next.querySelectorAll<HTMLElement>(".fd-step"));
  old.forEach((el, i) => {
    const want = now[i]!;
    const ticked = want.classList.contains("is-ticked");
    el.classList.toggle("is-ticked", ticked);
    el.setAttribute("aria-checked", String(ticked));
    const text = el.querySelector(".fd-step-t");
    const wantText = want.querySelector(".fd-step-t")?.textContent ?? "";
    if (text && text.textContent !== wantText) text.textContent = wantText;
  });
}
