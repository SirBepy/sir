// The armed sleep/shutdown-when-done run, kept in sight in the desktop's right rail (app-rail.ts's
// status slot), opening a card with the postpone controls. A nightly arm at 02:00 fires while Joe
// may still be at the PC, so it has to show where he already looks; the desktop has no top bar,
// so the rail is that place. The rail is 44px wide, so it shows only the time left, in whole
// minutes until the last one, which counts seconds (Joe 2026-12-27); the card says what the time
// counts down to. Desktop only: the phone has no when-done RPCs and no rail.

import { isRemote } from "../../shared/transport";
import { setRailStatusSource } from "../../shared/app-rail";
import { visibleInterval } from "../../shared/visible-interval";
import { createMoreMenu } from "./more-menu-base";
import { closeChatsByProjectPopover, toggleChatsByProjectPopover } from "./chats-by-project";
import {
  cancelWhenDone,
  postponeWhenDoneUntil,
  snoozeWhenDone,
  subscribeWhenDone,
  whenDoneChipModel,
  type WhenDoneChipModel,
} from "./when-done";
import { state } from "./state";
import { localTime } from "../../shared/formatters";
import { POSTPONE_MINS } from "../../shared/when-done-cards";
import "../../shared/when-done-cards.css";

const MINUTE_STEP = 5;

/** "42:10", or "1:02:03" past an hour. */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(total / 3600);
  const rest = `${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
  return h ? `${h}:${rest}` : rest;
}

/** The rail's short form: "35m", "1h5m", and seconds ("42s") only in the last minute. */
export function shortLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  if (mins < 60) return `${mins}m`;
  const m = mins % 60;
  return `${Math.floor(mins / 60)}h${m ? `${m}m` : ""}`;
}

/** The next time the local clock reads `hour:minute`. */
export function nextClockTime(hour: number, minute: number, now = Date.now()): number {
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Milliseconds before the run may fire, or null while it only waits on chats. */
function msLeft(): number | null {
  const s = state.whenDone;
  if (!s) return null;
  if (s.phase === "countingDown" && s.countdown_remaining_secs != null) return s.countdown_remaining_secs * 1000;
  if (s.phase === "watching" && s.snoozed_until_unix_ms != null) return s.snoozed_until_unix_ms - Date.now();
  return null;
}

/** The card's big figure: the countdown's seconds, or the clock until a postpone ends. */
function timeLeft(): string | null {
  const s = state.whenDone;
  if (s?.phase === "countingDown" && s.countdown_remaining_secs != null) return `${s.countdown_remaining_secs}s`;
  const ms = msLeft();
  return ms == null ? null : clockText(ms);
}

function fillCard(menu: HTMLElement): void {
  const s = state.whenDone;
  if (!s) return;
  const sleep = s.action === "sleep";
  const left = timeLeft();
  const set = (sel: string, text: string) => {
    const el = menu.querySelector<HTMLElement>(sel)!;
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  };
  // Patched with the rest: the action can switch while the card is open.
  const icon = menu.querySelector<HTMLElement>("[data-wd-icon]");
  if (icon) icon.className = `ph ${sleep ? "ph-moon-stars" : "ph-power"}`;
  const doing = sleep ? "Sleeping" : "Shutting down";
  set("[data-wd-title]", left ? `${doing} in` : `${sleep ? "Sleep" : "Shutdown"} when chats finish`);
  set("[data-wd-left]", left ?? "");
  const strict = s.strict && s.off_by_unix_ms != null;
  set("[data-wd-cutoff]", strict ? `${sleep ? "Asleep" : "Off"} by ${localTime(new Date(s.off_by_unix_ms!))}, no matter what` : "");
  const n = s.waiting_on.length;
  set("[data-wd-chats]", n > 0 ? `Waiting on ${n} ${n === 1 ? "chat" : "chats"}` : "");
  set(".when-done-popover-cancel", `Don't ${sleep ? "sleep" : "shut down"}${s.nightly ? " tonight" : ""}`);
  const done = s.forced || (strict && (s.snoozed_until_unix_ms ?? 0) >= s.off_by_unix_ms!);
  for (const b of menu.querySelectorAll<HTMLButtonElement>("[data-wd-postpones]")) b.disabled = done;
}

/** The rail sits at the window's right edge, so a menu it opens stands to its left, bottom
 *  edges level with the button where the window allows. */
