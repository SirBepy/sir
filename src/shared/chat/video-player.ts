// The in-app player for a local video a chat mentions (a file chip, the Links and files card when the
// preview cannot be pushed): a full-window overlay with the platform's own <video controls>, so sound,
// seeking, fullscreen and the phone's native controls all come for free. The bytes stream from the
// daemon (`mediaUrl`), never through the page.

import { basename } from "../path-utils";
import { registerOverlayBack } from "../back-button";
import { mediaUrl } from "../local-video";
import { LIGHTBOX_OVERLAY_CLASS } from "./lightbox";
import "./video-player.css";

let overlay: HTMLDivElement | null = null;
let backDisposer: (() => void) | null = null;

/** Opens `path` in the player. `sessionId` is the chat that mentioned it, so a phone is served a video
 *  that sits outside the project folders only when that chat's own card or page shows it. */
export function openVideoPlayer(path: string, sessionId?: string | null): void {
  closeVideoPlayer();
  const box = document.createElement("div");
  box.className = `${LIGHTBOX_OVERLAY_CLASS} vp-overlay`;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", basename(path));
  box.addEventListener("click", (e) => { if (e.target === box) closeVideoPlayer(); });

  const close = document.createElement("button");
  close.type = "button";
  close.className = "lightbox-close";
  close.setAttribute("aria-label", "Close video");
  close.innerHTML = '<i class="ph ph-x"></i>';
  close.addEventListener("click", closeVideoPlayer);

  const stage = document.createElement("div");
  stage.className = "vp-stage";
  const title = document.createElement("div");
  title.className = "vp-title";
  title.textContent = basename(path);
  const status = document.createElement("div");
  status.className = "vp-status";
  status.textContent = "Opening video...";
  status.setAttribute("role", "status");
  stage.append(title, status);

  box.append(close, stage);
  document.body.appendChild(box);
  document.addEventListener("keydown", onKey);
  backDisposer = registerOverlayBack(() => {
    closeVideoPlayer();
    return true;
  });
  overlay = box;

  const fail = (why: string): void => {
    if (overlay !== box) return;
    status.textContent = why;
    status.classList.add("vp-status--error");
  };
  void mediaUrl(path, sessionId).then(
    (url) => {
      // Closed (or replaced by another video) while the daemon was answering.
      if (overlay !== box) return;
      const video = document.createElement("video");
      video.className = "vp-video";
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.addEventListener("error", () => { video.remove(); fail("This video cannot be played here."); });
      video.addEventListener("loadedmetadata", () => status.remove());
      video.src = url;
      stage.appendChild(video);
    },
    (err: unknown) => fail(String(err instanceof Error ? err.message : err)),
  );
}

export function closeVideoPlayer(): void {
  if (!overlay) return;
  // Releases the stream: removing the element alone can leave the daemon sending until the socket idles.
  const video = overlay.querySelector("video");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  backDisposer?.();
  backDisposer = null;
  overlay.remove();
  overlay = null;
  document.removeEventListener("keydown", onKey);
}

function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape") closeVideoPlayer();
}
