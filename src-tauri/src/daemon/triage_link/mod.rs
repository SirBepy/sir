//! The daemon's pull of rodge's triage events (Jarvis vision, design decided
//! 2026-12-11). Conductor asks rodge for ids-only events with its own sign-in;
//! rodge never pushes. The daemon applies the rule, so no chat decides anything.
//! A match becomes a proposed-dive record, then a brief in rodge (`dive`), and only a
//! brief Joe approved there starts a locked-down worker, when he turned dives on.
//! No chat is spawned. Read docs/architecture/triage-link.md before editing.
//!
//! Safety, in the order a hostile or buggy rodge would meet it: off by default
//! (`Settings.triage_link`), a kill switch read before every call and every
//! page, a loopback-only address the token is sent to, answers checked field by
//! field (`model`), each mail id decided on once ever (`apply` + `state`), and
//! hard caps on proposed dives per hour and per day.

mod apply;
pub(crate) mod client;
pub(crate) mod draft_digest;
pub mod dive;
mod model;
mod rule;
mod state;
#[cfg(test)]
mod tests;

use crate::daemon::state::DaemonState;
use crate::types::TriageLinkSettings;
use apply::apply_events;
use client::FetchError;
use state::{Proposal, TriageState};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// How often a healthy link asks rodge.
const POLL_INTERVAL: Duration = Duration::from_secs(60);
/// While the link is off it only looks at the setting, so turning it on takes effect soon.
const IDLE_INTERVAL: Duration = Duration::from_secs(30);
const BACKOFF_MAX: Duration = Duration::from_secs(900);
const PAGE_LIMIT: u32 = 100;
/// A call never walks more pages than this; the rest waits for the next poll.
const MAX_PAGES: usize = 5;
const STATE_FILE: &str = "triage-link.json";

/// What one poll found, in counts and ids only.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub pages: usize,
    pub proposed: Vec<Proposal>,
    pub skipped: usize,
    pub suppressed: usize,
    pub duplicates: usize,
    pub future: usize,
    /// Items rodge sent that failed a field check.
    pub rejected: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The link is off, or killed: nothing was called.
    Idle,
    Polled(Report),
    Failed(FetchError),
}

pub struct Poller {
    state_path: PathBuf,
    /// The token file `mcp_oauth` reads; `None` means there is no sign-in to use.
    oauth_store: Option<PathBuf>,
    state: TriageState,
    /// Approved briefs this run could not claim in rodge (Joe moved them meanwhile). In memory only:
    /// a restart asks again, which costs one refused call.
    skipped: std::collections::HashSet<String>,
}

impl Poller {
    pub fn new(state_path: PathBuf, oauth_store: Option<PathBuf>, now: i64) -> Self {
        let state = TriageState::load(&state_path, now);
        Self { state_path, oauth_store, state, skipped: Default::default() }
    }

    #[cfg(test)]
    fn state(&self) -> &TriageState {
        &self.state
    }

