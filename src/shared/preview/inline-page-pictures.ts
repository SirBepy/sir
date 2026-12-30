// A pushed page that names a picture by file path (a chat_card page whose <img> is a PNG in a sub's
// worktree) is drawn in an iframe on the daemon's staged-page URL (`render_preview_doc`), whose
// opaque origin and CSP never load a file: URL. On the PC that happened to look fine only where the
// webview let file URLs through; on the Mac the picture is a broken box. Each such picture is read
// through `read_image_file` (routed to the chat's host machine for a mirrored chat, which serves only
// what that chat's own card names, see registry/image_read.rs) and swapped for a data: URL BEFORE
// the page is staged, the same inlining the srcdoc previews already do.
//
// A picture that cannot be read becomes the "Picture unavailable" tile, never a broken-image icon.
// Nothing is kept: each call reads under its own key and drops it, so no data: URL outlives the page
// it was made for, and a page staged again is read again.
//
// The page never waits forever on a picture: after READ_BUDGET_MS the pictures that landed are
// inlined and the rest keep their file URLs, so a hung read on a slow link shows a page, not a blank.
// A background caller (one that keeps the staged page) throws instead, so it never caches a page with a gap.

import { dropPromptImages, inlineLocalImages, localImagePaths, preloadLocalImage, prefetchLocalImages } from "../../views/sessions/permission-modal/option-preview-images";
import { localVideoPaths, preloadLocalVideo } from "../../views/sessions/permission-modal/option-preview-videos";

const READ_BUDGET_MS = 10_000;

let seq = 0;

export interface InlineOptions {
  /** The caller's own reads are background reads (no "Waiting for your PC" strip). A read the link drops
   *  then throws instead of baking the "Picture unavailable" tile into a page the caller keeps. */
  background?: boolean;
}

/** `html` with every local raster picture it names replaced by a data: URL. Returned untouched (the
 *  same string, no read) when the page names none. Never throws, except for a `background` read the
 *  link dropped or ran past the budget: a failed read paints the unavailable tile. `sessionId` is the chat whose machine owns
 *  the files. */
export async function inlinePagePictures(html: string, sessionId: string | null | undefined, opts: InlineOptions = {}): Promise<string> {
  const paths = localImagePaths([html]);
  // A local video is swapped for its streaming URL by the same pass (option-preview-videos.ts).
  const videos = localVideoPaths([html]);
  if (!paths.length && !videos.length) return html;
  const sid = sessionId ?? undefined;
  const key = `page-pictures:${++seq}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A background read resolves false the moment one picture's read fails (the link dropped), without
    // waiting for a sibling read that hangs.
    const reads: Promise<boolean> = opts.background
      ? new Promise<boolean>((resolve) => {
          let left = paths.length + videos.length;
          const one = (ok: boolean): void => {
            if (!ok) resolve(false);
            else if (--left === 0) resolve(true);
          };
          for (const p of paths) void preloadLocalImage(p, sid, key).then(one);
          // A refused video keeps its file URL; only a dropped link is a gap worth waiting out.
          for (const v of videos) void preloadLocalVideo(v, sid, key, true).then((r) => one(r !== "link-lost"));
        })
      : prefetchLocalImages([html], sid, key).then(() => true);
    const budget = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), READ_BUDGET_MS); });
    const settled = await Promise.race([reads, budget]);
    // A caller that keeps the staged page for good must not keep one with a picture missing: a dropped
    // link or a read past the budget throws, so its cache entry is cleared and the next mount reads again.
    if (opts.background && settled !== true) throw new PicturesNotReadyError(settled === false ? "the link dropped" : "a read ran past the budget");
    return inlineLocalImages(html, sid, key);
  } catch (err) {
    if (err instanceof PicturesNotReadyError) throw err;
    return html;
  } finally {
    clearTimeout(timer);
    dropPromptImages(key);
  }
}

class PicturesNotReadyError extends Error {
  constructor(why: string) {
    super(`the page's pictures were not all read: ${why}`);
    this.name = "PicturesNotReadyError";
  }
}
