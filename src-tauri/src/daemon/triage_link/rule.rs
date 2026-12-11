//! The rules that turn a triage event into a proposed dive. Pure: no clock, no
//! disk, no network, so each rule is a few lines a test can walk. A rule only
//! says "worth proposing"; whether the caps allow it is `state`'s call.

use super::model::{NextAction, TriageEvent, Urgency};

/// The one rule so far, named in every record it produces.
pub const RULE_URGENT_NEEDS_REPLY: &str = "urgent_needs_reply";

#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Worth a dive, by this rule.
    Propose(&'static str),
    /// Not worth one; the word says why, for the log.
    Skip(&'static str),
}

/// `urgent AND needs_reply AND not sensitive`.
///
/// Rodge does not send a `sensitive` flag today: it blanks the triage of HR,
/// health and pay mail (`needsReply` false, `nextAction` none) before it leaves.
/// So the third part is held by two checks: the flag when it ever arrives, and
/// the next step being a real one. A reply that asks for nothing is rodge's own
/// blanked answer, so a mail with `needsReply` and `nextAction: none` is
/// dropped here even though rodge itself never sends that pair.
pub fn evaluate(e: &TriageEvent) -> Verdict {
    if e.sensitive == Some(true) {
        return Verdict::Skip("sensitive");
    }
    if e.urgency != Urgency::Urgent {
        return Verdict::Skip("not urgent");
    }
    if !e.needs_reply {
        return Verdict::Skip("no reply needed");
    }
    if e.next_action == NextAction::None {
        return Verdict::Skip("no next step");
    }
    Verdict::Propose(RULE_URGENT_NEEDS_REPLY)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn ev(urgency: Urgency, needs_reply: bool, next_action: NextAction, sensitive: Option<bool>) -> TriageEvent {
        TriageEvent {
            message_id: "m".into(),
            conversation_id: "c".into(),
            filed_at: Utc::now(),
            urgency,
            needs_reply,
            next_action,
            sensitive,
        }
    }

    #[test]
    fn only_urgent_mail_that_needs_a_reply_and_is_not_sensitive_is_proposed() {
        use NextAction as A;
        use Urgency as U;
        assert_eq!(evaluate(&ev(U::Urgent, true, A::Reply, None)), Verdict::Propose(RULE_URGENT_NEEDS_REPLY));
        assert_eq!(evaluate(&ev(U::Urgent, true, A::Pay, Some(false))), Verdict::Propose(RULE_URGENT_NEEDS_REPLY));
        assert_eq!(evaluate(&ev(U::Urgent, true, A::Reply, Some(true))), Verdict::Skip("sensitive"));
        assert_eq!(evaluate(&ev(U::Normal, true, A::Reply, None)), Verdict::Skip("not urgent"));
        assert_eq!(evaluate(&ev(U::Quiet, true, A::Reply, None)), Verdict::Skip("not urgent"));
        assert_eq!(evaluate(&ev(U::Urgent, false, A::Reply, None)), Verdict::Skip("no reply needed"));
        // Rodge's blanked answer for HR, health or pay mail.
        assert_eq!(evaluate(&ev(U::Urgent, false, A::None, None)), Verdict::Skip("no reply needed"));
        assert_eq!(evaluate(&ev(U::Urgent, true, A::None, None)), Verdict::Skip("no next step"));
    }
}
