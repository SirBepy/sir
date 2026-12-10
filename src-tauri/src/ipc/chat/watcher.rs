//! Real-time file watcher for external (read-only) session transcripts.
//!
//! When the Sessions view opens an External session, `watch_session_transcript`
//! tails its JSONL file from EOF and emits `chat-watch:<id>` Tauri events for
//! every new complete line. The frontend event store listens on `chat-watch:<id>`
//! via `ensureWatchListener` and forwards events to the renderer.
//!
//! If the JSONL doesn't exist yet (session just opened, user hasn't typed
//! anything), we watch the expected project directory for the file to appear.
//!
//! `unwatch_session_transcript` drops the watcher and aborts the tail task.

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, Window};

struct WatchHandle {
    _watcher: RecommendedWatcher,
    task: tokio::task::JoinHandle<()>,
}

fn watchers() -> &'static Mutex<HashMap<String, WatchHandle>> {
    static W: OnceLock<Mutex<HashMap<String, WatchHandle>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Which windows want each session's tail. The watcher map above is one per app and its events reach
/// every window, while each window counts its own holders in JS, so one window letting go must not
/// stop a tail another window still shows.
#[derive(Default)]
struct HolderBook {
    by_session: HashMap<String, HashSet<String>>,
}

impl HolderBook {
    fn add(&mut self, session_id: &str, window: &str) {
        self.by_session
            .entry(session_id.to_string())
            .or_default()
            .insert(window.to_string());
    }

    /// Drops `window` from the session's holders, along with any window `is_live` no longer knows
    /// (a closed window never calls unwatch). True when nobody wants the tail any more.
    fn remove(&mut self, session_id: &str, window: &str, is_live: impl Fn(&str) -> bool) -> bool {
        let Some(held) = self.by_session.get_mut(session_id) else {
            return true;
        };
        held.retain(|w| w != window && is_live(w));
        if !held.is_empty() {
            return false;
        }
        self.by_session.remove(session_id);
        true
    }
}

fn holder_book() -> &'static Mutex<HolderBook> {
    static H: OnceLock<Mutex<HolderBook>> = OnceLock::new();
    H.get_or_init(|| Mutex::new(HolderBook::default()))
}

/// Guards the race where a rapid switch-away unwatches a session before its
/// still-in-flight `watch_session_transcript` call has registered - without
/// this, that call would insert its `WatchHandle` anyway once it finishes,
/// leaking a live FS watcher + tail task forever (no TTL on this side).
fn generations() -> &'static Mutex<HashMap<String, u64>> {
    static G: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    G.get_or_init(|| Mutex::new(HashMap::new()))
}

fn bump_generation(session_id: &str) -> u64 {
    let mut g = generations().lock().unwrap();
    let next = g.get(session_id).copied().unwrap_or(0) + 1;
    g.insert(session_id.to_string(), next);
    next
}

fn current_generation(session_id: &str) -> u64 {
    generations().lock().unwrap().get(session_id).copied().unwrap_or(0)
}

