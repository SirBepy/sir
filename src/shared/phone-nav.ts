// The phone's navigation bar along the foot of the screen: Chats, the voice recorder
// (the Android app only), Dashboard, Jarvis and Settings, thumb-sized (Joe 2026-12-11:
// the bar is the main navigation on the phone, and there is no burger menu). It is one
// node on <body>, patched in place and kept while it slides away, so every screen
// shares it instead of drawing its own.
//
// It stands only on a top-level screen: the Chats list (no chat open, or the heads stack
// fanned open over a chat), the Dashboard and the Settings index. A chat, a settings
// page, History, Schedule, Skills, Characters and every other detail screen go without,
// so the bar leaves with a slide and comes back when the user returns.

import "./phone-nav.css";
import { getActiveView, showView } from "./navigation";
import { openJarvisSafely } from "./open-jarvis-safely";
import { isRemote } from "./transport";
import { noteRecorderOpened } from "./screen-prefetch";
import { openVoiceRecorder, voiceEntryAvailable, voiceRecording, watchVoiceChanges } from "./mobile/voice-entry";

/** What the Chats screen tells the bar about its heads stack; null where there is no stack yet. */
export interface HeadsBarState {
  /** The stack is fanned out: the chat list itself, or a switcher laid over an open chat. */
  open: boolean;
}

export interface PhoneNavInput {
  /** The router view on screen ("dashboard", "settings", "sessions", "settings-voice", ...). */
  view: string;
  /** The Chats screen's stack, or null/undefined when it has nothing to stack. */
  heads: HeadsBarState | null | undefined;
  /** A chat's pane fills the screen (`data-mobile-pane="chat"`). */
  chatOpen: boolean;
}

/** Whether the bar stands on this screen. Top-level screens only; the one place the answer
 *  is not just the view is Chats, where an open chat hides it unless the stack is fanned. */
export function phoneNavShown(i: PhoneNavInput): boolean {
  if (i.view === "dashboard" || i.view === "settings" || i.view === "voice") return true;
  if (i.view !== "sessions") return false;
  return i.heads ? i.heads.open : !i.chatOpen;
}

/** The bar button a screen lights up; Jarvis leaves the page, so it never does. */
export function phoneNavOn(view: string): "chats" | "voice" | "dash" | "settings" | null {
  if (view === "sessions") return "chats";
  if (view === "voice") return "voice";
  if (view === "dashboard") return "dash";
  if (view === "settings") return "settings";
  return null;
}

const BUTTONS = [
  { key: "chats", icon: "chats-circle", label: "Chats" },
  { key: "voice", icon: "microphone", label: "Record a voice note" },
  { key: "dash", icon: "squares-four", label: "Dashboard" },
  { key: "jarvis", icon: "user-sound", label: "Jarvis" },
  { key: "settings", icon: "gear", label: "Settings" },
];

let bar: HTMLElement | null = null;
let view = "";
let heads: HeadsBarState | null | undefined;
let paneObserver: MutationObserver | null = null;

function chatOpen(): boolean {
  return document.querySelector(".view-sessions")?.getAttribute("data-mobile-pane") === "chat";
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
  if (key === "chats") {
    // On Chats the stack stands over the page, so Chats puts it away, back onto the open chat.
    if (getActiveView() !== "sessions") showView("sessions");
    else if (chatOpen()) document.dispatchEvent(new Event("phone-nav-chats"));
    return;
  }
  showView(key === "dash" ? "dashboard" : key);
}

function paint(): void {
  if (!bar) return;
  const mic = bar.querySelector<HTMLButtonElement>('[data-bar="voice"]')!;
  mic.hidden = !voiceEntryAvailable();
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
  const shown = phoneNavShown({ view, heads, chatOpen: chatOpen() });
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
  // A chat opening or closing flips the pane attribute without any router change.
  const app = document.getElementById("app");
  if (app) {
    paneObserver = new MutationObserver(paint);
    paneObserver.observe(app, { attributes: true, attributeFilter: ["data-mobile-pane"], subtree: true });
  }
  // The recorder's live dot follows it, including a note started from the tile or the notification.
  if (voiceEntryAvailable()) watchVoiceChanges(paint, "phone-nav");
  view = getActiveView();
  paint();
}

/** Router hook: repaints the bar for the screen just shown. */
export function syncPhoneNav(next: string): void {
  view = next;
  // A screen with no stack of its own has no say in the bar from the Chats screen.
  if (next !== "sessions") heads = undefined;
  paint();
}

/** The Chats screen's hook, from its heads render. */
export function setPhoneNavHeads(state: HeadsBarState | null): void {
  heads = state;
  paint();
}

/** Test-only: unmounts the bar so a spec can mount a fresh one. */
export function resetPhoneNavForTests(): void {
  paneObserver?.disconnect();
  paneObserver = null;
  bar?.remove();
  bar = null;
  view = "";
  heads = undefined;
  delete document.body.dataset.phoneNav;
}
