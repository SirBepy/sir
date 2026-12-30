// A local video file, played in the app on the desktop and the phone. The file is never read into
// the page: `media_url` has the daemon check the path once and returns a URL that streams it with
// range requests (daemon/media_serve.rs), so a 35 MB demo starts at once and seeks. On the phone the
// daemon confines the path like a picture's (a project folder, or the file the chat's own card or
// page shows).

import { invoke } from "./ipc";
import { basename } from "./path-utils";

/** The containers a webview plays natively; keep in step with `video_mime` in media_serve.rs. */
const VIDEO_EXT = new Set(["mp4", "m4v", "webm", "mov"]);

export function isVideoPath(path: string): boolean {
  const name = basename(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot >= 0 && VIDEO_EXT.has(name.slice(dot + 1));
}

/** The URL the video at `path` streams from. `sessionId` names the chat whose card or page shows it. */
export function mediaUrl(path: string, sessionId?: string | null, opts?: { background?: boolean }): Promise<string> {
  const args = { path, sessionId: sessionId ?? null };
  return opts?.background ? invoke<string>("media_url", args, { background: true }) : invoke<string>("media_url", args);
}
