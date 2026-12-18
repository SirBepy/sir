// A pushed page that names a picture by file path (a chat_card page whose <img> is a PNG in a sub's
// worktree) is drawn in an iframe on the daemon's staged-page URL (`render_preview_doc`), whose
// opaque origin and CSP never load a file: URL. On the PC that happened to look fine only where the
// webview let file URLs through; on the Mac the picture is a broken box. Each such picture is read
// through `read_image_file` (routed to the chat's host machine for a mirrored chat, which serves only
// what that chat's own card names, see registry/image_read.rs) and swapped for a data: URL BEFORE
// the page is staged, the same inlining the srcdoc previews already do.
//
// A picture that cannot be read becomes the "Picture unavailable" tile, never a broken-image icon.
// Nothing is kept: each call reads under its own key and drops it, so a picture Claude re-shot under
// the same name is read again by the next render and no data: URL outlives the page it was made for.

import { dropPromptImages, inlineLocalImages, localImagePaths, prefetchLocalImages } from "../../views/sessions/permission-modal/option-preview-images";

let seq = 0;

/** `html` with every local raster picture it names replaced by a data: URL. Returned untouched (the
 *  same string, no read) when the page names none, and never throws: a read that fails paints the
 *  unavailable tile. `sessionId` is the chat whose machine owns the files. */
export async function inlinePagePictures(html: string, sessionId: string | null | undefined): Promise<string> {
  if (!localImagePaths([html]).length) return html;
  const key = `page-pictures:${++seq}`;
  try {
    await prefetchLocalImages([html], sessionId ?? undefined, key);
    return inlineLocalImages(html, sessionId ?? undefined, key);
  } catch {
    return html;
  } finally {
    dropPromptImages(key);
  }
}
