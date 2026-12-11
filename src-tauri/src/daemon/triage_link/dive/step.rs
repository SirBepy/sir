//! The dive part of one loop pass: make a brief in rodge of each proposal, start
//! at most one worker for a brief rodge lists as approved, end it visibly, and
//! tell rodge and Jarvis. Everything it keeps is ids and fixed words.

use super::brief::{self, Brief};
use super::ctl::{AbortWhy, DiveCtl, Outcome, Reported};
use super::{DiveHost, WorkerEnd};
use crate::daemon::triage_link::client;
use crate::daemon::triage_link::state::{DiveEnd, DiveRecord, MAX_BRIEF_TRIES};
use crate::daemon::triage_link::Poller;
use crate::types::TriageLinkSettings;

/// What one pass did, in counts and ids.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DiveReport {
    pub briefs_made: usize,
    /// The brief a worker was started for.
    pub started: Option<String>,
    pub ended: Option<DiveEnd>,
    pub told_jarvis: usize,
    pub told_rodge: usize,
}

/// How a dive ended, from how its process ended and what the controller saw.
pub fn decide(end: &WorkerEnd, out: &Outcome) -> DiveEnd {
    // A report with a draft behind it stands even if the process was killed right after.
    match out.reported {
        Some(Reported::Drafted) if out.draft_id.is_some() => return DiveEnd::Drafted,
        Some(Reported::NothingToDo) => return DiveEnd::NothingToDo,
        _ => {}
    }
    match (end, out.abort) {
        (WorkerEnd::Aborted, Some(AbortWhy::Steered)) => DiveEnd::RefusedCalls,
        (WorkerEnd::Aborted, _) => DiveEnd::OverLimit,
        (WorkerEnd::TimedOut, _) => DiveEnd::TimedOut,
        (WorkerEnd::Stopped, _) => DiveEnd::Stopped,
        (WorkerEnd::StartFailed, _) => DiveEnd::Failed,
        // It ended on its own without saying so: a draft that exists is what Joe wants.
        (WorkerEnd::Exited { .. }, _) if out.draft_id.is_some() => DiveEnd::Drafted,
        (WorkerEnd::Exited { .. }, _) => DiveEnd::Failed,
    }
}

/// The one line queued for Jarvis. Ids and fixed words only: nothing a worker or a mail wrote.
pub fn jarvis_line(end: DiveEnd, conversation_id: &str, draft_id: Option<&str>) -> String {
    let tail = "Tell Joe in one short line.";
    match (end, draft_id) {
        (DiveEnd::Drafted, Some(d)) => format!("[dive] a reply draft is ready in rodge: draft {d}, for conversation {conversation_id}. {tail} Give the draft id so he can open it."),
        (DiveEnd::NothingToDo, _) => format!("[dive] looked deeper at conversation {conversation_id}: no reply needed, no draft made. {tail}"),
        (e, Some(d)) => format!("[dive] the deep dive for conversation {conversation_id} ended early ({}), but a draft was made: draft {d}. {tail}", e.word()),
        (e, None) => format!("[dive] the deep dive for conversation {conversation_id} ended without a draft ({}). {tail}", e.word()),
    }
}

impl Poller {
    async fn dive_token(&self, url: &str) -> Option<String> {
        match &self.oauth_store {
            Some(p) => crate::daemon::mcp_oauth::access_token(p, url).await,
            None => None,
        }
    }

    fn save_state(&self) -> bool {
        match self.state.save(&self.state_path) {
            Ok(()) => true,
            Err(e) => {
                log::warn!("triage link: could not save its state ({e})");
                false
            }
        }
    }

    /// The dive part of a pass. `settings` is read again before the worker starts and
    /// while it runs, so the kill switch and the dive switch both stop it.
    pub async fn dive_step(&mut self, settings: &(dyn Fn() -> TriageLinkSettings + Sync), now: i64, host: &dyn DiveHost) -> DiveReport {
        let mut report = DiveReport::default();
        let first = settings();
        if !first.active() || client::check_url(&first.rodge_url).is_err() {
            return report;
        }
        let url = first.rodge_url.clone();
        // A dive left open by a daemon that went away is closed before anything new starts.
        if self.state.close_interrupted(now) > 0 {
            log::warn!("triage link: a deep dive was interrupted by a restart; it is recorded as ended");
            self.save_state();
        }
        report.briefs_made = self.make_briefs(&url).await;
        self.tell_ended(&url, host, &mut report).await;
        if settings().dives_active() {
            self.start_one(settings, now, host, &mut report).await;
            self.tell_ended(&url, host, &mut report).await;
        }
        report
    }

