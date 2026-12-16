// The SPA's way into the Android app's voice recorder (docs/architecture/voice-notes.md).
// Two shapes of the native `ConductorVoice` bridge exist: a build with `start`, `stop`, `list`
// and `state` lets the SPA draw the recorder itself (views/voice), which works with no PC and
// is untouched by a link drop; a build with only `openRecorder` (bridge version 2) loads the
// bundled shell page instead. A phone browser and the desktop have no bridge and see no recorder.

import { showView } from "../navigation";

interface VoiceBridge {
  openRecorder?: (view: string) => string;
  state?: () => string;
  start?: () => string;
  stop?: () => string;
  list?: () => string;
}

function bridge(): VoiceBridge | null {
  if (typeof window === "undefined") return null;
  return (window as { ConductorVoice?: VoiceBridge }).ConductorVoice ?? null;
}

/** The bridge can run a recording from this page: the in-app recorder view works. */
export function voiceViewAvailable(): boolean {
  const b = bridge();
  return !!b && typeof b.start === "function" && typeof b.stop === "function"
    && typeof b.list === "function" && typeof b.state === "function";
}

export function voiceEntryAvailable(): boolean {
  return voiceViewAvailable() || typeof bridge()?.openRecorder === "function";
}

/** True while a note is being taken (paused for a call counts): the head shows a live dot. */
export function voiceRecording(): boolean {
  const state = bridge()?.state;
  if (typeof state !== "function") return false;
  try {
    const status = (JSON.parse(state.call(bridge())) as { status?: string }).status;
    return status === "recording" || status === "paused";
  } catch {
    return false;
  }
}

/** Opens the recorder: the in-app view where the bridge can drive it, else the bundled shell page
 *  (which leaves the SPA). Returns false when the bridge refused (app lock up) or is absent. */
export function openVoiceRecorder(): boolean {
  if (voiceViewAvailable()) {
    showView("voice");
    return true;
  }
  const b = bridge();
  if (typeof b?.openRecorder !== "function") return false;
  try {
    return (JSON.parse(b.openRecorder("recorder")) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

// The native side calls one function, `window.__ccVoiceChanged()`, on every recorder or index
// change. Several screens listen (the bar, the chat heads, the recorder view), so it fans out to
// one listener per owner name: a screen that registers again replaces its own listener.
const listeners = new Map<string, () => void>();

function fanOut(): void {
  for (const fn of [...listeners.values()]) {
    try { fn(); } catch (e) { console.error("voice change listener failed", e); }
  }
}

/** Runs `onChange` on every recorder or index change until the returned disposer is called. */
export function watchVoiceChanges(onChange: () => void, owner = "default"): () => void {
  listeners.set(owner, onChange);
  (window as { __ccVoiceChanged?: () => void }).__ccVoiceChanged = fanOut;
  return () => { if (listeners.get(owner) === onChange) listeners.delete(owner); };
}
