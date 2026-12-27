// The Chats window's right-hand rail, global half. The window is the app's one
// desktop window and it has no top bar, so this is the desktop's menu: Jarvis (the
// home, and the way back to it), Schedule and Settings. The Dashboard has no entry:
// the Usage card's chart button on Jarvis opens it (Joe's Jarvis home design).
// Below them a status slot holds what must stay in sight, the when-done countdown.
//
// One rail, two homes: while a chat's split strip is on screen the global group
// is appended to that strip (globalGroupHtml), so chat tools and global screens
// read as one column. Everywhere else (Schedule, Settings, History, and Chats with
// no chat open) there is no strip, so a standalone column with the same look
// carries the group.

import { getActiveView, showView } from "./navigation";
import { isTauri } from "./transport";
import { openJarvisSafely } from "./open-jarvis-safely";
import { GLOBAL_PANEL_META, getGlobalPanel, opensInGlobalPanel, setGlobalPanel } from "./global-panel";
import { closeSettingsPopup, isSettingsPopupOpen, onSettingsPopupChange } from "./settings-popup";
// The standalone column reuses the strip's own look, so it needs split.css even
// when no chat (and so no split.ts) has loaded yet.
import "../views/sessions/split-panels/split.css";
import "./app-rail.css";

/** Rail entries that route in-window. `view` is the router name. */
const GLOBAL_ENTRIES = [
  { view: "schedule", ...GLOBAL_PANEL_META.schedule },
  { view: "settings", label: "Settings", icon: "ph-gear" },
] as const;

/** Which rail entry a router view lights up. Settings subpages and the
 *  skill/character detail pages hang off Settings; History hangs off Chats.
 *  In the Chats window Dashboard and Schedule are a side panel of the Chats
 *  view, not router views, so on Chats the open panel is what lights up. */
export function railActiveFor(view: string): string | null {
  // The Settings popup sits over any view, and is what the user is looking at.
  if (isSettingsPopupOpen()) return "settings";
  if (view === "sessions") return getGlobalPanel() ?? "sessions";
  if (view === "dashboard" || view === "schedule") return view;
  if (view === "settings" || view.startsWith("settings-")) return "settings";
  if (view === "characters" || view === "character-detail" || view === "skills" || view === "skill-detail") return "settings";
  if (view === "sessions" || view === "history") return "sessions";
  return null;
}

function tab(attrs: string, label: string, icon: string, on: boolean): string {
  return (
    `<button type="button" class="sp-tab${on ? " is-on" : ""}" ${attrs} title="${label}" ` +
    `aria-label="${label}" aria-pressed="${on}"><i class="ph ${icon}"></i></button>`
  );
}

/** Jarvis is a plain rail icon like its neighbours: his place on the boundary
 *  between chat tools and global screens is what sets him apart. */
function jarvisButton(): string {
  return tab(`data-rail-jarvis`, "Jarvis", "ph-sparkle", false);
}

/** What the rail's status slot holds, from whoever owns it (the when-done countdown, when-done-chip.ts).
 *  A function, not a fixed string, so a strip rebuilt mid-countdown is drawn with the time of the moment. */
let statusSource: () => string = () => "";

/** The owner of the status slot registers its markup here; every slot in the page is filled from it. */
export function setRailStatusSource(fn: () => string): void {
  statusSource = fn;
}

/** The bottom half of the rail: Jarvis on the boundary, then the global screens, then the status slot. */
export function globalGroupHtml(activeView: string): string {
  const active = railActiveFor(activeView);
  const entries = GLOBAL_ENTRIES.map((e) => tab(`data-rail-go="${e.view}"`, e.label, e.icon, active === e.view)).join("");
  const status = statusSource();
  return `<div class="sp-global" role="group" aria-label="Global">${jarvisButton()}<span class="sp-global-label">GLOBAL</span>${entries}`
    + `<div class="sp-status"${status ? "" : " hidden"}>${status}</div></div>`;
}

/** Handles a click on any rail control. Returns true when it was one. */
export function handleRailClick(target: EventTarget | null): boolean {
  const el = (target as HTMLElement | null)?.closest<HTMLElement>("[data-rail-go], [data-rail-jarvis]");
  if (!el) return false;
  if (el.hasAttribute("data-rail-jarvis")) {
    void openJarvisSafely();
    return true;
  }
  const view = el.dataset.railGo;
  // The pressed entry toggles shut, like a chat tool tab does.
  if (view === "settings" && isSettingsPopupOpen()) closeSettingsPopup();
  else if (view && opensInGlobalPanel(view) && getGlobalPanel() === view && getActiveView() === "sessions") setGlobalPanel(null);
  else if (view) showView(view);
  return true;
}

let solo: HTMLElement | null = null;
let stripOnScreen = false;

function syncSolo(view: string): void {
  if (!solo) return;
  const show = view !== "sessions" || !stripOnScreen;
  solo.hidden = !show;
  document.body.classList.toggle("app-rail-solo", show);
  if (!show) return;
  solo.innerHTML = globalGroupHtml(view);
}

/** Router hook: repaints the standalone rail for the view just shown. */
export function syncAppRail(view: string): void {
  syncSolo(view);
}

/** Mounts the standalone rail. Chats window only; the phone and the
 *  single-purpose windows never call it. */
export function mountAppRail(): void {
  if (solo || !isTauri()) return;
  solo = document.createElement("nav");
  solo.id = "app-rail";
  solo.className = "sp-strip app-rail";
  solo.setAttribute("aria-label", "Navigation");
  solo.addEventListener("click", (ev) => void handleRailClick(ev.target));
  document.body.appendChild(solo);
  onSettingsPopupChange(() => syncSolo(getActiveView()));
  // split.ts announces its strip so the two homes never show at once.
  window.addEventListener("cc:split-strip", (ev) => {
    stripOnScreen = (ev as CustomEvent<{ present: boolean }>).detail.present;
    syncSolo(getActiveView());
  });
  syncSolo(getActiveView());
}

/** split.ts calls this when its strip appears or goes away. */
export function announceSplitStrip(present: boolean): void {
  window.dispatchEvent(new CustomEvent("cc:split-strip", { detail: { present } }));
}
