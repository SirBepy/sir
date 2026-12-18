//! Keeps every window's top-level page on the app's own entry pages.
//!
//! The app's origin serves the SPA shell (or whatever file it has) for any path, so
//! a navigation to `<origin>/notes.md`, or to a file dropped on the window, replaced
//! the whole app with a page that has no way back but quitting (pc-1746). The click
//! guard in `src/shared/external-links.ts` stops a link; this stops everything else
//! (a script's `location`, a form, a drop). It is one plugin hook, so every window,
//! however it is built, is covered.
//!
//! Allowed: `about:blank` (the load-failure panel parks the window there before it
//! writes its own page) and the entry pages `index.html` and `overlay.html` on the
//! app's origin, with any query or fragment (every `WebviewUrl::App` window and
//! every reload in `ipc::ready` and `bootstrap::watchdogs` lands on one of those).
//!
//! The hook is not top-level only everywhere. WebView2 (Windows) raises
//! `NavigationStarting` for the window alone, but wry's WKWebView handler (macOS)
//! runs for every `decidePolicyForNavigationAction`, iframes included, and passes
//! no frame info (wry 0.55.1 `wkwebview/navigation.rs` `navigation_policy`). So the
//! guard also lets through what the app's own frames load, or every preview was a
//! white box on the Mac:
//! - the daemon's staged page, `http://127.0.0.1:<hook port>/hooks/preview-render/<id>`
//!   (`ipc::preview::render_preview_doc`; the panel, chat cards, linked pages, tiles
//!   and the html file surface all point a frame at it);
//! - `about:srcdoc`, the URL WebKit gives a `srcdoc` frame (option and Feed pictures,
//!   the fullscreen view). It names no content and no way off the app: a top-level
//!   navigation to it (only a script in the app's own origin could trigger one) would
//!   leave an empty document, never external content.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Runtime, Url};

/// Paths of the pages the windows are built with (`/` is the origin's index).
const ENTRY_PATHS: [&str; 3] = ["/", "/index.html", "/overlay.html"];

/// Where the daemon serves a staged preview document, one path segment (the id) after it.
const RENDER_PREFIX: &str = "/hooks/preview-render/";

/// Whether a navigation to `url` may proceed, given the app's `origin` and the
/// daemon's `hook_port` (it moves with `CC_DAEMON_INSTANCE`, so it is read per call).
pub(crate) fn allows(url: &Url, origin: &Url, hook_port: u16) -> bool {
    if matches!(url.as_str(), "about:blank" | "about:srcdoc") {
        return true;
    }
    if is_preview_render(url, hook_port) {
        return true;
    }
    url.scheme() == origin.scheme()
        && url.host_str() == origin.host_str()
        && url.port() == origin.port()
        && ENTRY_PATHS.contains(&url.path())
}

