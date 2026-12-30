// Local videos in a question's or an option's `preview` HTML, and in a pushed page: a `<video src>` or
// `<source src>` naming a file on disk. A file: URL never loads in the sandboxed frame, so each one is
// asked of the daemon (`media_url`, routed like a picture's read, so the same folder limits apply on the
// phone) and swapped for the URL that streams it with range requests. Unlike a picture nothing is read
// into the page: the cache holds only the small URL.
//
// A video that cannot be opened keeps its file URL, so the player draws its own error state instead of
// the card losing the element.

import { mediaUrl, isVideoPath } from "../../../shared/local-video";
import { localPathOfSrc } from "../../../shared/local-src-path";
import { isLinkError } from "../../../shared/link-error";

const VIDEO_SRC = /(<(?:video|source)\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gi;

// Resolved URL per (prompt, session, path); null = the ask is in flight.
const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<VideoAsk>>();

function cacheKey(path: string, sessionId?: string, promptId?: string): string {
  return `${promptId ?? ""}|${sessionId ?? ""}|${path}`;
}

function localVideoPath(src: string): string | null {
  const p = localPathOfSrc(src);
  return p && isVideoPath(p) ? p : null;
}

/** Every local video `fragments` name, each once. */
export function localVideoPaths(fragments: string[]): string[] {
  const out = new Set<string>();
  for (const fragment of fragments) {
    for (const m of fragment.matchAll(VIDEO_SRC)) {
      const p = localVideoPath(m[3]!);
      if (p) out.add(p);
    }
  }
  return [...out];
}

/** Sync swap of every video whose URL has landed; the same string when there is nothing to swap. */
export function inlineLocalVideos(fragment: string, sessionId?: string, promptId?: string): string {
  return fragment.replace(VIDEO_SRC, (whole, pre: string, q: string, src: string) => {
    const p = localVideoPath(src);
    const url = p ? cache.get(cacheKey(p, sessionId, promptId)) : undefined;
    return url ? `${pre}${q}${url}${q}` : whole;
  });
}

/** Forgets every video URL a prompt asked for, and orphans its asks still in flight. */
export function dropPromptVideos(promptId: string): void {
  if (!promptId) return;
  const prefix = `${promptId}|`;
  for (const store of [cache, inflight]) {
    for (const key of [...store.keys()]) if (key.startsWith(prefix)) store.delete(key);
  }
}

export function clearLocalVideoCache(): void {
  cache.clear();
  inflight.clear();
}

/** "landed": the URL is cached. "failed": the daemon refused the file, so it keeps its file URL.
 *  "link-lost": a background ask the link dropped, which says nothing about the file. */
export type VideoAsk = "landed" | "failed" | "link-lost";

/** Asks for one video's URL, joining an ask already running for it. */
export function preloadLocalVideo(path: string, sessionId: string | undefined, promptId: string, background = false): Promise<VideoAsk> {
  const key = cacheKey(path, sessionId, promptId);
  if (cache.get(key)) return Promise.resolve("landed");
  const running = inflight.get(key);
  if (running) return running;
  cache.set(key, null);
  const ask: Promise<VideoAsk> = mediaUrl(path, sessionId, { background })
    .then((url): VideoAsk => {
      // The prompt died (or the cache was cleared) while this ran: nothing is kept for it.
      if (inflight.get(key) !== ask) return "failed";
      cache.set(key, url);
      return "landed";
    })
    .catch((e: unknown): VideoAsk => {
      if (inflight.get(key) === ask) cache.delete(key);
      return background && isLinkError(e) ? "link-lost" : "failed";
    })
    .finally(() => {
      if (inflight.get(key) === ask) inflight.delete(key);
    });
  inflight.set(key, ask);
  return ask;
}

/** Asks for every video in `fragments` not asked for yet. Resolves true when any URL landed, so the
 *  caller re-points its frames. */
export async function prefetchLocalVideos(fragments: string[], sessionId?: string, promptId?: string): Promise<boolean> {
  const pending = localVideoPaths(fragments)
    .filter((p) => !cache.get(cacheKey(p, sessionId, promptId)))
    .map((p) => preloadLocalVideo(p, sessionId, promptId ?? ""));
  if (!pending.length) return false;
  return (await Promise.all(pending)).some((r) => r === "landed");
}
