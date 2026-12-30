// @vitest-environment jsdom
// asserts: src/shared/local-video.ts, src/shared/local-src-path.ts, src/shared/chat/video-player.ts, src/views/sessions/permission-modal/option-preview-videos.ts, src/shared/preview/inline-page-pictures.ts, src/shared/chat/file-refs.ts, src/shared/preview-file.ts, src/views/sessions/preview-panel-document.ts

// A local video plays in the app: a card or page that names one by file path gets the daemon's streaming
// URL (`media_url`) in place of the file: URL a sandboxed frame cannot load; a chat's file chip opens the
// in-app player; the Preview panel's file page draws a <video>. Pictures keep working beside it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = [];
let mediaImpl = async (path) => `http://127.0.0.1:27182/hooks/media/id-${path.length}`;
vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn(async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === "media_url") return mediaImpl(args.path, args, opts);
    if (cmd === "read_image_file") return { mime: "image/png", base64: "QUJD" };
    return undefined;
  }),
}));
const { remote } = vi.hoisted(() => ({ remote: { on: false } }));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => remote.on }));

const { isVideoPath, mediaUrl } = await import("../src/shared/local-video.ts");
const { fileUrlOf, localPathOfSrc } = await import("../src/shared/local-src-path.ts");
const videos = await import("../src/views/sessions/permission-modal/option-preview-videos.ts");
const images = await import("../src/views/sessions/permission-modal/option-preview-images.ts");
const { inlinePagePictures } = await import("../src/shared/preview/inline-page-pictures.ts");
const { openVideoPlayer, closeVideoPlayer } = await import("../src/shared/chat/video-player.ts");
const { openFileRef } = await import("../src/shared/chat/file-refs.ts");
const { setActiveChatIdProvider } = await import("../src/shared/chat/code-mode-bridge.ts");
const { loadFileDocument, previewFile } = await import("../src/shared/preview-file.ts");

const mediaCalls = () => calls.filter((c) => c.cmd === "media_url");
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls.length = 0;
  mediaImpl = async (path) => `http://127.0.0.1:27182/hooks/media/id-${path.length}`;
  videos.clearLocalVideoCache();
  images.clearLocalImageCache();
  remote.on = false;
  document.body.innerHTML = "";
});
afterEach(() => closeVideoPlayer());

describe("isVideoPath and the file URL round trip", () => {
  it("knows the containers a webview plays and nothing else", () => {
    for (const p of ["C:/a/demo.mp4", "/x/Demo.MOV", "a.webm", "C:\\a\\b.m4v"]) expect(isVideoPath(p)).toBe(true);
    for (const p of ["C:/a/pic.png", "a.mkv", "a.mp4.txt", "mp4"]) expect(isVideoPath(p)).toBe(false);
  });

  it("fileUrlOf and localPathOfSrc are inverses, spaces and drive letters included", () => {
    for (const p of ["C:/Users/me/a b.mp4", "/home/joe/demo clip.mp4"]) {
      expect(localPathOfSrc(fileUrlOf(p))).toBe(p);
    }
    expect(fileUrlOf("C:\\work\\a b.mp4")).toBe("file:///C:/work/a%20b.mp4");
    expect(localPathOfSrc("https://e.com/a.mp4")).toBeNull();
  });
});

describe("option preview local videos", () => {
  const frag = `<p>hi</p><video controls src="file:///C:/Users/me/a%20b.mp4"></video>`;

  it("swaps a file: video for the streaming URL after prefetch, and asks the daemon, not the disk", async () => {
    expect(videos.inlineLocalVideos(frag, "s1", "p1")).toBe(frag);
    expect(await videos.prefetchLocalVideos([frag], "s1", "p1")).toBe(true);
    expect(mediaCalls().map((c) => c.args)).toEqual([{ path: "C:/Users/me/a b.mp4", sessionId: "s1" }]);
    expect(videos.inlineLocalVideos(frag, "s1", "p1")).toContain('src="http://127.0.0.1:27182/hooks/media/id-');
    expect(videos.inlineLocalVideos(frag, "s1", "p1")).not.toContain("file:///");
    expect(calls.some((c) => c.cmd === "read_image_file")).toBe(false);
  });

  it("handles a <source> child and a plain Windows path", async () => {
    const f = `<video><source src='C:\\clips\\x.webm' type="video/webm"></video>`;
    await videos.prefetchLocalVideos([f], undefined, "p1");
    expect(mediaCalls()[0].args.path).toBe("C:\\clips\\x.webm");
    expect(videos.inlineLocalVideos(f, undefined, "p1")).toContain("http://127.0.0.1:27182/hooks/media/");
  });

  it("never asks for an http video, a non-video file or an <img>", async () => {
    const f = `<video src="https://e.com/a.mp4"></video><video src="file:///C:/x/a.txt"></video><img src="file:///C:/x/a.mp4">`;
    expect(await videos.prefetchLocalVideos([f], "s1", "p1")).toBe(false);
    expect(calls).toEqual([]);
    expect(videos.inlineLocalVideos(f, "s1", "p1")).toBe(f);
  });

  it("a refused video keeps its file URL so the player draws its own error", async () => {
    mediaImpl = async () => { throw new Error("outside every project root"); };
    expect(await videos.prefetchLocalVideos([frag], "s1", "p1")).toBe(false);
    expect(videos.inlineLocalVideos(frag, "s1", "p1")).toBe(frag);
  });

  it("asks once per prompt and forgets a dropped prompt's URLs", async () => {
    await videos.prefetchLocalVideos([frag], "s1", "p1");
    await videos.prefetchLocalVideos([frag], "s1", "p1");
    expect(mediaCalls()).toHaveLength(1);
    videos.dropPromptVideos("p1");
    expect(videos.inlineLocalVideos(frag, "s1", "p1")).toBe(frag);
  });

  it("the image path swaps videos too, and a fragment with only a video counts as local media", async () => {
    const both = `<img src="file:///C:/x/a.png"><video src="file:///C:/x/a.mp4"></video>`;
    expect(images.hasLocalMedia([frag])).toBe(true);
    expect(images.hasLocalMedia([`<p>none</p>`])).toBe(false);
    expect(await images.prefetchLocalImages([both], "s1", "p1")).toBe(true);
    const out = images.inlineLocalImages(both, "s1", "p1");
    expect(out).toContain("data:image/png;base64,QUJD");
    expect(out).toContain("http://127.0.0.1:27182/hooks/media/");
  });
});

