// @vitest-environment jsdom
//
// A running dictation must reach the box before anything rebuilds or sends it. The question card
// rebuilds its answer box on every pick, tab change and attachment, and used to destroy the box's
// voice with it, so the recording stopped and the words spoken last were lost. Ctrl+Enter (the
// card's document handler and a box's own onCtrlEnter, e.g. the lightbox caption) used to send
// without waiting for the transcript.
//
// asserts: src/shared/chat/composer-field.ts, src/views/sessions/permission-modal/answer-field.ts, src/views/sessions/permission-modal/question-ui.ts

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock, voices } = vi.hoisted(() => ({
  invokeMock: vi.fn().mockResolvedValue([]),
  voices: [],
}));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));
vi.mock("tauri-plugin-clipboard-api", () => ({
  hasFiles: vi.fn().mockResolvedValue(false),
  readFiles: vi.fn().mockResolvedValue([]),
}));
// A recording voice that lands " spoken" in the box a moment after it is told to stop, the way the
// sidecar's trailing flush does, and notes when it is destroyed.
vi.mock("../src/shared/chat/voice/composer-voice.ts", () => ({
  voiceDictationEnabled: () => true,
  ComposerVoice: class {
    constructor(cb) {
      this.cb = cb;
      this.state = "idle";
      this.commitPos = 0;
      this.volatileLen = 0;
      this.isUsed = false;
      this.rewritePending = false;
      this.destroyed = false;
      this.stops = 0;
      voices.push(this);
    }
    mount(_mic, textarea) { this.textarea = textarea; }
    warm() {}
    reset() {}
    subscribe() { return () => {}; }
    async toggle() { this.state = "recording"; }
    async stopDictation() {
      if (this.state !== "recording") return;
      this.stops += 1;
      await new Promise((r) => setTimeout(r, 20));
      this.textarea.value += " spoken";
      this.state = "idle";
      this.cb.onAfterEdit();
    }
    async finishForSend() { await this.stopDictation(); }
    destroy() { this.destroyed = true; }
  },
}));

const { renderQuestionUI } = await import("../src/views/sessions/permission-modal/question-ui.ts");
const { wireComposerField, composerFieldHtml } = await import("../src/shared/chat/composer-field.ts");

const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));

function open() {
  const opts = {
    questions: [{ question: "Pick one?", header: "Choice", options: [{ label: "A" }, { label: "B" }] }],
    titleText: "Question",
    cancelLabel: "Skip",
    submitLabel: "Submit",
    submitIcon: "ph-check",
    onCancel: vi.fn(),
    onSubmit: vi.fn(),
  };
  renderQuestionUI(opts);
  const box = () => document.querySelector(".prompt-card__answer-bar .prompt-q__other-input");
  box().value = "my words";
  box().dispatchEvent(new Event("input", { bubbles: true }));
  return { opts, box };
}

function startDictation() {
  document.querySelector(".prompt-card__answer-bar .composer-mic").click();
  return voices[voices.length - 1];
}

beforeEach(() => {
  document.body.innerHTML = "";
  voices.length = 0;
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
});

describe("a live dictation across a redraw", () => {
  it("a pick during dictation waits for the words, then the rebuilt box holds them", async () => {
    const { box } = open();
    const voice = startDictation();
    expect(voice.state).toBe("recording");
    const first = box();

    document.querySelector('input[data-label="A"]').click();
    document.querySelector('input[data-label="A"]').dispatchEvent(new Event("change", { bubbles: true }));

    // Held: the box is still the same one and its voice is alive.
    expect(box()).toBe(first);
    expect(voice.destroyed).toBe(false);
    await tick();

    expect(voice.stops).toBe(1);
    expect(voice.destroyed).toBe(true);
    expect(box()).not.toBe(first);
    expect(box().value).toBe("my words spoken");
  });

  it("a voice that fails to stop still lets the card redraw and submit", async () => {
    const { opts, box } = open();
    const voice = startDictation();
    voice.stopDictation = async () => { throw new Error("sidecar gone"); };
    const first = box();

    document.querySelector('input[data-label="A"]').click();
    document.querySelector('input[data-label="A"]').dispatchEvent(new Event("change", { bubbles: true }));
    await tick();
    expect(box()).not.toBe(first);

    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await tick();
    expect(opts.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Enter during dictation sends once the transcript is in", async () => {
    const { opts, box } = open();
    startDictation();

    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(opts.onSubmit).not.toHaveBeenCalled();
    await tick();

    expect(opts.onSubmit).toHaveBeenCalledTimes(1);
    expect(opts.onSubmit.mock.calls[0][0]["Pick one?"]).toBe("my words spoken");
  });
});

describe("a box's own Ctrl+Enter", () => {
  it("waits for a running dictation before running the host's action", async () => {
    document.body.innerHTML = composerFieldHtml({ placeholder: "Type" });
    const onCtrlEnter = vi.fn();
    const row = document.querySelector(".composer-field");
    wireComposerField(row, { onSubmit: () => {}, onCtrlEnter, enterIsNewline: true });
    const voice = voices[voices.length - 1];
    const ta = row.querySelector("textarea");
    ta.value = "caption";
    row.querySelector(".composer-mic").click();
    expect(voice.state).toBe("recording");

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(onCtrlEnter).not.toHaveBeenCalled();
    await tick();

    expect(onCtrlEnter).toHaveBeenCalledTimes(1);
    expect(ta.value).toBe("caption spoken");
  });

  it("runs at once when nothing is recording", () => {
    document.body.innerHTML = composerFieldHtml({ placeholder: "Type" });
    const onCtrlEnter = vi.fn();
    const row = document.querySelector(".composer-field");
    wireComposerField(row, { onSubmit: () => {}, onCtrlEnter, enterIsNewline: true });
    row.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(onCtrlEnter).toHaveBeenCalledTimes(1);
  });
});