function besideRail(menu: HTMLElement | null, anchor: HTMLElement): void {
  if (!menu) return;
  const margin = 4;
  const btn = anchor.getBoundingClientRect();
  const rail = (anchor.closest(".sp-strip") ?? anchor).getBoundingClientRect();
  menu.style.left = "";
  menu.style.right = `${Math.max(margin, window.innerWidth - rail.left + 6)}px`;
  menu.style.maxHeight = `${window.innerHeight - margin * 2}px`;
  // Pinned by its bottom edge, so a list that fills in after it opens grows upward and stays on screen.
  menu.style.top = "auto";
  menu.style.bottom = `${Math.max(margin, window.innerHeight - btn.bottom)}px`;
}

const spin = (part: "h" | "m") => `
  <div class="wd-menu-col">
    <button type="button" data-wd-step="${part}:1" aria-label="${part === "h" ? "Later hour" : "Later minute"}"><i class="ph ph-caret-up"></i></button>
    <span data-wd-${part}></span>
    <button type="button" data-wd-step="${part}:-1" aria-label="${part === "h" ? "Earlier hour" : "Earlier minute"}"><i class="ph ph-caret-down"></i></button>
  </div>`;

const railButton = () => document.querySelector<HTMLElement>("[data-when-done-chip]");

const popover = createMoreMenu<[]>({
  className: "session-more-menu when-done-popover",
  // The rail rebuilds its button when the run changes kind and whenever its strip redraws.
  focusTarget: railButton,
  build: (menu, close) => {
    menu.innerHTML = `
      <div class="wd-menu-screen" data-wd-main>
        <div class="wd-menu-head">
          <i class="ph" data-wd-icon></i>
          <span data-wd-title></span>
          <button type="button" class="wd-menu-icon" data-wd-min aria-label="Minimize"><i class="ph ph-minus"></i></button>
        </div>
        <div class="wd-menu-left" data-wd-left></div>
        <div class="wd-menu-cutoff" data-wd-cutoff></div>
        <button type="button" class="wd-menu-chats" data-wd-chats aria-haspopup="true"></button>
        <div class="wd-card-actions">
          <button type="button" class="wd-card-btn" data-wd-add data-wd-postpones>+${POSTPONE_MINS} min</button>
          <button type="button" class="wd-card-btn" data-wd-pick data-wd-postpones>Pick time</button>
        </div>
        <button type="button" class="wd-card-btn wd-card-btn--stop when-done-popover-cancel"></button>
      </div>
      <div class="wd-menu-screen" data-wd-picker hidden>
        <div class="wd-menu-head">
          <button type="button" class="wd-menu-icon" data-wd-back aria-label="Back"><i class="ph ph-arrow-left"></i></button>
          <span>Postpone until</span>
        </div>
        <div class="wd-menu-time">${spin("h")}<b>:</b>${spin("m")}</div>
        <button type="button" class="wd-card-btn" data-wd-set>Postpone</button>
      </div>`;
    let hour = 0;
    let minute = 0;
    const find = (sel: string) => menu.querySelector<HTMLElement>(sel)!;
    const showTime = () => {
      find("[data-wd-h]").textContent = String(hour).padStart(2, "0");
      find("[data-wd-m]").textContent = String(minute).padStart(2, "0");
    };
    const screen = (picker: boolean) => {
      find("[data-wd-main]").hidden = picker;
      find("[data-wd-picker]").hidden = !picker;
    };
    menu.addEventListener("click", (e) => {
      const t = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
      if (!t) return;
      const step = t.dataset.wdStep?.split(":");
      if (step) {
        if (step[0] === "h") hour = (hour + Number(step[1]) + 24) % 24;
        else minute = (minute + Number(step[1]) * MINUTE_STEP + 60) % 60;
        showTime();
      } else if (t.hasAttribute("data-wd-pick")) {
        // Starts one postpone past where the run is held now.
        const from = Math.max(Date.now(), state.whenDone?.snoozed_until_unix_ms ?? 0);
        const d = new Date(from + POSTPONE_MINS * 60_000);
        hour = d.getHours();
        minute = Math.floor(d.getMinutes() / MINUTE_STEP) * MINUTE_STEP;
        showTime();
        screen(true);
      } else if (t.hasAttribute("data-wd-back")) {
        screen(false);
      } else if (t.hasAttribute("data-wd-min")) {
        close();
      } else if (t.hasAttribute("data-wd-chats")) {
        // The list of chats by project takes the card's place, hung from the same rail button.
        e.stopPropagation();
        close();
        const btn = railButton();
        if (btn) {
          toggleChatsByProjectPopover(btn);
          besideRail(document.querySelector<HTMLElement>(".cbp-popover"), btn);
        }
      } else if (t.hasAttribute("data-wd-add")) {
        void snoozeWhenDone(POSTPONE_MINS);
      } else if (t.hasAttribute("data-wd-set")) {
        void postponeWhenDoneUntil(nextClockTime(hour, minute));
        screen(false);
      } else if (t.classList.contains("when-done-popover-cancel")) {
        void cancelWhenDone();
        close();
      }
    });
    fillCard(menu);
  },
});

