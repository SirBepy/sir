// A question option's `sound`: one play/pause chip at the end of its row (Joe's pick, mockup
// 9e19d6eda round 2, variant A) so he can audition several sounds on the card and then pick.
//
// The file is read through `read_image_file` (the same command, and so the same host routing
// and project-root confinement, as the option pictures: a chat mirrored from a paired machine
// reads the sound off THAT machine's disk) and played from a blob URL. Hard rules:
//  - nothing ever plays by itself: only a press on a chip starts a sound;
//  - one sound at a time, starting one stops the other;
//  - pressing play never picks the option (the chip is inside the row's <label>, so every
//    handler here preventDefaults);
//  - the state lives here, not in the card's DOM, because a pick rebuilds the rows.

import { escapeHtml } from "../../../shared/escape-html";
import { invoke } from "../../../shared/ipc";

export type SoundState = "idle" | "loading" | "playing" | "paused" | "finished" | "failed";

interface Entry {
  key: string;
  path: string;
  sessionId: string | undefined;
  promptId: string;
  state: SoundState;
  /** The decoded player; absent until the first press has read the file. */
  audio?: HTMLAudioElement;
  url?: string;
}

const entries = new Map<string, Entry>();
/** The entry that is playing or paused, so starting another can stop it. */
let current: Entry | null = null;

const keyOf = (promptId: string, sessionId: string | undefined, path: string): string => `${promptId}|${sessionId ?? ""}|${path}`;

const FAILED_TEXT = "Could not play this sound. Try again.";

function entryFor(promptId: string, sessionId: string | undefined, path: string): Entry {
  const key = keyOf(promptId, sessionId, path);
  let e = entries.get(key);
  if (!e) {
    e = { key, path, sessionId, promptId, state: "idle" };
    entries.set(key, e);
  }
  return e;
}

/** `0:07`, `1:24`. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const ICON: Record<SoundState, string> = {
  idle: "ph-play",
  loading: "ph-circle-notch",
  playing: "ph-pause",
  paused: "ph-play",
  finished: "ph-arrow-counter-clockwise",
  failed: "ph-warning",
};

const LABEL: Record<SoundState, string> = {
  idle: "Play sound",
  loading: "Loading sound",
  playing: "Pause sound",
  paused: "Play sound",
  finished: "Play sound again",
  failed: FAILED_TEXT,
};

function timeText(e: Entry): string {
  const a = e.audio;
  if (!a || !Number.isFinite(a.duration)) return "";
  return e.state === "playing" || e.state === "paused" ? `${clock(a.currentTime)} / ${clock(a.duration)}` : clock(a.duration);
}

function progress(e: Entry): number {
  const a = e.audio;
  return a && Number.isFinite(a.duration) && a.duration > 0 && (e.state === "playing" || e.state === "paused") ? Math.min(1, a.currentTime / a.duration) : 0;
}

/** The chip and its length, drawn for the entry's state right now (a rebuilt row picks up where it was). */
export function soundChipHtml(path: string, owner: { promptId?: string; sessionId?: string }): string {
  const e = entryFor(owner.promptId ?? "", owner.sessionId, path);
  const attrs = `data-sound-key="${escapeHtml(e.key)}" data-sound="${escapeHtml(path)}" data-sound-prompt="${escapeHtml(e.promptId)}" data-sound-session="${escapeHtml(e.sessionId ?? "")}"`;
  return `<span class="prompt-opt__sound" ${attrs} data-state="${e.state}" style="--p:${progress(e)}">`
    + `<span class="prompt-opt__time">${escapeHtml(timeText(e))}</span>`
    + `<button type="button" class="prompt-opt__play" ${attrs} data-state="${e.state}" title="${escapeHtml(LABEL[e.state])}" aria-label="${escapeHtml(LABEL[e.state])}"><i class="ph ${ICON[e.state]}"></i></button>`
    + `</span>`;
}