    /// One poll. `settings` is read again before every call and before each page
    /// is applied, so the kill switch stops a poll that is already under way.
    pub async fn run_once(&mut self, settings: &(dyn Fn() -> TriageLinkSettings + Sync), now: i64) -> Outcome {
        let first = settings();
        if !first.active() {
            return Outcome::Idle;
        }
        let url = match client::check_url(&first.rodge_url) {
            Ok(u) => u.to_string(),
            Err(e) => return Outcome::Failed(e),
        };
        let token = match &self.oauth_store {
            Some(p) => crate::daemon::mcp_oauth::access_token(p, &first.rodge_url).await,
            None => None,
        };
        let Some(token) = token else { return Outcome::Failed(FetchError::NoSignIn) };

        let since = self.state.since(now);
        let mut report = Report::default();
        let mut cursor: Option<String> = None;
        let mut last_filed: Option<chrono::DateTime<chrono::Utc>> = None;
        for _ in 0..MAX_PAGES {
            if !settings().active() {
                break;
            }
            let answer = match client::list_triage(&url, &token, &since, cursor.as_deref(), PAGE_LIMIT).await {
                Ok(v) => v,
                Err(e) => return Outcome::Failed(e),
            };
            // Read again: the switch may have flipped while rodge was answering.
            let live = settings();
            if !live.active() {
                break;
            }
            let page = match model::parse_page(&answer) {
                Ok(p) => p,
                Err(why) => return Outcome::Failed(FetchError::Malformed(why)),
            };
            // Rodge lists oldest first. The cursor follows the newest mail applied, so a page order that
            // runs backwards would skip the older mail still unread: refuse the poll instead.
            let times: Vec<_> = page.items.iter().map(|e| e.filed_at).collect();
            let ordered = times.windows(2).all(|w| w[0] <= w[1]) && times.first().zip(last_filed).map_or(true, |(f, l)| *f >= l);
            if !ordered {
                return Outcome::Failed(FetchError::Malformed("not oldest first"));
            }
            last_filed = times.last().copied().or(last_filed);
            report.pages += 1;
            report.rejected += page.rejected;
            let applied = apply_events(&mut self.state, page.items, now, &live);
            report.skipped += applied.skipped;
            report.suppressed += applied.suppressed;
            report.duplicates += applied.duplicates;
            report.future += applied.future;
            // Saved before the log lines: a proposal that is not on disk is not announced.
            let saved = self.state.save(&self.state_path);
            if let Err(e) = &saved {
                log::warn!("triage link: could not save its state ({e}); the next poll tries again");
            } else {
                for p in &applied.proposed {
                    log::info!("triage link: proposed a dive for message {} in conversation {} (rule {})", p.message_id, p.conversation_id, p.rule);
                }
            }
            report.proposed.extend(applied.proposed);
            match page.next_cursor {
                Some(c) if cursor.as_deref() != Some(c.as_str()) => cursor = Some(c),
                _ => break,
            }
        }
        Outcome::Polled(report)
    }
}

/// How long to wait after each outcome: the normal interval while it works,
/// doubling after each failure up to a quarter hour, and back at once on success.
#[derive(Default)]
struct Backoff {
    failures: u32,
}

impl Backoff {
    fn after(&mut self, outcome: &Outcome) -> Duration {
        match outcome {
            Outcome::Idle => {
                self.failures = 0;
                IDLE_INTERVAL
            }
            Outcome::Polled(_) => {
                self.failures = 0;
                POLL_INTERVAL
            }
            Outcome::Failed(_) => {
                self.failures = (self.failures + 1).min(10);
                (POLL_INTERVAL * 2u32.pow(self.failures)).min(BACKOFF_MAX)
            }
        }
    }
}

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Starts the poll loop. Only the production daemon polls: a dev or test daemon
/// (any instance suffix) would share Joe's rodge sign-in and could rotate its
/// refresh token under the real one.
pub fn spawn(state: Arc<DaemonState>) {
    if !crate::daemon::instance::instance_suffix().is_empty() {
        return;
    }
    let Ok(dir) = crate::settings::paths::data_dir() else { return };
    let mut poller = Poller::new(dir.join(STATE_FILE), crate::daemon::mcp_oauth::store_path(), now_secs());
    let host = dive::ClaudeHost { state: state.clone() };
    tokio::spawn(async move {
        let mut backoff = Backoff::default();
        let mut last_failure = String::new();
        loop {
            let read = || state.settings.snapshot().triage_link;
            let outcome = poller.run_once(&read, now_secs()).await;
            if matches!(outcome, Outcome::Polled(_)) {
                // Briefs for what was just proposed, and at most one dive (which can take minutes: the next poll waits).
                poller.dive_step(&read, now_secs(), &host).await;
            }
            match &outcome {
                Outcome::Failed(e) => {
                    // Said when it changes, so a rodge that is simply closed is one line, not one per retry.
                    let line = e.to_string();
                    if line != last_failure {
                        log::warn!("triage link: {line}");
                        last_failure = line;
                    }
                }
                _ => last_failure.clear(),
            }
            tokio::time::sleep(backoff.after(&outcome)).await;
        }
    });
}
