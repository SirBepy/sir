// @vitest-environment jsdom
// asserts: src/views/voice/voice.ts, src/views/voice/voice-bridge.ts, src/views/voice/voice-format.ts, src/shared/mobile/voice-entry.ts
// The phone's recorder screen drives the native ConductorVoice bridge alone: it records, lists and
// opens from the bar with no PC, and one native change hook feeds every screen that listens.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shown = [];
vi.mock("../src/shared/navigation", () => ({ showView: (n) => shown.push(n), getActiveView: () => "dashboard" }));

const entry = await import("../src/shared/mobile/voice-entry.ts");
const { fmtClock, fmtSize, fmtWhen, rowBadge, uploadPercent } = await import("../src/views/voice/voice-format.ts");
const { readState, readList, startRecording } = await import("../src/views/voice/voice-bridge.ts");
const { renderVoiceRecorder, renderVoiceList } = await import("../src/views/voice/voice.ts");

function fakeBridge(extra = {}) {
  const b = {
    status: "idle", elapsedMs: 0, error: null, rows: [], startResult: "started", calls: [],
    startedAt: 0,
    state() { return JSON.stringify({ bridgeVersion: 2, supported: true, status: this.status, elapsedMs: this.status === "recording" ? Date.now() - this.startedAt : this.elapsedMs, error: this.error, micPermission: true }); },
    start() { this.calls.push("start"); if (this.startResult === "started") { this.status = "recording"; this.startedAt = Date.now(); } return JSON.stringify({ ok: true, result: this.startResult }); },
    stop() { this.calls.push("stop"); this.status = "idle"; this.rows.unshift({ id: "r1", recordedAtMs: Date.now(), durationMs: 5000, sizeBytes: 2048, bytesUploaded: 0, state: "saved", error: null }); return '{"ok":true}'; },
    list() { return JSON.stringify(this.rows); },
    dismissError() { this.error = null; return '{"ok":true}'; },
    ...extra,
  };
  window.ConductorVoice = b;
  return b;
}

beforeEach(() => { shown.length = 0; document.body.innerHTML = ""; vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] }); });
afterEach(() => { vi.useRealTimers(); delete window.ConductorVoice; delete window.__ccVoiceChanged; });

describe("voice-entry", () => {
  it("offers the in-app recorder only when the bridge can drive a recording", () => {
    expect(entry.voiceViewAvailable()).toBe(false);
    window.ConductorVoice = { openRecorder: () => '{"ok":true}', state: () => "{}" };
    expect(entry.voiceViewAvailable()).toBe(false);
    expect(entry.voiceEntryAvailable()).toBe(true);
    fakeBridge();
    expect(entry.voiceViewAvailable()).toBe(true);
  });

  it("opens the recorder view inside the app instead of calling the shell page", () => {
    const opened = vi.fn(() => '{"ok":true}');
    fakeBridge({ openRecorder: opened });
    expect(entry.openVoiceRecorder()).toBe(true);
    expect(shown).toEqual(["voice"]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("an older bridge with only openRecorder still loads the shell page", () => {
    const opened = vi.fn(() => '{"ok":true}');
    window.ConductorVoice = { openRecorder: opened, state: () => "{}" };
    expect(entry.openVoiceRecorder()).toBe(true);
    expect(opened).toHaveBeenCalledWith("recorder");
    expect(shown).toEqual([]);
  });

  it("one native change hook reaches every owner, and a disposer removes only its own", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = entry.watchVoiceChanges(a, "a");
    entry.watchVoiceChanges(b, "b");
    window.__ccVoiceChanged();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1]);
    offA();
    window.__ccVoiceChanged();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 2]);
    // The same owner registering again replaces its listener instead of stacking.
    const b2 = vi.fn();
    entry.watchVoiceChanges(b2, "b");
    window.__ccVoiceChanged();
    expect([b.mock.calls.length, b2.mock.calls.length]).toEqual([2, 1]);
  });
});

describe("bridge reads", () => {
  it("reads junk as absent and an unknown status as idle", () => {
    window.ConductorVoice = { state: () => "not json", list: () => '{"not":"an array"}' };
    expect(readState()).toBeNull();
    expect(readList()).toBeNull();
    window.ConductorVoice = { state: () => '{"status":"weird","elapsedMs":"x"}' };
    expect(readState()).toMatchObject({ status: "idle", elapsedMs: 0, supported: true, error: null });
  });

  it("leaves out a recording still being written and reads an unknown state as saved text", () => {
    window.ConductorVoice = { list: () => JSON.stringify([{ id: "a", state: "recording" }, { id: "b", state: "uploaded", recordedAtMs: 1 }]) };
    expect(readList().map((r) => r.id)).toEqual(["b"]);
    expect(rowBadge({ state: "from-the-future", sizeBytes: 0, bytesUploaded: 0 }).text).toBe("Saved on phone");
  });

  it("start tells why it did not start", () => {
    fakeBridge({ startResult: "locked" });
    expect(startRecording()).toBe("locked");
  });
});

describe("formatting", () => {
  it("clock, size, when and upload percent", () => {
    expect(fmtClock(0)).toBe("00:00");
    expect(fmtClock(65_000)).toBe("01:05");
    expect(fmtClock(3_725_000)).toBe("1:02:05");
    expect(fmtSize(0)).toBe("");
    expect(fmtSize(2048)).toBe("2 KB");
    expect(fmtSize(3 * 1024 * 1024)).toBe("3.0 MB");
    const now = new Date(2026, 11, 16, 15, 0);
    expect(fmtWhen(new Date(2026, 11, 16, 9, 5).getTime(), now)).toMatch(/^Today, /);
    expect(fmtWhen(new Date(2026, 11, 15, 9, 5).getTime(), now)).toMatch(/^Yesterday, /);
    const row = { state: "uploading", sizeBytes: 200, bytesUploaded: 50 };
    expect(uploadPercent(row)).toBe(25);
    expect(rowBadge(row).text).toBe("Uploading 25%");
    expect(uploadPercent({ ...row, state: "saved" })).toBeNull();
  });
});

