//! The paste-ready text of a `do_this` message, carried to the question card a chat posts in the
//! same turn (pc-2027). The card is what Joe sees last and it can hide the message, so an asker
//! that wrote "the command from the message above" left him with no command at all. The asker
//! should put the text in the question's own `copy`; when it did not, this fills the first
//! question with the `do_this`'s `copy`.

use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

/// session id -> (turn the `do_this` was sent in, its `copy`). Process memory only: a card
/// posted after a restart is a different turn anyway, and the entry is taken on first use.
static PENDING: Lazy<Mutex<HashMap<String, (u64, String)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Remembers the latest `do_this` copy of this session's turn `gen`. A blank copy forgets nothing
/// and records nothing.
pub(super) fn remember(session_id: &str, gen: u64, copy: &str) {
    if copy.trim().is_empty() {
        return;
    }
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).insert(session_id.to_string(), (gen, copy.to_string()));
}

/// Drops whatever this session remembered. Called when a turn ends: the CLI opens a turn from its
/// own queue under the previous generation, so the generation alone cannot tell a later turn's
/// card from this turn's.
pub(super) fn forget(session_id: &str) {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).remove(session_id);
}

/// Puts the remembered copy on the first of `questions` when it came from this same turn and no
/// question already carries a `copy` of its own. Returns whether it attached. The entry is taken
/// either way once the turn has moved on, so a stale one never rides a later card.
pub(super) fn attach(session_id: &str, gen: u64, questions: &mut Value) -> bool {
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    let Some((sent_in, _)) = pending.get(session_id) else { return false };
    if *sent_in != gen {
        pending.remove(session_id);
        return false;
    }
    let Some(items) = questions.as_array_mut() else { return false };
    let has_own = items.iter().any(|q| q.get("copy").and_then(Value::as_str).is_some_and(|c| !c.trim().is_empty()));
    if has_own {
        // The card said it itself, so the message's text has nothing left to do.
        pending.remove(session_id);
        return false;
    }
    let Some(first) = items.first_mut().and_then(Value::as_object_mut) else { return false };
    let (_, copy) = pending.remove(session_id).expect("checked above");
    first.insert("copy".to_string(), json!(copy));
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_do_this_copy_of_this_turn_lands_on_the_first_question_once() {
        remember("dtc-a", 4, "git rebase --abort");
        let mut qs = json!([{"question": "Did it work?"}, {"question": "And?"}]);
        assert!(attach("dtc-a", 4, &mut qs));
        assert_eq!(qs[0]["copy"], "git rebase --abort");
        assert!(qs[1].get("copy").is_none());
        let mut again = json!([{"question": "Next?"}]);
        assert!(!attach("dtc-a", 4, &mut again), "taken on first use");
    }

    #[test]
    fn the_askers_own_copy_wins_and_a_stale_turn_attaches_nothing() {
        remember("dtc-b", 4, "from the message");
        let mut own = json!([{"question": "Q", "copy": "mine"}]);
        assert!(!attach("dtc-b", 4, &mut own));
        assert_eq!(own[0]["copy"], "mine");

        remember("dtc-c", 4, "old");
        let mut later = json!([{"question": "Q"}]);
        assert!(!attach("dtc-c", 5, &mut later), "a later turn is a different card");
        assert!(later[0].get("copy").is_none());
        assert!(!attach("dtc-c", 4, &mut later), "and the stale entry is gone");
    }

    #[test]
    fn a_copy_never_rides_a_card_of_a_later_turn_that_reused_the_generation() {
        remember("dtc-e", 4, "from turn A");
        forget("dtc-e");
        let mut qs = json!([{"question": "Unrelated?"}]);
        assert!(!attach("dtc-e", 4, &mut qs));
        assert!(qs[0].get("copy").is_none());

        remember("dtc-f", 4, "from the message");
        let mut own = json!([{"question": "Q", "copy": "mine"}]);
        assert!(!attach("dtc-f", 4, &mut own));
        let mut next = json!([{"question": "Another?"}]);
        assert!(!attach("dtc-f", 4, &mut next), "the asker's own copy used the entry up");
    }

    #[test]
    fn a_blank_copy_is_not_remembered() {
        remember("dtc-d", 1, "  ");
        let mut qs = json!([{"question": "Q"}]);
        assert!(!attach("dtc-d", 1, &mut qs));
    }
}
