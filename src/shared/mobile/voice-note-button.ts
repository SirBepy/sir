// The "Record a voice note" button: its look while a note records and the press that opens the
// recorder. Two homes share it: the phone bar's recorder place (phone-nav.ts, off while
// recorder-place.ts says so) and the icon button in the phone header's lead slot on Jarvis (Joe
// 2026-12-28, chose "top left of Jarvis's header" over a row in the ⋮ sheet).

import "./voice-note-button.css";
import { getActiveView } from "../navigation";
import { noteRecorderOpened } from "../screen-prefetch";
import { isRemote } from "../transport";
import { openVoiceRecorder, voiceEntryAvailable, voiceRecording, watchVoiceChanges } from "./voice-entry";

const HEADER_BTN = "voice-note-btn";

/** Opens the recorder: its screen where the bridge can drive it, else the bundled shell page. */
export function pressVoiceNote(): void {
  if (getActiveView() !== "voice" && openVoiceRecorder()) noteRecorderOpened();
}

/** Hides `btn` when the bridge offers no recorder, else draws the recording state: the filled
 *  icon, the `is-recording` class (colour and pulse) and the label that says so. */
export function paintVoiceNote(btn: HTMLElement, available: boolean): void {
  btn.hidden = !available;
  const live = available && voiceRecording();
  btn.classList.toggle("is-recording", live);
  const icon = btn.querySelector("i");
  if (icon) icon.className = live ? "ph-fill ph-microphone" : "ph ph-microphone";
  btn.setAttribute("aria-label", live ? "Voice note recording, open the recorder" : "Record a voice note");
}

let stopWatching: (() => void) | null = null;

function repaintHeaderButtons(): void {
  const btns = document.querySelectorAll<HTMLElement>(`.${HEADER_BTN}`);
  // A header rebuilt without a sync leaves nothing to paint: stop listening.
  if (!btns.length) { stopWatching?.(); stopWatching = null; return; }
  const available = voiceEntryAvailable();
  btns.forEach((b) => paintVoiceNote(b, available));
}

/** Puts the mic in a pane header's lead slot when `jarvis` is open on the phone (the app's own
 *  transport) and the Android bridge offers a recorder, and takes it out otherwise. A phone
 *  browser and the desktop have no bridge, so they get no button. Idempotent: the header syncs on
 *  every session update. */
export function syncJarvisVoiceNote(headerEl: HTMLElement, jarvis: boolean): void {
  const lead = headerEl.querySelector<HTMLElement>(".session-header-lead");
  if (!lead) return;
  let btn = lead.querySelector<HTMLButtonElement>(`.${HEADER_BTN}`);
  if (!jarvis || !isRemote() || !voiceEntryAvailable()) { btn?.remove(); return; }
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = `icon-btn ${HEADER_BTN}`;
    btn.innerHTML = `<i class="ph ph-microphone"></i>`;
    btn.addEventListener("click", pressVoiceNote);
    lead.prepend(btn);
  }
  paintVoiceNote(btn, true);
  // The tile and the notification start notes too: the native side tells the page on every change.
  stopWatching ??= watchVoiceChanges(repaintHeaderButtons, "jarvis-header-mic");
}