describe("inlinePagePictures with a video", () => {
  it("a page naming only a video gets its streaming URL", async () => {
    const out = await inlinePagePictures(`<video src="file:///C:/work/demo.mp4" controls></video>`, "chat-1");
    expect(out).not.toContain("file:///");
    expect(out).toContain("http://127.0.0.1:27182/hooks/media/");
    expect(mediaCalls()[0].args.sessionId).toBe("chat-1");
  });

  it("a background caller asks in the background; a refused video is not a gap, a dropped link is", async () => {
    await inlinePagePictures(`<video src="file:///C:/work/demo.mp4"></video>`, "chat-1", { background: true });
    expect(mediaCalls()[0].opts).toEqual({ background: true });

    mediaImpl = async () => { throw new Error("refused"); };
    const kept = await inlinePagePictures(`<video src="file:///C:/work/no.mp4"></video>`, "chat-1", { background: true });
    expect(kept).toContain("file:///C:/work/no.mp4");

    const { LinkError } = await import("../src/shared/link-error.ts");
    mediaImpl = async () => { throw new LinkError("silent"); };
    await expect(inlinePagePictures(`<video src="file:///C:/work/drop.mp4"></video>`, "chat-1", { background: true })).rejects.toThrow();
  });
});

describe("the in-app player", () => {
  it("opens an overlay, sets the streaming URL on a <video controls> and closes cleanly", async () => {
    openVideoPlayer("C:/clips/demo.mp4", "chat-1");
    expect(document.querySelector(".vp-overlay")).not.toBeNull();
    expect(document.querySelector(".vp-status")?.textContent).toContain("Opening");
    await flush();
    const v = document.querySelector("video.vp-video");
    expect(v.controls).toBe(true);
    expect(v.getAttribute("src")).toMatch(/^http:\/\/127\.0\.0\.1:27182\/hooks\/media\//);
    expect(mediaCalls()[0].args).toEqual({ path: "C:/clips/demo.mp4", sessionId: "chat-1" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".vp-overlay")).toBeNull();
  });

  it("a refused video shows the daemon's reason, no <video>", async () => {
    mediaImpl = async () => { throw new Error("outside every project root"); };
    openVideoPlayer("C:/elsewhere/a.mp4", null);
    await flush();
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector(".vp-status--error")?.textContent).toContain("outside every project root");
  });

  it("an answer that lands after the player closed draws nothing", async () => {
    let release;
    mediaImpl = () => new Promise((r) => { release = r; });
    openVideoPlayer("C:/clips/demo.mp4", "chat-1");
    closeVideoPlayer();
    release("http://127.0.0.1:27182/hooks/media/late");
    await flush();
    expect(document.querySelector("video")).toBeNull();
  });

  it("a playback error swaps the element for a message", async () => {
    openVideoPlayer("C:/clips/demo.mp4", "chat-1");
    await flush();
    document.querySelector("video").dispatchEvent(new Event("error"));
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector(".vp-status--error")?.textContent).toContain("cannot be played");
  });
});

describe("a chat's file chip", () => {
  it.each([false, true])("opens a video in the player, remote=%s, with the active chat's id", async (isRemote) => {
    remote.on = isRemote;
    setActiveChatIdProvider(() => "chat-7");
    openFileRef("C:/clips/demo.mp4");
    await flush();
    expect(document.querySelector("video.vp-video")).not.toBeNull();
    expect(mediaCalls()[0].args.sessionId).toBe("chat-7");
  });

  it("a non-video path does not open the player", () => {
    openFileRef("C:/proj/a.ts");
    expect(document.querySelector(".vp-overlay")).toBeNull();
  });
});

describe("the Preview panel's file page", () => {
  it("a video file is a video page naming the file: nothing is read, the stage swaps in the URL", async () => {
    const doc = await loadFileDocument("C:/clips/demo clip.mp4", "chat-1");
    expect(doc).toEqual({ kind: "video", path: "C:/clips/demo clip.mp4" });
    expect(calls).toEqual([]);
    const r = await previewFile("C:/clips/demo clip.mp4", "chat-1");
    expect(r.kind).toBe("video");
    expect(r.html).toMatch(/<video class="pf-video" controls[^>]*src="file:\/\/\/C:\/clips\/demo%20clip\.mp4"/);
    expect(mediaCalls()).toHaveLength(0);
    const staged = await inlinePagePictures(r.html, "chat-1");
    expect(staged).toContain("http://127.0.0.1:27182/hooks/media/");
  });
});

describe("mediaUrl", () => {
  it("passes a null session when none is given and the background flag through", async () => {
    await mediaUrl("C:/a.mp4");
    await mediaUrl("C:/a.mp4", "s", { background: true });
    expect(mediaCalls().map((c) => [c.args.sessionId, c.opts])).toEqual([[null, undefined], ["s", { background: true }]]);
  });
});
