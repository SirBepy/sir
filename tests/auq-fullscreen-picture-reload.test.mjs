// @vitest-environment jsdom
//
// The fullscreen preview re-reads the pictures its question names (Joe, 2026-12-17: on the Mac the
// view stayed white because it painted once from the cache and never asked again). It reads on open
// and on exit, retries a failed read about 3 s later (twice at most), and has a Reload button.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};

const { createPreviewFullscreen } = await import("../src/views/sessions/permission-modal/preview-fullscreen.ts");
const { prefetchLocalImages, preloadLocalImage, clearLocalImageCache } = await import("../src/views/sessions/permission-modal/option-preview-images.ts");

const PNG = { mime: "image/png", base64: "QUJD" };
const img = (name) => `<img src="file:///C:/shots/${name}.png">`;
const question = {
  question: "Look?", header: "Look", domain: "ux",
  options: [
    { label: "A", preview: img("a") },
    { label: "B", preview: img("b") },
  ],
};

let reads;
let mode;
let gate;
let promptNo = 0;

function setup(extra = {}) {
  const promptId = `p${++promptNo}`;
  const onPicturesLanded = vi.fn();
  const fs = createPreviewFullscreen({
    questions: [question], selections: new Map(), hasSummary: false, sessionId: "s1", promptId,
    answeredAt: () => false, pick: vi.fn(), toggle: vi.fn(), goToTab: vi.fn(), activeTab: () => 0,
    onAnswerSlot: vi.fn(), answerBox: false, onPicturesLanded, ...extra,
  });
  return { fs, promptId, onPicturesLanded };
}

const frameDoc = () => document.querySelector(".auq-fs__frame").srcdoc;
const thumbDocs = () => [...document.querySelectorAll(".auq-fs__thumb-frame")].map((f) => f.srcdoc);
const reloadBtn = () => document.querySelector('.auq-fs [data-fs="reload"]');
const unavailable = (doc) => doc.includes("Picture%20unavailable");

beforeEach(() => {
  vi.useFakeTimers();
  clearLocalImageCache();
  document.body.innerHTML = "";
  reads = [];
  mode = "ok";
  gate = null;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd, args) => {
    reads.push(args.path);
    if (gate) await gate;
    if (mode === "fail") throw new Error("outside every project root");
    return PNG;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fullscreen preview pictures", () => {
  it("opened before the card's read settles, a refused read ends as the tile in the frame and the strip", async () => {
    const { fs, promptId } = setup();
    let release;
    gate = new Promise((r) => { release = r; });
    mode = "fail";
    // The card's own prefetch is still in flight when the overlay opens.
    void prefetchLocalImages([img("a"), img("b")], "s1", promptId);
    fs.open(0);
    expect(frameDoc()).toContain("file:///C:/shots/a.png");
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(unavailable(frameDoc())).toBe(true);
    expect(thumbDocs().every(unavailable)).toBe(true);
    expect(frameDoc()).not.toContain("file:///");
  });

  it("a failed read is retried about 3 s later and the picture replaces the tile", async () => {
    const { fs } = setup();
    mode = "fail";
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(unavailable(frameDoc())).toBe(true);
    const before = reads.length;

    mode = "ok";
    await vi.advanceTimersByTimeAsync(2900);
    expect(reads.length).toBe(before);
    await vi.advanceTimersByTimeAsync(200);
    expect(reads.length).toBeGreaterThan(before);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
    expect(unavailable(frameDoc())).toBe(false);
    expect(thumbDocs().every((d) => d.includes("data:image/png;base64,QUJD"))).toBe(true);
  });

  it("retries at most twice, then stops", async () => {
    const { fs } = setup();
    mode = "fail";
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    const afterOpen = reads.length;
    expect(afterOpen).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    // Two pictures per pass: the open and each of the two retries.
    expect(reads.length).toBe(afterOpen * 3);
    expect(unavailable(frameDoc())).toBe(true);
  });

  it("closing clears a pending retry", async () => {
    const { fs } = setup();
    mode = "fail";
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    fs.close();
    await vi.advanceTimersByTimeAsync(0);
    const afterClose = reads.length;
    mode = "ok";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads.length).toBe(afterClose);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("opening reads a picture an earlier failed read left behind", async () => {
    const { fs, promptId } = setup();
    mode = "fail";
    await prefetchLocalImages([img("a"), img("b")], "s1", promptId);
    const before = reads.length;
    mode = "ok";
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.length).toBeGreaterThan(before);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
  });

  it("exiting reads again and tells the card to repaint when a picture landed", async () => {
    const { fs, promptId, onPicturesLanded } = setup();
    mode = "fail";
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(onPicturesLanded).not.toHaveBeenCalled();
    const before = reads.length;
    mode = "ok";
    fs.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.length).toBeGreaterThan(before);
    expect(onPicturesLanded).toHaveBeenCalledTimes(1);
    expect(promptId).toBeTruthy();
  });

  it("the Reload button reads every picture again, even after the retries ran out", async () => {
    const { fs } = setup();
    mode = "fail";
    fs.open(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(unavailable(frameDoc())).toBe(true);
    const btn = reloadBtn();
    expect(btn).not.toBeNull();
    expect(btn.title).toBe("Reload pictures");
    expect(btn.disabled).toBe(false);

    mode = "ok";
    const before = reads.length;
    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.length).toBe(before + 2);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
  });

  it("Reload re-reads a picture that already loaded, and keeps showing it meanwhile", async () => {
    const { fs } = setup();
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
    let release;
    gate = new Promise((r) => { release = r; });
    const before = reads.length;
    reloadBtn().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.length).toBe(before + 2);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
  });

  it("Reload that joins a background read the link dropped asks again instead of leaving the file URL", async () => {
    // One picture only: a second one's slow read would hold Reload's repaint back and hide the bug.
    const { fs, promptId } = setup({
      questions: [{ question: "Look?", header: "Look", domain: "ux", options: [{ label: "A", preview: img("a") }] }],
    });
    const { LinkError } = await import("../src/shared/link-error.ts");
    let drop;
    let serve;
    const dropped = new Promise((r) => { drop = r; });
    const served = new Promise((r) => { serve = r; });
    invokeMock.mockImplementation(async (cmd, args, opts) => {
      reads.push(args.path);
      if (opts?.background) { await dropped; throw new LinkError("link down"); }
      // The card's own re-ask is slow, so Reload's repaint after the dropped read comes first.
      await served;
      return PNG;
    });
    // The card's background preload of picture A is in flight when the overlay opens.
    void preloadLocalImage("C:/shots/a.png", "s1", promptId);
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    reloadBtn().click();
    drop();
    await vi.advanceTimersByTimeAsync(0);
    serve();
    await vi.advanceTimersByTimeAsync(0);
    expect(frameDoc()).toContain("data:image/png;base64,QUJD");
    expect(frameDoc()).not.toContain("file:///");
  });

  it("Reload is dimmed when the shown question names no local picture", async () => {
    const { fs } = setup({
      questions: [{ question: "Plain?", header: "Plain", options: [{ label: "A", preview: "<div>A</div>" }] }],
    });
    fs.open(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(reloadBtn().disabled).toBe(true);
    expect(reads).toEqual([]);
  });
});
