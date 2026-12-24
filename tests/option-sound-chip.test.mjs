// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/option-sound.ts, src/views/sessions/permission-modal/question-ui-templates.ts
// pc-2010: an option with a `sound` gets one play/pause chip in its row (Joe's pick, mockup 9e19d6eda,
// variant A). A press plays it, never picks the option, and starts no other sound at once.
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invoke(...a) }));

import { dropPromptSounds, resetSounds, wireSoundChips } from "../src/views/sessions/permission-modal/option-sound";
import { optsRowsHtml } from "../src/views/sessions/permission-modal/question-ui-templates";

class FakeAudio {
  static all = [];
  listeners = {};
  currentTime = 0;
  duration = 3;
  paused = true;
  constructor(url) {
    this.url = url;
    FakeAudio.all.push(this);
  }
  addEventListener(name, fn) {
    (this.listeners[name] ??= []).push(fn);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  emit(name) {
    (this.listeners[name] ?? []).forEach((f) => f());
  }
}

const owner = { promptId: "p1", sessionId: "s1" };
const q = { question: "Which pickup sound?", options: [{ label: "Chime", sound: "C:/snd/chime.wav" }, { label: "Blip", sound: "C:/snd/blip.ogg" }, { label: "Plain" }] };

let host;
const mount = () => {
  host = document.createElement("div");
  host.innerHTML = optsRowsHtml(q, 0, new Map(), "None", null, owner);
  document.body.append(host);
  wireSoundChips(host);
};
const chip = (i) => host.querySelectorAll(".prompt-opt__play")[i];
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetSounds();
  FakeAudio.all = [];
  document.body.innerHTML = "";
  invoke.mockReset();
  invoke.mockResolvedValue({ mime: "audio/wav", base64: btoa("RIFFxxxx") });
  globalThis.Audio = FakeAudio;
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  mount();
});

describe("an option's sound chip", () => {
  it("draws one chip per sound option and none on a plain one", () => {
    expect(host.querySelectorAll(".prompt-opt__play").length).toBe(2);
    expect(host.querySelectorAll(".prompt-opt")[2].querySelector(".prompt-opt__sound")).toBeNull();
    expect(chip(0).dataset.state).toBe("idle");
  });

  it("reads the file through the host-routed command and plays it on a press, without picking the option", async () => {
    chip(0).click();
    await settle();
    expect(invoke).toHaveBeenCalledWith("read_image_file", { path: "C:/snd/chime.wav", sessionId: "s1" });
    expect(FakeAudio.all.length).toBe(1);
    expect(FakeAudio.all[0].paused).toBe(false);
    expect(chip(0).dataset.state).toBe("playing");
    expect(host.querySelector('input[name="q-0"]').checked).toBe(false);
  });

  it("toggles pause and play on the same chip", async () => {
    chip(0).click();
    await settle();
    chip(0).click();
    await settle();
    expect(chip(0).dataset.state).toBe("paused");
    expect(FakeAudio.all[0].paused).toBe(true);
    chip(0).click();
    await settle();
    expect(chip(0).dataset.state).toBe("playing");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("plays one sound at a time: starting another stops the first", async () => {
    chip(0).click();
    await settle();
    chip(1).click();
    await settle();
    expect(FakeAudio.all[0].paused).toBe(true);
    expect(chip(0).dataset.state).toBe("idle");
    expect(chip(1).dataset.state).toBe("playing");
  });

  it("ends in the replay state and survives a rebuild of the rows", async () => {
    chip(0).click();
    await settle();
    FakeAudio.all[0].emit("ended");
    expect(chip(0).dataset.state).toBe("finished");
    const rebuilt = optsRowsHtml(q, 0, new Map(), "None", null, owner);
    expect(rebuilt).toContain('data-state="finished"');
  });

  it("shows a quiet failed state when the file cannot be read, and a press tries again", async () => {
    invoke.mockRejectedValueOnce(new Error("outside every project root"));
    chip(0).click();
    await settle();
    expect(chip(0).dataset.state).toBe("failed");
    expect(chip(0).title).toBe("Could not play this sound. Try again.");
    chip(0).click();
    await settle();
    expect(chip(0).dataset.state).toBe("playing");
  });

  it("refuses a file that is not audio", async () => {
    invoke.mockResolvedValueOnce({ mime: "image/png", base64: "AA==" });
    chip(0).click();
    await settle();
    expect(chip(0).dataset.state).toBe("failed");
    expect(FakeAudio.all.length).toBe(0);
  });

  it("starts nothing by itself", () => {
    expect(invoke).not.toHaveBeenCalled();
    expect(FakeAudio.all.length).toBe(0);
  });

  it("forgets a dead prompt's sounds and stops them", async () => {
    chip(0).click();
    await settle();
    dropPromptSounds("p1");
    expect(FakeAudio.all[0].paused).toBe(true);
    expect(optsRowsHtml(q, 0, new Map(), "None", null, owner)).not.toContain('data-state="playing"');
  });
});
