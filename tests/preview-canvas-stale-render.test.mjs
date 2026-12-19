// @vitest-environment jsdom
//
// Two quick renders into one canvas: the first render's late failure must not
// overwrite the second preview with its failure card.

import { describe, it, expect, vi } from "vitest";

const pending = [];
vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn(() => new Promise((resolve, reject) => pending.push({ resolve, reject }))),
}));

const { mountPreviewStage } = await import("../src/views/sessions/preview-canvas.ts");

// The pictures are read before a render is staged, so its staging call starts a few ticks after the mount.
const stagedCount = (n) => vi.waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(n));

describe("mountPreviewStage", () => {
  it("a stale render that fails late leaves the newer preview on screen", async () => {
    const canvas = document.createElement("div");
    document.body.appendChild(canvas);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = pending.length;

    const first = mountPreviewStage(canvas, "desktop", "<p>one</p>");
    await stagedCount(base + 1);
    const second = mountPreviewStage(canvas, "desktop", "<p>two</p>");
    await stagedCount(base + 2);

    pending[base + 1].resolve("http://127.0.0.1/doc/2");
    await second.ready;
    pending[base].reject(new Error("boom"));
    await first.ready;

    expect(canvas.querySelector(".pv-empty")).toBeNull();
    expect(canvas.querySelector(".pv-iframe")?.getAttribute("src")).toBe("http://127.0.0.1/doc/2");
    canvas.remove();
  });

  it("a render replaced before it is staged never stages", async () => {
    const canvas = document.createElement("div");
    document.body.appendChild(canvas);
    const base = pending.length;

    const first = mountPreviewStage(canvas, "desktop", "<p>one</p>");
    const second = mountPreviewStage(canvas, "desktop", "<p>two</p>");
    await stagedCount(base + 1);
    await first.ready;

    expect(pending.length).toBe(base + 1);
    pending[base].resolve("http://127.0.0.1/doc/2");
    await second.ready;
    expect(canvas.querySelector(".pv-iframe")?.getAttribute("src")).toBe("http://127.0.0.1/doc/2");
    canvas.remove();
  });

  it("a current render that fails shows the failure card", async () => {
    const canvas = document.createElement("div");
    document.body.appendChild(canvas);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = pending.length;

    const only = mountPreviewStage(canvas, "desktop", "<p>x</p>");
    await stagedCount(base + 1);
    pending[base].reject(new Error("boom"));
    await only.ready;

    expect(canvas.querySelector(".pv-empty")).not.toBeNull();
    canvas.remove();
  });
});