/// Exactly `http://127.0.0.1:<hook_port>/hooks/preview-render/<id>`: no other host,
/// port, scheme, credentials, or a path that goes deeper than the one id segment. The id
/// uses the charset the daemon's own ids have (`preview_render::render_reference`), so an
/// encoded `%2F` or `%2e%2e` never rides in it.
fn is_preview_render(url: &Url, hook_port: u16) -> bool {
    let Some(id) = url.path().strip_prefix(RENDER_PREFIX) else { return false };
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(hook_port)
        && url.username().is_empty()
        && url.password().is_none()
        && !id.is_empty()
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            let Ok(origin) = crate::ipc::ready::app_url("").parse::<Url>() else { return true };
            let ok = allows(url, &origin, crate::daemon::claude_config::daemon_hook_port());
            if !ok {
                log::warn!("navigation-guard: {} refused a navigation to {url}", webview.label());
            }
            ok
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        s.parse().unwrap()
    }

    const PORT: u16 = 27182;

    fn check(origin: &str, target: &str) -> bool {
        allows(&url(target), &url(origin), PORT)
    }

    #[test]
    fn the_entry_pages_load_with_any_query_or_fragment() {
        for origin in ["http://tauri.localhost/", "tauri://localhost/", "http://localhost:1420/"] {
            for page in ["", "index.html", "index.html?chatswindow=1#sessions", "overlay.html", "index.html#detached-x"] {
                let target = format!("{origin}{page}");
                assert!(check(origin, &target), "{target}");
            }
        }
    }

    #[test]
    fn another_path_on_the_app_origin_is_refused() {
        for target in [
            "http://tauri.localhost/feedback_x.md",
            "http://tauri.localhost/old-dashboard.html",
            "http://tauri.localhost/assets/main.js",
            "http://tauri.localhost/index.html/../notes.md",
            "http://tauri.localhost//evil",
        ] {
            assert!(!check("http://tauri.localhost/", target), "{target}");
        }
    }

    #[test]
    fn another_origin_or_scheme_is_refused() {
        let origin = "http://tauri.localhost/";
        for target in [
            "https://example.com/",
            "http://tauri.localhost.evil.com/index.html",
            "http://localhost:1420/index.html",
            "file:///C:/Users/x/a.md",
            "https://tauri.localhost/index.html",
            "data:text/html,<p>x</p>",
        ] {
            assert!(!check(origin, target), "{target}");
        }
    }

    #[test]
    fn the_load_failure_panel_may_park_the_window_on_about_blank() {
        assert!(check("http://tauri.localhost/", "about:blank"));
    }

    // WKWebView asks about every frame load, and a srcdoc frame's URL is about:srcdoc.
    #[test]
    fn a_srcdoc_frame_is_allowed_but_no_other_about_page() {
        assert!(check("http://tauri.localhost/", "about:srcdoc"));
        for target in ["about:config", "about:srcdoc#x", "about:blank?x"] {
            assert!(!check("http://tauri.localhost/", target), "{target}");
        }
    }

    #[test]
    fn a_preview_render_frame_on_the_hook_port_is_allowed() {
        let origin = "http://tauri.localhost/";
        for target in [
            "http://127.0.0.1:27182/hooks/preview-render/3f2a9c1e-7b4d-4a55-9d0e-123456789abc",
            "http://127.0.0.1:27182/hooks/preview-render/abc?x=1#frag",
        ] {
            assert!(check(origin, target), "{target}");
        }
        // A dev daemon (CC_DAEMON_INSTANCE) listens elsewhere: the port is the daemon's own.
        assert!(allows(&url("http://127.0.0.1:27999/hooks/preview-render/abc"), &url(origin), 27999));
        assert!(!allows(&url("http://127.0.0.1:27182/hooks/preview-render/abc"), &url(origin), 27999));
    }

    #[test]
    fn a_render_url_on_another_host_port_or_path_is_refused() {
        let origin = "http://tauri.localhost/";
        for target in [
            "http://127.0.0.1:27183/hooks/preview-render/abc",
            "http://127.0.0.1/hooks/preview-render/abc",
            "http://localhost:27182/hooks/preview-render/abc",
            "http://127.0.0.2:27182/hooks/preview-render/abc",
            "http://127.0.0.1.evil.com:27182/hooks/preview-render/abc",
            "https://127.0.0.1:27182/hooks/preview-render/abc",
            "http://user@127.0.0.1:27182/hooks/preview-render/abc",
            "http://127.0.0.1:27182/hooks/preview-render/",
            "http://127.0.0.1:27182/hooks/preview-render",
            "http://127.0.0.1:27182/hooks/preview-render/a/b",
            "http://127.0.0.1:27182/hooks/preview-render/../preview",
            "http://127.0.0.1:27182/hooks/preview-render/%2e%2e/preview",
            "http://127.0.0.1:27182/hooks/preview-render/a/%2e%2e/%2e%2e/permission",
            "http://127.0.0.1:27182/hooks/preview-render/a%2Fb",
            "http://127.0.0.1:27182\\hooks\\permission",
            "http://127.0.0.1:27182/hooks/preview-renderx/abc",
            "http://127.0.0.1:27182/hooks/preview",
            "http://127.0.0.1:27182/hooks/permission",
            "http://127.0.0.1:27182/",
        ] {
            assert!(!check(origin, target), "{target}");
        }
    }
}
