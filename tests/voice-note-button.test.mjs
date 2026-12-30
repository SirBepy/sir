// @vitest-environment jsdom
// asserts: src/shared/mobile/voice-note-button.ts, src/shared/phone-nav.ts, src/views/sessions/session-header.ts
// Jarvis's phone header carries the Record a voice note button in its lead slot (Joe 2026-12-28):
// only on Jarvis, only in the app's own transport, only where the Android bridge offers a
// recorder, and it shows the recording state, including a note started from the tile.

import { beforeEach, describe, expect, it, vi } from "vitest";

const phone = { remote: true };
vi.mock("../src/shared/transport", async (original) => ({ ...(await original()), isRemote: () => phone.remote }));
const showView = vi.fn();
vi.mock("../src/shared/navigation", async (original) => ({ ...(await original()), showView, getActiveView: () => "sessions" }));
const noteRecorderOpened = vi.fn();
vi.mock("../src/shared/screen-prefetch", async (original) => ({ ...(await original()), noteRecorderOpened }));

const { syncJarvisVoiceNote } = await import("../src/shared/mobile/voice-note-button.ts");

let status = "idle";
const openRecorder = vi.fn(() => '{"ok":true}');
const bridge = () => ({ openRecorder, state: () => JSON.stringify({ status }) });

const header = () => {
  const el = document.createElement("header");
  el.className = "session-header";
  el.innerHTML = `<span class="session-header-lead"></span><div class="title">Jarvis</div>`;
  document.body.appendChild(el);
  return el;
};
const mic = (el) => el.querySelector(".session-header-lead .voice-note-btn");

beforeEach(() => {
  document.body.innerHTML = "";
  delete window.ConductorVoice;
  phone.remote = true;
  status = "idle";
  openRecorder.mockClear();
  noteRecorderOpened.mockClear();
});

describe("Jarvis's header voice note button", () => {
  it("is the lead slot's button on Jarvis in the Android app, and opens the recorder", () => {
    window.ConductorVoice = bridge();
    const h = header();
    syncJarvisVoiceNote(h, true);
    expect(mic(h)).toBeTruthy();
    expect(mic(h).getAttribute("aria-label")).toBe("Record a voice note");
    mic(h).click();
    expect(openRecorder).toHaveBeenCalledTimes(1);
    expect(noteRecorderOpened).toHaveBeenCalledTimes(1);
  });

  it("does not stack a second button when the header syncs again", () => {
    window.ConductorVoice = bridge();
    const h = header();
    syncJarvisVoiceNote(h, true);
    syncJarvisVoiceNote(h, true);
    expect(h.querySelectorAll(".voice-note-btn")).toHaveLength(1);
  });

  it("is absent in a phone browser (no bridge), on the desktop, and in any chat but Jarvis", () => {
    const noBridge = header();
    syncJarvisVoiceNote(noBridge, true);
    expect(mic(noBridge)).toBeNull();

    window.ConductorVoice = bridge();
    phone.remote = false;
    const desktop = header();
    syncJarvisVoiceNote(desktop, true);
    expect(mic(desktop)).toBeNull();

    phone.remote = true;
    const other = header();
    syncJarvisVoiceNote(other, false);
    expect(mic(other)).toBeNull();
  });

  it("goes when the header turns into another chat's", () => {
    window.ConductorVoice = bridge();
    const h = header();
    syncJarvisVoiceNote(h, true);
    syncJarvisVoiceNote(h, false);
    expect(mic(h)).toBeNull();
  });

  it("wears the recording state while a note records or is paused, and drops it when it stops", () => {
    window.ConductorVoice = bridge();
    const h = header();
    syncJarvisVoiceNote(h, true);
    for (const live of ["recording", "paused"]) {
      status = live;
      window.__ccVoiceChanged();
      expect(mic(h).classList.contains("is-recording"), live).toBe(true);
      expect(mic(h).querySelector("i").className).toBe("ph-fill ph-microphone");
      expect(mic(h).getAttribute("aria-label")).toBe("Voice note recording, open the recorder");
    }
    status = "idle";
    window.__ccVoiceChanged();
    expect(mic(h).classList.contains("is-recording")).toBe(false);
    expect(mic(h).querySelector("i").className).toBe("ph ph-microphone");
    expect(mic(h).getAttribute("aria-label")).toBe("Record a voice note");
  });
});
