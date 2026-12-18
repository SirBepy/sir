// The preview panel's File actions (Open in editor, Show in folder, Copy path,
// Copy file) and "Open in browser". All five act on the one real file the app
// writes for the shown page (`write_preview_file`: a fixed name per slug and
// version), so a second click reuses the same path. The write happens in THIS
// app, so on a Mac that mirrors the PC's chat the local copy is what is opened.

import { invoke } from "../../shared/ipc";
import { isRemote } from "../../shared/transport";
import { showToast } from "../../shared/toast";
import { applyPreviewTemplate } from "./preview-panel-document";

/** What the File group needs from the shown page. `version` is the archived
 *  version in view, else the latest. */
export interface PreviewFileSource {
  slug: string;
  version: number;
  html: string;
}

export interface PvFileActions {
  onEditor: () => void;
  onFolder: () => void;
  onCopyPath: () => void;
  onCopyFile: () => void;
}

// Matches NO_EDITOR in src-tauri/src/ipc/files/preview_file.rs.
const NO_EDITOR = "NO_EDITOR";

/** Writes (or rewrites) the page's file and returns its path. */
export function writePreviewFile(src: PreviewFileSource): Promise<string> {
  return invoke<string>("write_preview_file", { slug: src.slug, version: src.version, html: applyPreviewTemplate(src.html) });
}

async function withFile(src: PreviewFileSource, what: string, run: (path: string) => Promise<string | void>): Promise<void> {
  try {
    const done = await run(await writePreviewFile(src));
    if (done) showToast(done);
  } catch (err) {
    const text = String(err instanceof Error ? err.message : err);
    console.error(`[preview-panel] ${what} failed`, err);
    showToast(text.includes(NO_EDITOR) ? "VS Code was not found on this computer" : `Could not ${what}`);
  }
}

export async function openPreviewInBrowser(src: PreviewFileSource): Promise<void> {
  // Windows' ShellExecuteW has no protocol handler for data: URLs, so the page is opened as a real file.
  await withFile(src, "open the page in the browser", (path) => invoke("open_external", { url: path }).then(() => undefined));
}

/** The File group's actions for the shown page, or undefined where no file can
 *  be acted on: the phone page runs in a browser, with no editor, folder or
 *  clipboard file on its side. */
export function previewFileActions(src: PreviewFileSource | null): PvFileActions | undefined {
  if (!src || isRemote()) return undefined;
  return {
    onEditor: () => void withFile(src, "open the page in the editor", (path) => invoke("preview_file_open_in_editor", { path }).then(() => undefined)),
    onFolder: () => void withFile(src, "show the page in its folder", (path) => invoke("preview_file_reveal", { path }).then(() => undefined)),
    onCopyPath: () => void withFile(src, "copy the path", async (path) => {
      await navigator.clipboard.writeText(path);
      return "Path copied";
    }),
    onCopyFile: () => void withFile(src, "copy the file", async (path) => {
      await invoke("preview_file_copy", { path });
      return "File copied";
    }),
  };
}
