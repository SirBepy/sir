//! What a harness chat (Gemini through `agy`) adds around a turn, in one place for both of its
//! drivers: the Google shim (its own process, hooks over HTTP) and the core driver (inside the
//! daemon, hooks as function calls). `agy` has no hooks of its own, so the driver fetches the
//! daemon's riders before a prompt, asks Stop before the turn's `result`, runs Joe's own hook
//! rules (`harness::rules`, the H1 engine) around each tool call, and tells the model in one
//! follow-up prompt what Stop or his rules refused.
//!
//! Everything here is policy over a [`TurnHooks`] and a [`Rules`]; nothing in it knows whether
//! the hooks travel over a socket. The H1 engine runs its hooks as shell commands wherever it is
//! built, so "in process" only means a core chat builds it in the daemon ([`open_rules`]) and not
//! in a child that is started per chat.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::hooks::{frame_context, stop_feedback, TurnHooks};
use crate::harness::rules::{Rules, RunCtx};

/// The one follow-up prompt of a turn: the daemon's and Joe's Stop blocks as the CLI's
/// `Stop hook feedback`, then what his rules refused. `None` when nothing asks for one.
pub fn follow_up_prompt(daemon_block: Option<String>, local_block: Option<String>, refused: &[String]) -> Option<String> {
    let reasons = [daemon_block, local_block].into_iter().flatten().collect::<Vec<_>>().join("\n");
    let mut parts = Vec::new();
    if !reasons.is_empty() {
        parts.push(stop_feedback(&reasons));
    }
    if !refused.is_empty() {
        parts.push(format!(
            "Conductor refused these tool calls this turn. Follow what each says and try again only if the task still needs it:\n{}",
            refused.join("\n")
        ));
    }
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// Where the hub (Joe's hook list and scripts) lives for a chat on `home`: `CC_HUB_DIR`, else
/// `<app data dir>/hub`. Never under the Claude config folder (the hub is app-owned), and never a
/// fixed name in a shared temp folder, which another local user could plant a hook list in; the
/// home folder is per user.
pub fn hub_dir(home: &Path) -> PathBuf {
    std::env::var_os("CC_HUB_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| crate::settings::paths::data_dir().ok().map(|d| d.join("hub")))
        .unwrap_or_else(|| {
            if home.as_os_str().is_empty() {
                std::env::temp_dir().join("conductor-hub")
            } else {
                home.join(".conductor").join("hub")
            }
        })
}

/// Joe's hook rules for one chat, opened where the driver runs. `resume` picks `SessionStart`'s
/// `source`. A core chat calls this in the daemon with the account's config folder.
pub fn open_rules(home: &Path, config_dir: &Path, hub: &Path, session_id: &str, cwd: &str, transcript: &str, resume: bool) -> Arc<Rules> {
    Arc::new(Rules::open(
        home,
        config_dir,
        hub,
        RunCtx {
            session_id: session_id.to_string(),
            cwd: cwd.to_string(),
            transcript: transcript.to_string(),
            source: if resume { "resume" } else { "startup" },
        },
    ))
}

/// The riders, Stop and rules of one harness chat, over the hooks `H`.
pub struct TurnPolicy<H> {
    hooks: H,
    rules: Arc<Rules>,
    /// What Joe's `PreToolUse` rules refused this turn, to be told to the model in the follow-up:
    /// agy's refusal carries no reason. Shared with the permission relay that records them.
    refusals: Arc<Mutex<Vec<String>>>,
    /// What his `SessionStart` hooks said: goes in front of the first prompt, once.
    session_ctx: Option<String>,
    /// The riders of a turn whose prompt failed: the retry carries them again, since some (a held
    /// message, a wake) are handed over once.
    pending_rider: Option<String>,
}

impl<H: TurnHooks> TurnPolicy<H> {
    pub fn new(hooks: H, rules: Arc<Rules>) -> Self {
        Self { hooks, rules, refusals: Arc::new(Mutex::new(Vec::new())), session_ctx: None, pending_rider: None }
    }

    pub fn hooks(&self) -> &H {
        &self.hooks
    }

    pub fn rules(&self) -> &Arc<Rules> {
        &self.rules
    }

    /// The list the permission relay records refusals in.
    pub fn refusals(&self) -> Arc<Mutex<Vec<String>>> {
        self.refusals.clone()
    }

    /// Runs Joe's startup hooks (lessons index, ...); their context goes in front of the first
    /// prompt. Called once, after the session is open.
    pub async fn begin(&mut self) {
        self.session_ctx = self.rules.session_start().await;
    }

    /// The `SessionEnd` the CLI would fire as it exits, once.
    pub async fn end(&self) {
        self.hooks.session_end().await;
    }

    /// What goes in front of a turn's prompt as the app's own context. A turn that retries a
    /// failed prompt gets the riders it was already handed back; otherwise Joe's startup hooks
    /// (first prompt only), his prompt hooks, then the daemon's riders. `None` when there are none.
    pub async fn riders_for(&mut self, user_text: &str) -> Option<String> {
        if let Some(r) = self.pending_rider.take() {
            return Some(r);
        }
        let parts = [self.session_ctx.take(), self.rules.prompt_context(user_text).await, self.hooks.riders(user_text).await];
        let joined = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
        (!joined.is_empty()).then_some(joined)
    }

    /// Keeps `rider` for the retry of a prompt that failed before the model saw it.
    pub fn keep_rider(&mut self, rider: Option<String>) {
        self.pending_rider = rider;
    }

    /// The prompt text sent for `user_text`: the note, then the framed riders, then Joe's words.
    /// The riders never reach the transcript, which is written from `user_text` alone.
    pub fn prompt(note: Option<&str>, rider: Option<&str>, user_text: &str) -> String {
        let mut prompt = note.map(|n| format!("[{n}]\n\n")).unwrap_or_default();
        if let Some(r) = rider {
            prompt.push_str(&frame_context(r));
            prompt.push_str("\n\n");
        }
        prompt.push_str(user_text);
        prompt
    }

    /// The calls Joe's rules refused this turn. Taken whether or not a follow-up follows, so a
    /// refusal of an interrupted turn does not leak into the next one.
    pub fn take_refusals(&self) -> Vec<String> {
        std::mem::take(&mut *self.refusals.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// The turn's one follow-up prompt, asked of a turn that succeeded, was not cancelled and did
    /// not drift out of the pinned mode (the CLI's Stop hook does not fire for those either):
    /// the daemon's Stop and Joe's Stop hooks (`last_message` is what the model said last), then
    /// what his rules refused. `None` when nothing asks for one.
    pub async fn follow_up(&self, last_message: &str, refused: &[String]) -> Option<String> {
        let daemon_block = self.hooks.stop(false).await;
        let local_block = self.rules.stop(false, last_message).await;
        follow_up_prompt(daemon_block, local_block, refused)
    }

    /// The Stop after a follow-up: told so (`stop_hook_active`, the CLI's loop guard), and the
    /// daemon never blocks it, so its answer is not read.
    pub async fn close_stop(&self, last_message: &str) {
        let _ = self.hooks.stop(true).await;
        let _ = self.rules.stop(true, last_message).await;
    }
}
