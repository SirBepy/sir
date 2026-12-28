// The phone's navigation bar along the foot of the screen: the voice recorder (the Android
// app only) and Jarvis, thumb-sized (Joe 2026-12-11: the bar is the main navigation on the
// phone, and there is no burger menu). Settings left the bar for the chat's ⋮ sheet
// (Joe 2026-12-28, more-sheet/sheet-rows.ts), and the recorder's place is off for now
// (mobile/recorder-place.ts), so a bar that would hold Jarvis alone does not stand at all.
// It is one node on <body>, patched in place and kept while it slides away, so every screen
// shares it instead of drawing its own.
//
// It stands only on a top-level screen: Jarvis (the home, a chat in the Chats view) and the
// recorder. Any other chat, Settings, History, Schedule, Skills, Characters and every other
// detail screen go without, so the bar leaves with a slide and comes back when the user returns.

import "./phone-nav.css";
import { getActiveView, showView } from "./navigation";
import { openJarvisSafely } from "./open-jarvis-safely";
import { isRemote } from "./transport";
import { noteRecorderOpened } from "./screen-prefetch";
import { openVoiceRecorder, voiceEntryAvailable, voiceRecording, watchVoiceChanges } from "./mobile/voice-entry";
import { RECORDER_PLACE } from "./mobile/recorder-place";

export interface PhoneNavInput {
  /** The router view on screen ("settings", "sessions", "voice", "settings-voice", ...). */
  view: string;
  /** A chat's pane fills the screen (`data-mobile-pane="chat"`). */
  chatOpen: boolean;
  /** The open chat is Jarvis (`data-jarvis-open`, set where a chat is selected). */
  jarvisOpen: boolean;
}

/** Whether the bar stands on this screen. Top-level screens only; on Chats that is Jarvis, or
 *  the bare page before any chat opens, and never another chat. */
export function phoneNavShown(i: PhoneNavInput): boolean {
  if (i.view === "voice") return true;
  if (i.view !== "sessions") return false;
  return !i.chatOpen || i.jarvisOpen;
}

/** The bar button a screen lights up: Chats is where Jarvis lives, so it lights Jarvis. */
export function phoneNavOn(view: string): "voice" | "jarvis" | null {
  if (view === "sessions") return "jarvis";
  if (view === "voice") return "voice";
  return null;
}

function recorderShown(): boolean {
  return RECORDER_PLACE && voiceEntryAvailable();
}

const BUTTONS = [
  { key: "voice", icon: "microphone", label: "Record a voice note" },
  { key: "jarvis", icon: "user-sound", label: "Jarvis" },
];

let bar: HTMLElement | null = null;
let view = "";
let paneObserver: MutationObserver | null = null;

function chatOpen(): boolean {
  return document.querySelector(".view-sessions")?.getAttribute("data-mobile-pane") === "chat";
}

function jarvisOpen(): boolean {
  return document.querySelector(".view-sessions")?.hasAttribute("data-jarvis-open") ?? false;
}

function create(): HTMLElement {
  const el = document.createElement("nav");
  el.className = "heads-bar";
  el.id = "phone-nav";
  el.setAttribute("aria-label", "Navigation");
  el.inert = true;
  el.innerHTML = BUTTONS.map((b) =>
    `<button type="button" class="heads-bar-btn is-${b.key}" data-bar="${b.key}" aria-label="${b.label}"><i class="ph ph-${b.icon}"></i></button>`,
  ).join("");
  el.addEventListener("click", (ev) => {
    const key = (ev.target as HTMLElement).closest<HTMLElement>("[data-bar]")?.dataset.bar;
    if (key) press(key);
  });
  return el;
}

function press(key: string): void {
  // The recorder is a screen of this app where the bridge can drive it (views/voice), else the shell page.
  if (key === "voice") { if (getActiveView() !== "voice" && openVoiceRecorder()) noteRecorderOpened(); return; }
  if (key === "jarvis") { void openJarvisSafely(); return; }
  showView(key);
}

function paint(): void {
  if (!bar) return;
  const mic = bar.querySelector<HTMLButtonElement>('[data-bar="voice"]')!;
  mic.hidden = !recorderShown();
  const live = !mic.hidden && voiceRecording();
  mic.classList.toggle("is-recording", live);
  mic.querySelector("i")!.className = live ? "ph-fill ph-microphone" : "ph ph-microphone";
  mic.setAttribute("aria-label", live ? "Voice note recording, open the recorder" : "Record a voice note");
  const on = phoneNavOn(view);
  for (const btn of bar.querySelectorAll<HTMLElement>("[data-bar]")) {
    const lit = btn.dataset.bar === on;
    btn.classList.toggle("is-on", lit);
    if (lit) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  // One place is no navigation: a bar of Jarvis alone would only cover the page.
  const places = bar.querySelectorAll("[data-bar]:not([hidden])").length;
  const shown = places > 1 && phoneNavShown({ view, chatOpen: chatOpen(), jarvisOpen: jarvisOpen() });
  bar.classList.toggle("is-open", shown);
  bar.inert = !shown;
  // The pages and the stack make room for the bar from this flag (phone-nav.css).
  document.body.dataset.phoneNav = shown ? "on" : "off";
}

/** Mounts the bar. The phone client only: the desktop has its rail, and a pop-out its own chrome. */
export function mountPhoneNav(): void {
  if (bar || !isRemote()) return;
  bar = create();
  document.body.appendChild(bar);
  // A style read, so a bar born open still slides in from below.
  void bar.offsetHeight;
  // A chat opening or closing, or Jarvis giving way to another chat, flips these without any router change.
  const app = document.getElementById("app");
  if (app) {
    paneObserver = new MutationObserver(paint);
    paneObserver.observe(app, { attributes: true, attributeFilter: ["data-mobile-pane", "data-jarvis-open"], subtree: true });
  }
  // The recorder's live dot follows it, including a note started from the tile or the notification.
  if (recorderShown()) watchVoiceChanges(paint, "phone-nav");
  view = getActiveView();
  paint();
}

/** Router hook: repaints the bar for the screen just shown. */
export function syncPhoneNav(next: string): void {
  view = next;
  paint();
}

/** Test-only: unmounts the bar so a spec can mount a fresh one. */
export function resetPhoneNavForTests(): void {
  paneObserver?.disconnect();
  paneObserver = null;
  bar?.remove();
  bar = null;
  view = "";
  delete document.body.dataset.phoneNav;
}