/// Start tailing `session_id`'s JSONL transcript, emitting
/// `chat-watch:<session_id>` Tauri events for each new complete line.
///
/// If the transcript doesn't exist yet (session just opened), watches the
/// expected project directory and picks up the file when it appears.
///
/// Idempotent: calling again replaces any existing watcher for the session.
#[tauri::command]
pub async fn watch_session_transcript(
    app: AppHandle,
    window: Window,
    session_id: String,
    cwd: Option<String>,
) -> Result<(), String> {
    super::attachments::validate_session_id(&session_id)?;
    holder_book().lock().unwrap().add(&session_id, window.label());

    // Replace any existing watcher for this session.
    stop_watcher(&session_id);
    let my_gen = bump_generation(&session_id);

    let sid = session_id.clone();
    let c = cwd.clone();

    // Locate transcript. If not found, derive the expected parent directory
    // from cwd so we can watch for the file to appear when it's first written.
    let (watch_dir, found_path) = tauri::async_runtime::spawn_blocking(move || {
        match crate::chat::history::locate_transcript(&sid, c.as_deref()) {
            Ok(p) => {
                let parent = p.parent().map(|d| d.to_path_buf());
                (parent, Some(p))
            }
            Err(_) => {
                // File not created yet. Derive expected parent from cwd.
                let parent = c.as_deref().and_then(|cwd_str| {
                    let projects = crate::tokens::claude_projects_dir()?;
                    let encoded = crate::tokens::encode_cwd_as_project_dir(
                        std::path::Path::new(cwd_str),
                    );
                    Some(projects.join(encoded))
                });
                (parent, None)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    let watch_dir = watch_dir.ok_or_else(|| {
        format!("transcript not found for session {session_id} and no cwd to derive watch dir")
    })?;

    // Ensure the directory exists (Claude creates it on first write; creating
    // it early lets the FS watcher attach before any events fire).
    let _ = std::fs::create_dir_all(&watch_dir);

    let initial_offset = found_path
        .as_ref()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len())
        .unwrap_or(0);

    let (tx, mut rx) = tokio::sync::mpsc::channel::<()>(16);

    let mut watcher =
        notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                // Fire on any write/create in the watched directory.
                // Filtering by exact path is skipped to avoid case-sensitivity
                // mismatches on Windows where notify may return different
                // path casing than locate_transcript.
                if matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_)) {
                    let _ = tx.blocking_send(());
                }
            }
        })
        .map_err(|e| format!("notify watcher: {e}"))?;

    watcher
        .watch(&watch_dir, RecursiveMode::NonRecursive)
        .map_err(|e| format!("watch: {e}"))?;

    let sid = session_id.clone();
    let expected_file = watch_dir.join(format!("{session_id}.jsonl"));
    let task = tokio::spawn(async move {
        let mut resolved_path = found_path;
        let mut offset = initial_offset;

        while rx.recv().await.is_some() {
            // Drain burst: multiple FS events may fire for one logical write.
            while rx.try_recv().is_ok() {}

            // If we haven't located the file yet, check whether it appeared.
            if resolved_path.is_none() {
                if expected_file.exists() {
                    resolved_path = Some(expected_file.clone());
                    offset = 0; // read from beginning of newly-created file
                } else {
                    continue;
                }
            }

            let path = resolved_path.as_ref().unwrap().clone();
            // Shared with the daemon's `pump_external_session_events` - see
            // that fn's doc for why the read-seek-parse loop lives in one
            // place instead of two.
            let (new_events, new_offset) = tauri::async_runtime::spawn_blocking({
                let p = path.clone();
                let cur = offset;
                move || crate::chat::history::tail_new_events(&p, cur)
            })
            .await
            .unwrap_or((vec![], offset));

            offset = new_offset;
            for ev in new_events {
                let _ = app.emit(&format!("chat-watch:{sid}"), ev);
            }
        }
    });

    // A rapid switch-away (unwatch, or a fresh watch call for the same id) may
    // have superseded this call while the setup above was in flight. Only
    // register if we're still the latest request for this session; otherwise
    // tear down what we just built instead of leaking it.
    if current_generation(&session_id) != my_gen {
        task.abort();
        return Ok(());
    }

    watchers()
        .lock()
        .unwrap()
        .insert(session_id, WatchHandle { _watcher: watcher, task });

    Ok(())
}

/// Lets this window go of `session_id`'s tail; the watcher stops when no window holds it.
/// No-op if not currently watching.
#[tauri::command]
pub async fn unwatch_session_transcript(app: AppHandle, window: Window, session_id: String) {
    let none_left = holder_book()
        .lock()
        .unwrap()
        .remove(&session_id, window.label(), |w| app.get_webview_window(w).is_some());
    if !none_left {
        return;
    }
    bump_generation(&session_id);
    stop_watcher(&session_id);
}

fn stop_watcher(session_id: &str) {
    if let Some(handle) = watchers().lock().unwrap().remove(session_id) {
        handle.task.abort();
        // _watcher is dropped here, stopping the FS subscription.
    }
}

#[cfg(test)]
mod tests {
    use super::HolderBook;

    #[test]
    fn a_tail_stops_only_when_the_last_window_lets_go() {
        let mut book = HolderBook::default();
        book.add("s1", "main");
        book.add("s1", "session-1");
        let live = |_: &str| true;
        assert!(!book.remove("s1", "session-1", live), "main still shows it");
        assert!(book.remove("s1", "main", live));
    }

    #[test]
    fn a_closed_window_that_never_let_go_does_not_keep_the_tail_alive() {
        let mut book = HolderBook::default();
        book.add("s1", "main");
        book.add("s1", "session-1");
        assert!(book.remove("s1", "main", |w| w != "session-1"));
    }

    #[test]
    fn letting_go_of_an_unknown_session_reports_nobody_left() {
        assert!(HolderBook::default().remove("s9", "main", |_| true));
    }

    #[test]
    fn asking_twice_from_one_window_is_one_holder() {
        let mut book = HolderBook::default();
        book.add("s1", "main");
        book.add("s1", "main");
        assert!(book.remove("s1", "main", |_| true));
    }
}
