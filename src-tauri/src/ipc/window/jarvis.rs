//! Jarvis on desktop: the page's `ensure_jarvis_session` command and the tray's
//! "Jarvis" item. Jarvis has no window of its own: it is the home inside the
//! Chats window (`session-chats`), selected there like any other chat.

use tauri::{AppHandle, Manager};

/// What `ensure_jarvis_session` answers. The same shape the phone's HTTP route
/// returns (the daemon's own reply), so `src/views/sessions/open-jarvis.ts`
/// reads `session_id` on either transport.
#[derive(Debug, serde::Serialize)]
pub struct JarvisSession {
    pub session_id: String,
}

/// Get-or-spawn the singleton Jarvis session through the daemon
/// (`daemon/methods/jarvis.rs`). Most failures are `NoDefault`: no default
/// account while 2+ accounts are registered.
async fn jarvis_session_id(app: &AppHandle) -> Result<String, String> {
    let state = app.state::<crate::state::AppState>();
    match state.client().await {
        None => Err("daemon client not connected".to_string()),
        Some(client) => client.ensure_jarvis_session().await.map_err(|e| e.to_string()),
    }
}

/// The page's way to Jarvis on desktop (the menu item, the rail icon, boot).
/// The phone reaches the daemon method of the same name over HTTP instead.
/// Builds no window, so it needs no `(async)` rule; a true `async fn` because
/// it awaits the daemon.
#[tauri::command]
pub async fn ensure_jarvis_session(app: AppHandle) -> Result<JarvisSession, String> {
    jarvis_session_id(&app).await.map(|session_id| JarvisSession { session_id })
}

/// The tray's "Jarvis" item: select Jarvis in the Chats window, building that
/// window when it is gone. A `session-jarvis` window left by an older build is
/// never looked at, so this works whether or not one is open.
///
/// A failed spawn shows a native dialog: the tray has no webview to toast in,
/// and a silent failure would look like a dead click. Called from the tray's
/// async task, off the event loop, so `open_chats_for_session` may build the
/// window (see the module doc's deadlock rule).
pub async fn open_jarvis(app: AppHandle) -> Result<(), String> {
    let session_id = match jarvis_session_id(&app).await {
        Ok(id) => id,
        Err(e) => {
            use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
            app.dialog()
                .message(&e)
                .title("Couldn't open Jarvis")
                .kind(MessageDialogKind::Error)
                .show(|_| {});
            return Err(e);
        }
    };
    super::chats::open_chats_for_session(app, session_id, "live".to_string())
}

#[cfg(test)]
mod tests {
    use super::JarvisSession;

    /// The page reads `session_id` from this reply and from the phone route's
    /// daemon reply alike; a renamed field would strand the desktop on boot.
    #[test]
    fn the_reply_has_the_phone_routes_shape() {
        let v = serde_json::to_value(JarvisSession { session_id: "jv-1".into() }).unwrap();
        assert_eq!(v, serde_json::json!({ "session_id": "jv-1" }));
    }

    /// Jarvis lives in the Chats window now: nothing here may build a window
    /// of its own again.
    #[test]
    fn jarvis_builds_no_window_of_its_own() {
        let src = include_str!("jarvis.rs");
        let code = &src[..src.find("#[cfg(test)]").expect("test module")];
        assert!(!code.contains("WebviewWindowBuilder"), "Jarvis opens in the Chats window, never its own");
        assert!(code.contains("open_chats_for_session("), "the tray's Jarvis selects it in the Chats window");
    }
}