    /// `create_brief` for each proposal that has no brief yet (a few tries each). Dives
    /// being off does not stop this: the brief is what Joe sees and approves in rodge.
    async fn make_briefs(&mut self, url: &str) -> usize {
        let todo: Vec<(usize, String)> = self
            .state
            .proposals
            .iter()
            .enumerate()
            .filter(|(_, p)| p.brief_id.is_none() && p.brief_tries < MAX_BRIEF_TRIES)
            .map(|(i, p)| (i, p.conversation_id.clone()))
            .collect();
        if todo.is_empty() {
            return 0;
        }
        let Some(token) = self.dive_token(url).await else { return 0 };
        let mut made = 0;
        for (i, conversation) in todo {
            let answer = brief::create(url, &token, &conversation).await;
            let Some(p) = self.state.proposals.get_mut(i) else { continue };
            p.brief_tries += 1;
            match answer {
                Ok(b) => {
                    log::info!("triage link: brief {} for conversation {} is {}", b.id, conversation, b.status);
                    p.brief_id = Some(b.id);
                    made += 1;
                }
                Err(e) => log::warn!("triage link: rodge made no brief for conversation {conversation} (try {}): {e}", p.brief_tries),
            }
        }
        self.save_state();
        made
    }

    /// Starts one worker for the oldest approved brief that has not had a dive, if the caps allow.
    async fn start_one(&mut self, settings: &(dyn Fn() -> TriageLinkSettings + Sync), now: i64, host: &dyn DiveHost, report: &mut DiveReport) {
        let live = settings();
        let url = live.rodge_url.clone();
        let Some(token) = self.dive_token(&url).await else { return };
        let approved = match brief::list_approved(&url, &token).await {
            Ok(b) => b,
            Err(e) => {
                log::warn!("triage link: could not list rodge's approved briefs: {e}");
                return;
            }
        };
        let Some(chosen) = approved.into_iter().find(|b| self.state.dive_for(&b.id).is_none() && !self.skipped.contains(&b.id)) else { return };
        if let Some(why) = self.state.start_cap_reached(now, &live) {
            log::info!("triage link: not starting a dive for brief {} ({why})", chosen.id);
            return;
        }
        // The brief is claimed in rodge before anything starts: if Joe dismissed it a moment ago the move is refused.
        if let Err(e) = brief::set_status(&url, &token, &chosen.id, "running").await {
            log::info!("triage link: brief {} could not be claimed ({e}); left alone", chosen.id);
            self.skipped.insert(chosen.id);
            return;
        }
        self.state.record_start(&chosen.id, &chosen.conversation_id, now);
        if !self.save_state() {
            // Without a saved record a crash could run it twice: it does not run.
            self.end_dive(&chosen, DiveEnd::Failed, None);
            return;
        }
        report.started = Some(chosen.id.clone());
        log::info!("triage link: dive started for brief {} in conversation {}", chosen.id, chosen.conversation_id);
        let ctl = DiveCtl::new(&chosen.id, &chosen.conversation_id, &url, self.oauth_store.clone(), live.dive_call_cap());
        super::ctl::register(&ctl);
        let keep_going = || settings().dives_active();
        let end = host.run(ctl.clone(), u64::from(live.dive_secs_cap()), &keep_going).await;
        super::ctl::unregister(&ctl.id);
        let out = ctl.outcome();
        let how = decide(&end, &out);
        log::info!("triage link: dive for brief {} ended: {} ({} rodge calls)", chosen.id, how.word(), out.calls);
        self.end_dive(&chosen, how, out.draft_id);
        report.ended = Some(how);
    }

    fn end_dive(&mut self, b: &Brief, how: DiveEnd, draft_id: Option<String>) {
        if let Some(d) = self.state.dive_mut(&b.id) {
            d.end = Some(how);
            d.ended_at = Some(chrono::Utc::now().timestamp());
            d.draft_id = draft_id;
        }
        self.save_state();
    }