/** What the rail says (`text`) and what that means in words (`label`, its tooltip and accessible name). */
export function railFace(m: WhenDoneChipModel, s = state.whenDone): { text: string; label: string } {
  const sleep = s?.action === "sleep";
  const noun = sleep ? "Sleep" : "Shutdown";
  if (m.kind === "firing") return { text: "now", label: sleep ? "Going to sleep now" : "Shutting down now" };
  const ms = msLeft();
  if (ms == null) return { text: "", label: `${noun} when chats finish` };
  const text = shortLeft(ms);
  const secs = Math.max(0, Math.ceil(ms / 1000));
  const words = secs < 60 ? `${secs} ${secs === 1 ? "second" : "seconds"}` : `${Math.floor(secs / 60)} min`;
  return { text, label: `${noun} in ${words}` };
}

const keyOf = (m: WhenDoneChipModel) => `${m.kind}:${state.whenDone?.action}`;

/** The status slot's markup for the run as it stands now, or "" when nothing is armed. */
function railHtml(): string {
  const m = whenDoneChipModel(state.whenDone);
  if (!m) return "";
  const icon = state.whenDone?.action === "sleep" ? "ph-moon-stars" : "ph-power";
  const { text, label } = railFace(m);
  const inner = `<i class="ph ${icon}"></i><span class="rail-wd-t"${text ? "" : " hidden"}>${text}</span>`;
  const attrs = `class="rail-wd" data-kind="${m.kind}" data-key="${keyOf(m)}" title="${label}" aria-label="${label}"`;
  // Firing is past the point of postponing, so it gets no click target.
  if (m.kind === "firing") return `<span ${attrs} role="status">${inner}</span>`;
  return `<button type="button" ${attrs} data-when-done-chip aria-haspopup="true">${inner}</button>`;
}

/** Keep every rail status slot in the page showing the run. A slot's button is rebuilt only when the
 *  run's kind or action changes (the icon is baked in), so the card's anchor survives the ticks. */
function render(arrive = false): void {
  const m = whenDoneChipModel(state.whenDone);
  if (!m || m.kind === "firing") {
    popover.close();
    closeChatsByProjectPopover();
  }
  for (const slot of document.querySelectorAll<HTMLElement>(".sp-status")) {
    const btn = slot.querySelector<HTMLElement>(".rail-wd");
    if (!m) {
      if (btn) slot.replaceChildren();
      slot.hidden = true;
      continue;
    }
    if (btn?.dataset.key !== keyOf(m)) {
      slot.innerHTML = railHtml();
      // Arriving from nothing armed rises in once; a kind change or a strip redraw does not.
      if (arrive && !btn) slot.firstElementChild?.classList.add("is-arriving");
      slot.hidden = false;
      continue;
    }
    const { text, label } = railFace(m);
    const t = btn.querySelector<HTMLElement>(".rail-wd-t")!;
    if (t.textContent !== text) t.textContent = text;
    t.hidden = !text;
    if (btn.title !== label) {
      btn.title = label;
      btn.setAttribute("aria-label", label);
    }
    slot.hidden = false;
  }
  const card = popover.element();
  if (card) fillCard(card);
}

/** Mount the rail countdown. Returns a dispose fn. The argument is the Chats view's root, kept so the
 *  view's wiring mounts it the way it mounts its other parts; the slots live in the rail, not in it. */
export function mountWhenDoneChip(_root?: HTMLElement): () => void {
  if (isRemote()) return () => {};
  setRailStatusSource(railHtml);

  const onClick = (e: MouseEvent) => {
    const main = (e.target as HTMLElement).closest<HTMLElement>("[data-when-done-chip]");
    if (!main) return;
    const wasOpen = !!popover.element();
    popover.toggle(main);
    if (!wasOpen) besideRail(popover.element(), main);
  };
  document.addEventListener("click", onClick);
  let armed = !!whenDoneChipModel(state.whenDone);
  const unsub = subscribeWhenDone(() => {
    const now = !!whenDoneChipModel(state.whenDone);
    render(now && !armed);
    armed = now;
  });
  // A postpone has no server tick, so the minutes (and the last minute's seconds) count here.
  const stopTick = visibleInterval(() => {
    if (msLeft() != null) render();
  }, 1000);
  render();

  return () => {
    document.removeEventListener("click", onClick);
    unsub();
    stopTick();
    setRailStatusSource(() => "");
    popover.close();
    closeChatsByProjectPopover();
  };
}
