// The dashboard's keyboard and pager motions that read only the dashboard's own DOM and UI state:
// the Attachments tab list's arrow keys, its fade, and the Plan card's pager (split out of
// chat-dashboard.ts, pc-1986).

import type { PlanState } from "../../../shared/chat/dashboard/dashboard-model";
import type { DashUi } from "./dashboard-zones";

/** What the Plan pager reads and redraws through. */
export interface PlanNavCtx {
  el: HTMLElement;
  ui: DashUi;
  plan: PlanState | null;
  render(): void;
}

/** Fades the Attachments list in after a tab switch; the class leaves at `animationend` so no later
 *  class change replays it. */
export function playTabIn(el: HTMLElement): void {
  const list = el.querySelector<HTMLElement>(".cdash-links .cdash-llist");
  if (!list) return;
  list.classList.add("is-in");
  list.addEventListener("animationend", () => list.classList.remove("is-in"), { once: true });
}

/** Arrow keys, Home and End move between the Attachments tabs the way a tab list does. */
export function tabKey(e: KeyboardEvent, t: HTMLElement, act: (name: string, t: HTMLElement) => void): void {
  const tabs = [...(t.closest(".cdash-ltabs")?.querySelectorAll<HTMLElement>(".cdash-ltab") ?? [])];
  const at = tabs.indexOf(t);
  if (at < 0) return;
  const to = e.key === "ArrowRight" ? tabs[(at + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(at - 1 + tabs.length) % tabs.length] : e.key === "Home" ? tabs[0] : tabs[tabs.length - 1];
  if (!to || to === t) return;
  e.preventDefault();
  to.focus();
  act("links-tab", to);
}

/** The Plan card's pager: older, newer, a pick from the list, the list itself
 *  (a toggle back to what it was opened over), and back to the current plan.
 *  The body slides the way Joe moved. */
export function planNav(c: PlanNavCtx, name: string, t: HTMLElement): void {
  const { ui, el } = c;
  const earlier = c.plan?.earlier ?? [];
  const idx = ui.planSel === null ? earlier.length : earlier.findIndex((j) => j.key === ui.planSel);
  let dir: "in-l" | "in-r" = "in-r";
  switch (name) {
    case "plan-prev":
      if (idx <= 0) return;
      ui.planSel = earlier[idx - 1]!.key;
      dir = "in-l";
      break;
    case "plan-next":
      ui.planSel = idx + 1 < earlier.length ? earlier[idx + 1]!.key : null;
      break;
    case "plan-pick":
      ui.planSel = t.dataset.key ?? null;
      ui.planList = false;
      break;
    case "plan-list":
      if (ui.planList) {
        ui.planList = false;
        ui.planSel = ui.planListFrom;
        dir = "in-l";
      } else {
        if (earlier.length === 0) return;
        ui.planListFrom = ui.planSel;
        ui.planList = true;
      }
      break;
    case "plan-current":
      ui.planSel = null;
      ui.planList = false;
      dir = "in-l";
      break;
  }
  ui.openStep = null;
  const hadFocus = document.activeElement === t;
  c.render();
  const body = el.querySelector<HTMLElement>(".cdash-plan .cdash-pbody");
  if (body) {
    body.classList.remove("in-l", "in-r");
    void body.offsetWidth;
    body.classList.add(dir);
  }
  if (ui.planList) el.querySelector<HTMLInputElement>(".cdash-pl-search input")?.focus();
  else if (hadFocus) {
    const keep = name === "plan-prev" || name === "plan-next" ? name : "plan-list";
    el.querySelector<HTMLElement>(`.cdash-plan [data-act='${keep}']:not([disabled])`)?.focus();
  }
}