/** Repaints every chip of this entry in place: a tick of the player must not rebuild the card. */
function paint(e: Entry): void {
  document.querySelectorAll<HTMLElement>(".prompt-opt__sound").forEach((chip) => {
    if (chip.dataset.soundKey !== e.key) return;
    chip.dataset.state = e.state;
    chip.style.setProperty("--p", String(progress(e)));
    const time = chip.querySelector(".prompt-opt__time");
    if (time) time.textContent = timeText(e);
    const btn = chip.querySelector<HTMLButtonElement>(".prompt-opt__play");
    if (!btn) return;
    btn.dataset.state = e.state;
    btn.title = LABEL[e.state];
    btn.setAttribute("aria-label", LABEL[e.state]);
    const icon = btn.querySelector("i");
    if (icon) icon.className = `ph ${ICON[e.state]}`;
  });
}

function set(e: Entry, state: SoundState): void {
  e.state = state;
  paint(e);
}

function release(e: Entry): void {
  e.audio?.pause();
  if (e.url) URL.revokeObjectURL(e.url);
  e.audio = undefined;
  e.url = undefined;
}

function blobOf(data: { mime?: string; base64?: string } | undefined): Blob | null {
  if (!data?.mime?.startsWith("audio/") || !data.base64) return null;
  const bin = atob(data.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: data.mime });
}

async function load(e: Entry): Promise<boolean> {
  set(e, "loading");
  try {
    const data = await invoke<{ mime: string; base64: string }>("read_image_file", { path: e.path, sessionId: e.sessionId });
    // The card died while the file was being read: nothing is left to play it for.
    if (entries.get(e.key) !== e) return false;
    const blob = blobOf(data);
    if (!blob) throw new Error("not audio");
    e.url = URL.createObjectURL(blob);
    const audio = new Audio(e.url);
    audio.addEventListener("timeupdate", () => paint(e));
    audio.addEventListener("loadedmetadata", () => paint(e));
    audio.addEventListener("ended", () => {
      if (current === e) current = null;
      set(e, "finished");
    });
    audio.addEventListener("error", () => {
      if (current === e) current = null;
      release(e);
      set(e, "failed");
    });
    e.audio = audio;
    return true;
  } catch {
    if (entries.get(e.key) === e) set(e, "failed");
    return false;
  }
}

/** A press on a chip: play, pause or replay its sound, and stop whichever other one was sounding. */
export async function pressSound(promptId: string, sessionId: string | undefined, path: string): Promise<void> {
  const e = entryFor(promptId, sessionId, path);
  if (e.state === "loading") return;
  if (e.state === "playing") {
    e.audio?.pause();
    set(e, "paused");
    return;
  }
  if (current && current !== e) {
    current.audio?.pause();
    if (current.audio) current.audio.currentTime = 0;
    set(current, "idle");
    current = null;
  }
  if (!e.audio && !(await load(e))) return;
  const audio = e.audio!;
  if (e.state === "finished") audio.currentTime = 0;
  try {
    await audio.play();
  } catch {
    release(e);
    set(e, "failed");
    return;
  }
  current = e;
  set(e, "playing");
}

/** Wires one delegated listener for the chips under `host`; returns the function that removes it. */
export function wireSoundChips(host: HTMLElement): () => void {
  const onClick = (ev: MouseEvent): void => {
    const btn = (ev.target as Element).closest<HTMLButtonElement>(".prompt-opt__play");
    if (!btn || !host.contains(btn)) return;
    // The chip sits inside the option's <label>: without this a press would also pick the option.
    ev.preventDefault();
    ev.stopPropagation();
    void pressSound(btn.dataset.soundPrompt ?? "", btn.dataset.soundSession || undefined, btn.dataset.sound ?? "");
  };
  host.addEventListener("click", onClick);
  return () => host.removeEventListener("click", onClick);
}

/** The prompt is dead: its sounds stop and everything read for it is forgotten. */
export function dropPromptSounds(promptId: string): void {
  for (const [key, e] of [...entries]) {
    if (e.promptId !== promptId) continue;
    if (current === e) current = null;
    release(e);
    entries.delete(key);
  }
}

/** Forgets everything; for tests. */
export function resetSounds(): void {
  for (const e of entries.values()) release(e);
  entries.clear();
  current = null;
}