    /// Tells Jarvis and rodge about every ended dive they have not been told about.
    /// Jarvis first: Joe hearing about it matters more than rodge's label.
    async fn tell_ended(&mut self, url: &str, host: &dyn DiveHost, report: &mut DiveReport) {
        let pending: Vec<DiveRecord> = self
            .state
            .dives
            .iter()
            .filter(|d| d.end.is_some() && (!d.jarvis_told || (!d.rodge_told && d.rodge_tries < MAX_BRIEF_TRIES)))
            .cloned()
            .collect();
        if pending.is_empty() {
            return;
        }
        let token = self.dive_token(url).await;
        for rec in pending {
            let DiveRecord { brief_id, conversation_id: conversation, end, draft_id: draft, jarvis_told, rodge_told, rodge_tries: tries, .. } = rec;
            let Some(end) = end else { continue };
            if !jarvis_told {
                if !host.tell_jarvis(jarvis_line(end, &conversation, draft.as_deref())) {
                    log::warn!("triage link: no Jarvis session to tell about the dive for brief {brief_id} ({}); it is in triage-link.json", end.word());
                }
                if let Some(d) = self.state.dive_mut(&brief_id) {
                    d.jarvis_told = true;
                }
                report.told_jarvis += 1;
            }
            if !rodge_told && tries < MAX_BRIEF_TRIES {
                let to = if end == DiveEnd::Drafted { "drafted" } else { "dismissed" };
                let moved = match &token {
                    Some(t) => brief::set_status(url, t, &brief_id, to).await.is_ok(),
                    None => false,
                };
                if let Some(d) = self.state.dive_mut(&brief_id) {
                    d.rodge_tries += 1;
                    d.rodge_told = moved;
                }
                report.told_rodge += usize::from(moved);
            }
        }
        self.save_state();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn out(reported: Option<Reported>, draft: Option<&str>, abort: Option<AbortWhy>) -> Outcome {
        Outcome { reported, draft_id: draft.map(str::to_string), abort, calls: 3 }
    }

    #[test]
    fn a_report_with_a_draft_stands_even_if_the_process_was_killed_after() {
        assert_eq!(decide(&WorkerEnd::TimedOut, &out(Some(Reported::Drafted), Some("d1"), None)), DiveEnd::Drafted);
        assert_eq!(decide(&WorkerEnd::Exited { success: true }, &out(Some(Reported::NothingToDo), None, None)), DiveEnd::NothingToDo);
    }

    #[test]
    fn every_other_end_is_a_visible_word_and_a_draft_without_a_report_still_counts() {
        let none = out(None, None, None);
        assert_eq!(decide(&WorkerEnd::TimedOut, &none), DiveEnd::TimedOut);
        assert_eq!(decide(&WorkerEnd::Stopped, &none), DiveEnd::Stopped);
        assert_eq!(decide(&WorkerEnd::StartFailed, &none), DiveEnd::Failed);
        assert_eq!(decide(&WorkerEnd::Exited { success: false }, &none), DiveEnd::Failed);
        assert_eq!(decide(&WorkerEnd::Aborted, &out(None, None, Some(AbortWhy::OverLimit))), DiveEnd::OverLimit);
        assert_eq!(decide(&WorkerEnd::Aborted, &out(None, None, Some(AbortWhy::Steered))), DiveEnd::RefusedCalls);
        assert_eq!(decide(&WorkerEnd::Exited { success: true }, &out(None, Some("d"), None)), DiveEnd::Drafted);
    }

    #[test]
    fn the_wake_line_carries_ids_and_fixed_words_only() {
        let l = jarvis_line(DiveEnd::Drafted, "conv-1", Some("draft-9"));
        assert!(l.starts_with("[dive] ") && l.contains("draft-9") && l.contains("conv-1") && l.contains("one short line"));
        let f = jarvis_line(DiveEnd::TimedOut, "conv-1", None);
        assert!(f.contains("timed_out") && f.contains("without a draft"));
        assert!(jarvis_line(DiveEnd::OverLimit, "c", Some("d")).contains("draft d"));
    }
}
