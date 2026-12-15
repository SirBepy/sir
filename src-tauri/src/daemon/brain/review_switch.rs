//! The "off the record" switch as the session review reads it: a port of the brain's `rawlog.switch_of` (brain/rawlog.py),
//! so the review and the raw log agree on what counts as a switch. Words typed while the person is off the record must
//! never reach the review's model, and a report may not save them as notes.
//!
//! The state is recomputed from the whole transcript on every review, never stored: a stretch that starts while Joe is
//! still off the record (he went off in an earlier stretch) is dropped from its first message, and there is no state file
//! to lose or get stale. The cost is that the transcript is scanned from its start, which `read_stretch` already holds.

use regex::Regex;
use std::sync::OnceLock;

struct Patterns {
    off: Regex,
    on: Regex,
    negated: Regex,
    until: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| Patterns {
        off: Regex::new(r"(?i)\boff[- ]the[- ]record\b").unwrap(),
        on: Regex::new(
            r"(?i)\bback on (?:the )?record\b|\bon the record again\b|\b(?:going|go|we(?:'re| are)|i(?:'m| am)|let'?s go|lets go|let'?s be) on (?:the )?record\b|\b(?:end|ending|done with|over) (?:the )?off[- ]the[- ]record\b|\bno longer off[- ]the[- ]record\b",
        )
        .unwrap(),
        // A negation only counts right before the phrase, in the same clause: a missed switch leaks every later message,
        // a false one only skips a few.
        negated: Regex::new(r"(?i)\b(?:don'?t|do not|never|not|isn'?t|aren'?t|wasn'?t|without)\s+(?:[\w']+\s+){0,3}$").unwrap(),
        // "off the record until I say I'm back on the record": the later phrase is the condition, not the switch.
        until: Regex::new(r"(?i)\b(?:until|till|unless|before|when|once|if)\b").unwrap(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Switch {
    None,
    Off,
    On,
}

fn sentence_before(text: &str, at: usize) -> &str {
    let before = &text[..at];
    let cut = ['.', '!', '?', '\n'].iter().filter_map(|c| before.rfind(*c)).max().map_or(0, |i| i + 1);
    &before[cut..]
}

/// The last switch in a typed message wins, except an "on" phrase that is the condition of an "off" one in the same sentence.
pub(crate) fn switch_of(text: &str) -> Switch {
    let p = patterns();
    let mut found: Vec<(usize, u8)> = Vec::new();
    let mut off_ends: Vec<usize> = Vec::new();
    for m in p.off.find_iter(text) {
        if !p.negated.is_match(sentence_before(text, m.start())) {
            found.push((m.end(), 0));
            off_ends.push(m.end());
        }
    }
    for m in p.on.find_iter(text) {
        if p.negated.is_match(sentence_before(text, m.start())) {
            continue;
        }
        let conditional = off_ends.iter().any(|&end| end <= m.start() && p.until.is_match(&text[end..m.start()]) && !text[end..m.start()].contains('.'));
        if !conditional {
            found.push((m.end(), 1));
        }
    }
    match found.into_iter().max() {
        Some((_, 0)) => Switch::Off,
        Some(_) => Switch::On,
        None => Switch::None,
    }
}

/// Where a message came from, as far as the review can tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Origin {
    /// Words the provenance ledger holds as typed by Joe.
    Joe,
    /// Program text that looks like something typed: short, no markup. After a restart empties the ledger his own earlier
    /// messages land here.
    Plain,
    /// Claude's replies and every other program text (hook context, relays, long pastes): never flips the switch, since a
    /// file or a diff that merely contains the phrase must not silence the rest of a chat.
    Other,
}

/// The longest program text that still counts as [`Origin::Plain`].
pub(crate) const PLAIN_MAX: usize = 400;

/// Walks the messages in order and says, for each, whether the review must leave it out. A message is left out when it
/// flips the switch either way or arrives while it is off (the raw log keeps none of the three), and that covers Claude's
/// and a program's messages too, since they would repeat what he said.
///
/// Fails closed: a `Plain` message can turn the switch OFF (over-matching only costs messages), but only his own typed
/// words turn it back on, so a switch the ledger cannot see stays off until he says he is back on the record.
pub(crate) fn left_out(msgs: &[(&str, Origin)]) -> Vec<bool> {
    let mut off = false;
    msgs.iter()
        .map(|(text, origin)| {
            let flip = if *origin == Origin::Other { Switch::None } else { switch_of(text) };
            match (flip, origin) {
                (Switch::Off, _) => {
                    off = true;
                    true
                }
                (Switch::On, Origin::Joe) => {
                    off = false;
                    true
                }
                _ => off,
            }
        })
        .collect()
}
