//! What one page of events does to the state: each mail id is decided on once,
//! ever. The id goes into `handled` in the same step that decides it, so a
//! repeat (rodge returns the newest filing again on purpose, and the overlap
//! returns more) finds it there and does nothing.

use super::model::TriageEvent;
use super::rule::{evaluate, Verdict};
use super::state::{Proposal, TriageState};
use crate::types::TriageLinkSettings;
use chrono::{DateTime, Utc};

/// An event dated further ahead than this is a clock gone wrong on rodge's side
/// (or a hostile one): it is left alone, so it cannot drag the cursor into the
/// future and blind the link.
const MAX_FUTURE_SECS: i64 = 300;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Applied {
    pub proposed: Vec<Proposal>,
    /// Mail the rule passed over.
    pub skipped: usize,
    /// Mail the rule liked but a cap refused.
    pub suppressed: usize,
    /// Ids already decided on.
    pub duplicates: usize,
    pub future: usize,
}

/// Decides every event in `events`, oldest first, and moves the cursor.
/// Nothing here touches the disk: the caller saves the state afterwards.
pub fn apply_events(state: &mut TriageState, mut events: Vec<TriageEvent>, now: i64, settings: &TriageLinkSettings) -> Applied {
    let mut out = Applied::default();
    events.sort_by_key(|e| e.filed_at);
    for e in events {
        if e.filed_at.timestamp() > now + MAX_FUTURE_SECS {
            out.future += 1;
            continue;
        }
        if state.is_handled(&e.message_id) {
            out.duplicates += 1;
            state.advance_to(e.filed_at);
            continue;
        }
        // Marked before anything is decided, so no later branch can act twice.
        state.mark_handled(&e.message_id);
        state.advance_to(e.filed_at);
        match evaluate(&e) {
            Verdict::Skip(_) => out.skipped += 1,
            Verdict::Propose(rule) => {
                if let Some(why) = state.cap_reached(now, settings) {
                    log::info!("triage link: not proposing a dive for message {} ({why})", e.message_id);
                    out.suppressed += 1;
                } else {
                    let p = proposal(&e, rule, now);
                    state.record_dive(p.clone());
                    out.proposed.push(p);
                }
            }
        }
    }
    out
}

fn proposal(e: &TriageEvent, rule: &str, now: i64) -> Proposal {
    Proposal {
        message_id: e.message_id.clone(),
        conversation_id: e.conversation_id.clone(),
        filed_at: DateTime::<Utc>::to_rfc3339(&e.filed_at),
        rule: rule.to_string(),
        proposed_at: now,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::triage_link::model::{NextAction, Urgency};

    const NOW: i64 = 1_800_000_000;

    fn ev(id: &str, at_offset: i64, urgent_reply: bool) -> TriageEvent {
        TriageEvent {
            message_id: id.into(),
            conversation_id: format!("conv-{id}"),
            filed_at: DateTime::from_timestamp(NOW + at_offset, 0).unwrap(),
            urgency: if urgent_reply { Urgency::Urgent } else { Urgency::Normal },
            needs_reply: urgent_reply,
            next_action: if urgent_reply { NextAction::Reply } else { NextAction::None },
            sensitive: None,
        }
    }

    fn settings(hour: u32, day: u32) -> TriageLinkSettings {
        TriageLinkSettings { enabled: true, max_dives_per_hour: hour, max_dives_per_day: day, ..Default::default() }
    }

    #[test]
    fn a_matching_event_is_proposed_once_even_when_it_comes_back() {
        let mut s = TriageState::default();
        let first = apply_events(&mut s, vec![ev("m1", -10, true), ev("m2", -5, false)], NOW, &settings(5, 5));
        assert_eq!((first.proposed.len(), first.skipped, first.duplicates), (1, 1, 0));
        assert_eq!(first.proposed[0].message_id, "m1");
        assert_eq!(first.proposed[0].rule, "urgent_needs_reply");
        // The same page again, and a page with one more.
        let again = apply_events(&mut s, vec![ev("m1", -10, true), ev("m2", -5, false), ev("m3", -1, true)], NOW + 60, &settings(5, 5));
        assert_eq!((again.proposed.len(), again.duplicates), (1, 2));
        assert_eq!(again.proposed[0].message_id, "m3");
        assert_eq!(s.proposals.len(), 2);
    }

    #[test]
    fn a_suppressed_event_is_never_proposed_later_when_room_opens() {
        let mut s = TriageState::default();
        let r = apply_events(&mut s, vec![ev("m1", -30, true), ev("m2", -20, true), ev("m3", -10, true)], NOW, &settings(1, 5));
        assert_eq!((r.proposed.len(), r.suppressed), (1, 2));
        let later = apply_events(&mut s, vec![ev("m2", -20, true), ev("m3", -10, true)], NOW + 7200, &settings(1, 5));
        assert!(later.proposed.is_empty());
        assert_eq!(later.duplicates, 2);
    }

    #[test]
    fn the_day_cap_holds_across_hours() {
        let mut s = TriageState::default();
        let mut total = 0;
        for h in 0..6 {
            let now = NOW + h * 4000;
            let r = apply_events(&mut s, vec![ev(&format!("m{h}"), h * 4000 - 5, true)], now, &settings(5, 3));
            total += r.proposed.len();
        }
        assert_eq!(total, 3);
    }

    #[test]
    fn a_future_dated_event_is_left_alone_and_does_not_move_the_cursor() {
        let mut s = TriageState::default();
        let r = apply_events(&mut s, vec![ev("far", 3600, true)], NOW, &settings(5, 5));
        assert_eq!((r.future, r.proposed.len()), (1, 0));
        assert!(s.cursor.is_none() && !s.is_handled("far"));
        // Once its time has come it is judged like any other.
        let later = apply_events(&mut s, vec![ev("far", 3600, true)], NOW + 3600, &settings(5, 5));
        assert_eq!(later.proposed.len(), 1);
    }

    #[test]
    fn events_are_decided_oldest_first_and_the_cursor_ends_at_the_newest() {
        let mut s = TriageState::default();
        apply_events(&mut s, vec![ev("new", -1, true), ev("old", -100, true)], NOW, &settings(1, 5));
        assert_eq!(s.proposals[0].message_id, "old", "the cap spends its one dive on the oldest");
        assert_eq!(s.cursor_secs(), Some(NOW - 1));
    }
}