describe("the recorder screen", () => {
  it("starts and stops through the bridge and shows the clock moving", () => {
    const b = fakeBridge();
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    const btn = () => root.querySelector(".vv-btn");
    expect(btn().getAttribute("aria-label")).toBe("Start recording");
    btn().click();
    expect(b.calls).toEqual(["start"]);
    expect(btn().getAttribute("aria-label")).toBe("Stop recording");
    expect(root.querySelector(".view-voice").dataset.rec).toBe("on");
    vi.advanceTimersByTime(3000);
    expect(root.querySelector(".vv-timer").textContent).toBe("00:03");
    btn().click();
    expect(b.calls).toEqual(["start", "stop"]);
    expect(btn().getAttribute("aria-label")).toBe("Start recording");
    off();
  });

  it("a note started elsewhere (the tile) shows up when the native side calls the change hook", () => {
    const b = fakeBridge();
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    b.status = "recording";
    window.__ccVoiceChanged();
    expect(root.querySelector(".vv-btn").getAttribute("aria-label")).toBe("Stop recording");
    off();
  });

  it("a locked app says so and keeps the button on Start", () => {
    fakeBridge({ startResult: "locked" });
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    root.querySelector(".vv-btn").click();
    expect(root.querySelector(".vv-safe p").textContent).toMatch(/Unlock/);
    expect(root.querySelector(".vv-btn").getAttribute("aria-label")).toBe("Start recording");
    off();
  });

  it("leaving the screen stops its timer and its listener, and never stops the recording", () => {
    const b = fakeBridge();
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    root.querySelector(".vv-btn").click();
    off();
    const polls = vi.getTimerCount();
    expect(polls).toBe(0);
    expect(b.status).toBe("recording");
    expect(b.calls).toEqual(["start"]);
  });

  it("the list icon opens the recordings list", () => {
    fakeBridge();
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    root.querySelector(".vv-list-btn").click();
    expect(shown).toEqual(["voice-list"]);
    off();
  });

  it("a bridge that stops answering stops claiming a recording, after a few misses", () => {
    const b = fakeBridge();
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    root.querySelector(".vv-btn").click();
    expect(root.querySelector(".vv-btn").getAttribute("aria-label")).toBe("Stop recording");
    b.state = () => { throw new Error("service gone"); };
    // One bad read is a blip: the screen keeps its last state.
    vi.advanceTimersByTime(1000);
    expect(root.querySelector(".vv-btn").getAttribute("aria-label")).toBe("Stop recording");
    vi.advanceTimersByTime(3000);
    expect(root.querySelector(".vv-btn").getAttribute("aria-label")).toBe("Start recording");
    off();
  });

  it("a micPermission change repaints the hint without waiting for a status change", () => {
    const b = fakeBridge();
    const origState = b.state;
    b.state = function state() { return JSON.stringify({ ...JSON.parse(origState.call(this)), micPermission: this.mic }); };
    b.mic = false;
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    expect(root.querySelector(".vv-safe p").textContent).toMatch(/allow the microphone/);
    b.mic = true;
    vi.advanceTimersByTime(1500);
    expect(root.querySelector(".vv-safe p").textContent).toBe("");
    off();
  });

  it("with no bridge at all (a desktop landing on #voice) Start is off and the screen says why", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceRecorder(root);
    expect(root.querySelector(".vv-btn").disabled).toBe(true);
    expect(root.querySelector(".vv-safe p").textContent).toMatch(/cannot record/);
    off();
  });
});

describe("the recordings list", () => {
  it("draws a row per recording with its state, and updates in place on a change", () => {
    const b = fakeBridge();
    b.rows = [
      { id: "a", recordedAtMs: Date.now(), durationMs: 61000, sizeBytes: 2048, bytesUploaded: 0, state: "saved", error: null },
      { id: "b", recordedAtMs: Date.now() - 1000, durationMs: 1000, sizeBytes: 100, bytesUploaded: 40, state: "uploading", error: null },
    ];
    const root = document.createElement("div");
    document.body.append(root);
    const off = renderVoiceList(root);
    const rows = root.querySelectorAll(".vv-row");
    expect(rows).toHaveLength(2);
    expect(rows[1].querySelector(".vv-badge").textContent).toContain("Uploading 40%");
    const firstNode = rows[0];
    b.rows[1].bytesUploaded = 80;
    window.__ccVoiceChanged();
    expect(root.querySelectorAll(".vv-row")[0]).toBe(firstNode);
    expect(root.querySelectorAll(".vv-row")[1].querySelector(".vv-badge").textContent).toContain("80%");
    off();
  });

  it("shows an empty line, and Retry only where the bridge can retry", () => {
    const b = fakeBridge();
    const root = document.createElement("div");
    document.body.append(root);
    let off = renderVoiceList(root);
    expect(root.querySelector(".vv-empty")).not.toBeNull();
    off();
    b.rows = [{ id: "f", recordedAtMs: 1, durationMs: 0, sizeBytes: 1, bytesUploaded: 0, state: "failed", error: "No route" }];
    off = renderVoiceList(root);
    expect(root.querySelector(".vv-retry")).toBeNull();
    off();
    const retry = vi.fn(() => '{"ok":true}');
    b.retry = retry;
    off = renderVoiceList(root);
    root.querySelector(".vv-retry").click();
    expect(retry).toHaveBeenCalledWith("f");
    expect(root.querySelector(".vv-row-error").textContent).toBe("No route");
    off();
  });
});
