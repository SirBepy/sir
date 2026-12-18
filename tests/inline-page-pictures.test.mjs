// @vitest-environment jsdom
// asserts: src/shared/preview/inline-page-pictures.ts, src/views/sessions/preview-canvas.ts, src/shared/chat/chat-preview-card.ts

// A pushed page that names a picture by file path (a chat_card page naming PNGs in a sub's worktree) is
// drawn in a frame on the daemon's staged-page URL, which cannot load a file: URL, so on the Mac the
// picture was a broken box. The panel stage and the chat card read each picture through read_image_file
// (with the chat's session id, so a mirrored chat reads its host's disk) and stage the page with data: URLs.

import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = [];
vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn(async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "render_preview_doc") return "http://127.0.0.1:27182/hooks/preview-render/abc";
    if (cmd === "read_image_file") {
      if (String(args.path).includes("missing")) throw new Error("not found");
      return { mime: "image/png", base64: "QUJD" };
    }
    return null;
  }),
}));

const { inlinePagePictures } = await import("../src/shared/preview/inline-page-pictures.ts");
const { mountPreviewStage } = await import("../src/views/sessions/preview-canvas.ts");
const { mountPreviewFrame } = await import("../src/shared/chat/chat-preview-card.ts");

const PAGE = `<h1>x</h1><img src="file:///C:/work/sub/shot.png"><img src='C:\\work\\sub\\other.jpg'>`;
const reads = () => calls.filter((c) => c.cmd === "read_image_file");
const staged = () => calls.filter((c) => c.cmd === "render_preview_doc").map((c) => c.args.html);

beforeEach(() => {
  calls.length = 0;
});

describe("inlinePagePictures", () => {
  it("swaps every file picture for a data: URL, reading each through the chat's session", async () => {
    const out = await inlinePagePictures(PAGE, "chat-1");
    expect(out).not.toContain("file:///");
    expect(out).not.toContain("C:\\work");
    expect(out.match(/data:image\/png;base64,QUJD/g)).toHaveLength(2);
    expect(reads().map((c) => c.args.path).sort()).toEqual(["C:/work/sub/shot.png", "C:\\work\\sub\\other.jpg"]);
    expect(reads().every((c) => c.args.sessionId === "chat-1")).toBe(true);
  });

  it("a page with no local picture is returned as is and reads nothing", async () => {
    const html = `<img src="data:image/png;base64,AA=="><img src="https://x.test/a.png"><p>hi</p>`;
    expect(await inlinePagePictures(html, "chat-1")).toBe(html);
    expect(reads()).toHaveLength(0);
  });

  it("a picture that cannot be read becomes the unavailable tile, not a file URL", async () => {
    const out = await inlinePagePictures(`<img src="file:///C:/work/missing.png">`, "chat-1");
    expect(out).not.toContain("file:///");
    expect(out).toContain("data:image/svg+xml,");
  });

  it("reads again on the next render, so a re-shot picture under the same name is not stale", async () => {
    await inlinePagePictures(PAGE, "chat-1");
    await inlinePagePictures(PAGE, "chat-1");
    expect(reads()).toHaveLength(4);
  });
});

describe("the frames stage the inlined page", () => {
  it("the panel stage hands render_preview_doc a page with no file URL", async () => {
    const canvas = document.createElement("div");
    const stage = mountPreviewStage(canvas, "desktop", PAGE, "chat-1");
    await stage.ready;
    expect(staged()).toHaveLength(1);
    expect(staged()[0]).toContain("data:image/png;base64,QUJD");
    expect(staged()[0]).not.toContain("file:///");
    expect(stage.iframe.getAttribute("src")).toBe("http://127.0.0.1:27182/hooks/preview-render/abc");
  });

  it("the chat card stages the same", async () => {
    const el = document.createElement("div");
    el.innerHTML = `<iframe class="pc-frame"></iframe>`;
    await mountPreviewFrame(el, { previewHtml: PAGE }, "chat-1");
    expect(staged()).toHaveLength(1);
    expect(staged()[0]).toContain("data:image/png;base64,QUJD");
    expect(staged()[0]).not.toContain("file:///");
  });
});
