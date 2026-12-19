# Navigation guard

Read before editing `src-tauri/src/ipc/navigation_guard.rs`, or when a preview frame, card picture or linked page is blank on the Mac.

`src-tauri/src/ipc/navigation_guard.rs` is one plugin hook (`on_navigation`) on every window. It refuses a navigation to anything but the app's own entry pages, so a script's `location`, a form or a dropped file cannot replace the whole app with a page that has no way back (pc-1746).

## It is not top-level only on every OS

| OS | Webview | What the hook sees |
| --- | --- | --- |
| Windows | WebView2 | `NavigationStarting`, which fires for the top-level window only. A frame never reaches the guard. |
| macOS | WKWebView | wry's `navigation_policy` (wry 0.55.1 `wkwebview/navigation.rs`) runs for every `decidePolicyForNavigationAction`, iframes included, and passes no frame info. |

So a frame the app itself builds must be allowed by URL, or on the Mac it is cancelled and draws white. On 2026-12-18 every Mac preview was blank for this reason: the Mac log carried 27 lines `navigation-guard: ... refused a navigation to http://127.0.0.1:27182/hooks/preview-render/<id>` while the PC, which never runs the guard for frames, showed the same pages. A Windows loopback pair cannot reproduce it, which is why the earlier Mac preview fixes passed there.

## What it allows

- `about:blank` (the load-failure panel parks a window there).
- The entry pages `/`, `/index.html`, `/overlay.html` on the app origin, with any query or fragment.
- `http://127.0.0.1:<daemon_hook_port()>/hooks/preview-render/<id>`: exact scheme, host, port (it moves with `CC_DAEMON_INSTANCE`, so it is read per navigation) and one path segment after the prefix made of letters, digits and `-` only (so no `%2F` or `%2e%2e`), no credentials. The daemon serves that page with a `sandbox allow-scripts` CSP of its own (`RENDER_DOC_CSP`), so it stays opaque-origin even if a window is ever navigated straight to it. This is what `render_preview_doc` (`ipc/preview.rs`) returns and what the panel, chat cards, linked pages, dashboard tiles and the html file surface point a frame at. Nothing else on that host or port (`/hooks/preview`, `/hooks/permission`, ...) is allowed.
- `about:srcdoc`, the URL WebKit gives a `srcdoc` frame (option and Feed pictures, the fullscreen view). It names no content, so allowing it cannot take a window anywhere.

Everything else stays refused: external URLs, `file:`, `data:`, other loopback paths, other entry-like paths on the app origin.

## Pictures a staged page names by file path

The staged frame has an opaque origin and cannot load a `file:` URL. `src/shared/preview/inline-page-pictures.ts` reads each local raster picture a page names through `read_image_file` (session id attached, so a mirrored chat reads its host's disk through the peer read and the host serves only what its own card names, `registry/image_read.rs`) and swaps it for a `data:` URL before `render_preview_doc`. Reads are bounded (10 s, then the pictures that landed are inlined and the rest keep their path), and the callers that read in the background (linked pages, dashboard tiles, which keep the staged page for the card's life) get a thrown error instead of a baked "Picture unavailable" tile when the phone link drops, and the same throw when a read runs past the budget (they cache the staged page, so a page with a gap would stay broken; the throw clears their cache entry and the next mount reads again). The panel stage (`views/sessions/preview-canvas.ts`), chat preview cards (`shared/chat/chat-preview-card.ts`), linked pages (`permission-modal/linked-page.ts`) and dashboard tiles (`chat-dashboard/preview-tiles.ts`) call it. The html file surface (`shared/chat/file-surface.ts`) does not: a file opened from disk has no chat session to route a read through.

## What is not proven

Neither the guard allowance nor the inlining has run on a real Mac: tauri-driver does not support macOS, and WebView2 never runs the guard for frames. The cargo unit tests pin the URL decision, not WKWebView's behaviour. The pass check on a Mac build is zero `navigation-guard` lines in the app log while a preview from a PC chat, a Mac chat, a card and a linked-page card all paint.
