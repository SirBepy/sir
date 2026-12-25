//! Who wrote a prompt: the ledger behind `POST /hooks/provenance`.
//!
//! The brain plugin (a `UserPromptSubmit` hook) must tell what Joe really typed from
//! program text (a brief, a wake, a relay, a schedule fire) without trusting a prefix
//! the text itself carries. Every write to a chat's child lands here first
//! ([`stamp`], from `chat_core::drivers::claude::driver`, before the line reaches stdin: the CLI fires
//! its hook as soon as it reads the line), and the route looks the hook's prompt up by
//! its exact bytes.
//!
//! Verified live against CLI 2.1.334 in the daemon's stream-json shape (2026-12-15):
//! the hook's `prompt` equals the wire text byte for byte, and a line written while a
//! turn runs fires the hook within about a second, inside that turn. The hook also
//! fires for the CLI's own background-task notifications, which no write announced, so
//! they read as program text.
//!
//! A positive list, so it fails closed, like `subchats::joe_unlock` (which stays
//! untouched: it unlocks a sub's siblings, and this ledger answers a different question
//! for every chat). The places Joe's words enter the daemon [`announce`] what he sent,
//! and only a write of exactly that text becomes `typed`. Anything unannounced is
//! `daemon`. A match is by exact text only: a fuzzy "newest entry within seconds" match
//! would let a background-task notification, whose text a model can shape, claim
//! Joe's unread entry. In memory on purpose: a restart ends the turn the entry is for.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// Entries kept per chat.
const LEDGER_MAX: usize = 50;
/// Announcements waiting for their write, per chat.
const ANNOUNCED_MAX: usize = 200;
/// A held message waits for the chat's next step, which can be hours.
const TYPED_TTL: Duration = Duration::from_secs(12 * 60 * 60);
/// A daemon's own announcement is written within moments; a stale one must not claim a
/// later write of the same words.
const EXPLICIT_TTL: Duration = Duration::from_secs(60);
/// Several hooks ask about one prompt, so a matched entry answers again for a moment.
/// Past it a replay of the same words (a nested `claude` run's prompt) reads unknown.
const REASK_GRACE: Duration = Duration::from_secs(5);
/// The CLI reads a line within moments, also mid-turn (live check above). An entry no
/// hook asked about for this long was never read as a prompt, and must not claim the
/// prompt of a later write of the same words (a daemon "continue" after Joe's).
const UNREAD_TTL: Duration = Duration::from_secs(120);
/// A rate-limit resume fires within hours of the limit's reset; a mark older than a day
/// belongs to a schedule that was cancelled, and must not make a later one read `replay`.
const REPLAY_TTL: Duration = Duration::from_secs(24 * 60 * 60);

/// Who produced a prompt. `Typed`, `Card` and `Passed` carry Joe's words; the rest are
/// program text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Source {
    /// Joe typed it (the desktop, the phone, a peer machine of his, a held message).
    Typed,
    /// Joe clicked an answer on a question card. The answer lines hold the question and
    /// option text a chat wrote, so a reader trusts the click, not each word.
    Card,
    /// A main chat passed Joe's message on to a sub (`subchat send`): the typed part is
    /// his words, the rest of the prompt is the main chat's.
    Passed,
    /// Another AI's message on Joe's behalf (a Jarvis dispatch, a repo-channel peer).
    Relay,
    /// The first message of a chat the daemon composed: a sub's brief, a handoff.
    Brief,
    /// Anything the daemon wrote that nothing named: a wake, a nudge, `/compact`.
    Daemon,
    /// A scheduled prompt firing.
    Schedule,
    /// The bare "continue" the daemon sends after an interruption.
    Continue,
    /// A rate-limit resend of a prompt an earlier entry holds; carries that entry's
    /// typed part but is not Joe typing now.
    Replay,
}

impl Source {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Source::Typed => "typed",
            Source::Card => "card",
            Source::Passed => "passed",
            Source::Relay => "relay",
            Source::Brief => "brief",
            Source::Daemon => "daemon",
            Source::Schedule => "schedule",
            Source::Continue => "continue",
            Source::Replay => "replay",
        }
    }

    /// Joe's own words are in it.
    fn is_joes(self) -> bool {
        matches!(self, Source::Typed | Source::Card | Source::Passed)
    }
}

/// One write to a chat's child.
struct Entry {
    seq: u64,
    /// What `send_message` was given.
    clean: String,
    /// The text on the stdin line: what the hook's prompt equals.
    wire: String,
    source: Source,
    /// Joe's part of the text, empty unless the source carries it.
    typed: String,
    /// A held message the mid-turn hook delivered into a running turn: it never reaches
    /// the hook as a prompt, so [`lookup`] lists it instead of matching it.
    delivered: bool,
    first_match: Option<Instant>,
    at: Instant,
}

/// A write on its way: what the entry point said it is.
struct Announced {
    /// Names this announcement for [`withdraw`], never reused.
    id: u64,
    written: String,
    source: Source,
    typed: String,
    at: Instant,
    /// Made by a send entry point that writes at once ([`announce_scoped`]), so its guard
    /// owns it: a held item's removal ([`withdraw_held`]) leaves it alone.
    scoped: bool,
    /// [`announce_passed`] put `typed` in the sub's `card_passed` for this announcement: a pass that is
    /// withdrawn unwritten takes it back out again.
    card_pushed: bool,
}

impl Announced {
    fn new(written: &str, source: Source, typed: String) -> Self {
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        Announced { id: NEXT_ID.fetch_add(1, Ordering::Relaxed), written: written.into(), source, typed, at: Instant::now(), scoped: false, card_pushed: false }
    }
}

#[derive(Default)]
struct Chat {
    ledger: VecDeque<Entry>,
    announced: VecDeque<Announced>,
    /// Text the main chat or the daemon put in this sub's held queue: not Joe's, even
    /// when his window syncs it back and sends it ([`disown`]). Kept as long as the chat
    /// lives: a held item can wait for hours, and a timer would hand it to Joe.
    not_joes: VecDeque<String>,
    /// The typed part of `passed` entries whose words reached the main chat as a card answer, not typing
    /// ([`typed_proof`] reads them as `card`). Capped like the ledger.
    card_passed: VecDeque<String>,
    /// Prompts a rate-limit resume rescheduled ([`note_replay`]).
    replays: VecDeque<(String, Instant)>,
    seq: u64,
}

#[derive(Default)]
struct Book {
    chats: HashMap<String, Chat>,
}

fn book() -> MutexGuard<'static, Book> {
    static BOOK: OnceLock<Mutex<Book>> = OnceLock::new();
    BOOK.get_or_init(Default::default).lock().unwrap_or_else(|p| p.into_inner())
}

impl Chat {
    /// `Some(id)` when `a` was added. The same words announced again (a held message
    /// announced when it was queued, then again when its window sends it) are still one
    /// write: the earlier announcement is refreshed in place and stays its owner's, so
    /// the later caller owns nothing and a refusal of its send withdraws nothing.
    fn push_announced(&mut self, a: Announced) -> Option<u64> {
        let joes = a.source.is_joes();
        self.announced.retain(|o| o.at.elapsed() < ttl(o.source));
        // Only Joe's: two equal writes of the daemon's own are two announcements, or the
        // second would find none and take Joe's pending one of the same words.
        if joes {
            if let Some(o) = self.announced.iter_mut().find(|o| o.written == a.written && o.source.is_joes()) {
                // One write keeps one `card_passed` entry: the earlier pass's goes, the refreshed one's
                // stays, so a later withdraw (which takes back one) leaves none behind.
                if o.card_pushed {
                    if let Some(i) = self.card_passed.iter().rposition(|t| *t == o.typed) {
                        self.card_passed.remove(i);
                    }
                }
                o.source = a.source;
                o.typed = a.typed;
                o.at = a.at;
                o.card_pushed = a.card_pushed;
                if o.scoped && !a.scoped {
                    // A held item now announces these words too: no send's guard may withdraw them.
                    o.scoped = false;
                    o.id = a.id;
                }
                return None;
            }
        }
        if self.announced.len() >= ANNOUNCED_MAX {
            self.announced.pop_front();
        }
        let id = a.id;
        self.announced.push_back(a);
        Some(id)
    }

    /// Takes back what [`announce_passed`] recorded for `a`, an announcement that is going away unwritten.
    fn unpass(&mut self, a: &Announced) {
        if a.card_pushed {
            if let Some(i) = self.card_passed.iter().rposition(|t| *t == a.typed) {
                self.card_passed.remove(i);
            }
        }
    }

    /// The announcement a write of `clean` consumes: the daemon's own (explicit) ones
    /// first, so the ambiguous case reads as program text, never as Joe.
    fn take_announced(&mut self, clean: &str, want_joes: bool) -> Option<Announced> {
        let at = self
            .announced
            .iter()
            .position(|a| a.written == clean && a.source.is_joes() == want_joes && a.at.elapsed() < ttl(a.source))?;
        self.announced.remove(at)
    }

    fn push_entry(&mut self, clean: &str, wire: &str, source: Source, typed: String, delivered: bool) -> u64 {
        self.seq += 1;
        if self.ledger.len() >= LEDGER_MAX {
            self.ledger.pop_front();
        }
        self.ledger.push_back(Entry {
            seq: self.seq,
            clean: clean.into(),
            wire: wire.into(),
            source,
            typed,
            delivered,
            first_match: None,
            at: Instant::now(),
        });
        self.seq
    }
}

fn ttl(source: Source) -> Duration {
    if source.is_joes() { TYPED_TTL } else { EXPLICIT_TTL }
}

/// Joe's words in `typed`, as `(words, source)`: a plain message, or the answer to a
/// question card, which reads as the sentences after its tag. `None` for nothing but a tag.
fn joes_part(typed: &str) -> Option<(String, Source)> {
    let (body, source) = crate::daemon::subchats::joe_log::classify(typed)?;
    // `classify` trims. A plain message keeps Joe's own bytes: the brain quotes them.
    if source == crate::daemon::subchats::joe_log::SOURCE_CARD {
        Some((body, Source::Card))
    } else {
        Some((typed.to_string(), Source::Typed))
    }
}

/// `text` less what the main chat or the daemon queued for `chat` ([`disown`]). A
/// window syncs a sub's whole held queue, so it re-adds, edits and sends those items
/// too, alone or joined with Joe's by blank lines. What is left is his.
fn without_not_joes(ch: &Chat, text: &str) -> String {
    let mut theirs: Vec<&str> = ch.not_joes.iter().map(|t| t.trim()).collect();
    if theirs.is_empty() {
        return text.to_string();
    }
    // A card answer follows the bundled text on the next line, with no blank one.
    let mut left = format!("\n\n{}\n\n", text.trim().replace("\n<auq-", "\n\n<auq-"));
    let mut found = false;
    // Longest first, so one that is a paragraph of another cannot leave the rest behind.
    theirs.sort_by_key(|t| std::cmp::Reverse(t.len()));
    for theirs in theirs {
        let part = format!("\n\n{theirs}\n\n");
        while left.contains(&part) {
            left = left.replace(&part, "\n\n");
            found = true;
        }
    }
    if found { left.trim().to_string() } else { text.to_string() }
}

/// Joe's message, exactly as it entered the daemon, is about to be written to `chat`
/// as `written`: `typed` is his part of it (all of it, unless words of the main chat's
/// or a mockup element's name surround his). Called only where his own words enter
/// (the send routes, the held queue's RPC), before the text is written or held.
pub(crate) fn announce(chat: &str, written: &str, typed: &str) {
    announce_inner(chat, written, typed, false);
}

/// The id of the announcement this call added, `None` when it added none (not Joe's
/// words, or the same words were already announced).
fn announce_inner(chat: &str, written: &str, typed: &str, scoped: bool) -> Option<u64> {
    let mut b = book();
    let ch = b.chats.entry(chat.to_string()).or_default();
    let typed = without_not_joes(ch, typed);
    let (words, source) = joes_part(&typed)?;
    let mut a = Announced::new(written, source, words);
    a.scoped = scoped;
    ch.push_announced(a)
}

/// A send entry point's announcement, withdrawn when the guard drops: a send that is
/// refused or fails after announcing (busy, no such chat, a failed write) must not leave
/// Joe's words waiting for up to 12 h, where a later write of the same text by the main
/// chat or the daemon would take them. A write consumes the announcement first, so the
/// drop after a successful send finds nothing; [`Announcement::keep`] is for the one
/// path that holds the text for a later write (the compaction hold).
#[must_use = "dropping the guard withdraws the announcement"]
pub(crate) struct Announcement {
    chat: String,
    id: Option<u64>,
}

impl Announcement {
    /// The text is written later, not now: the announcement stays, and from here it is
    /// like a held item's (its removal withdraws it, [`withdraw_held`]).
    pub(crate) fn keep(&mut self) {
        if let Some(id) = self.id.take() {
            if let Some(ch) = book().chats.get_mut(&self.chat) {
                if let Some(a) = ch.announced.iter_mut().find(|a| a.id == id) {
                    a.scoped = false;
                }
            }
        }
    }
}

impl Drop for Announcement {
    fn drop(&mut self) {
        if let Some(id) = self.id {
            withdraw(&self.chat, id);
        }
    }
}

/// [`announce`] for an entry point that writes the text right away.
pub(crate) fn announce_scoped(chat: &str, written: &str, typed: &str) -> Announcement {
    Announcement { chat: chat.to_string(), id: announce_inner(chat, written, typed, true) }
}

fn withdraw(chat: &str, id: u64) {
    let mut b = book();
    if let Some(ch) = b.chats.get_mut(chat) {
        if let Some(at) = ch.announced.iter().position(|a| a.id == id) {
            if let Some(gone) = ch.announced.remove(at) {
                ch.unpass(&gone);
            }
        }
        // An id nothing was ever written to (a send to an unknown chat announced first and was refused) would otherwise
        // stay in the book for the life of the daemon: no `forget` comes for a chat that never existed. A chat that
        // wrote keeps its entry, because its `seq` must not restart under a caller's `after_seq`.
        if ch.seq == 0 && ch.announced.is_empty() && ch.not_joes.is_empty() && ch.replays.is_empty() && ch.card_passed.is_empty() {
            b.chats.remove(chat);
        }
    }
}

/// The text of text-only `blocks` as the mid-turn delivery reads them
/// (`hooks_server::nudge`): joined by a newline, nothing else.
fn held_text(blocks: &[crate::types::chat::ContentBlock]) -> Option<String> {
    use crate::types::chat::ContentBlock;
    let texts: Option<Vec<&str>> = blocks
        .iter()
        .map(|b| match b {
            ContentBlock::Text { text } => Some(text.as_str()),
            ContentBlock::Image { .. } => None,
        })
        .collect();
    texts.map(|t| t.join("\n"))
}

/// [`announce`] for a message Joe's window holds. It waits for the chat's next step, so
/// it stays until a write takes it or the held item goes ([`withdraw_held`]).
pub(crate) fn announce_held(chat: &str, blocks: &[crate::types::chat::ContentBlock]) {
    if let Some(text) = held_text(blocks) {
        announce(chat, &text, &text);
    }
}

/// A held item was removed or rewritten: the words it announced are no longer waiting
/// to be sent, so a later write of them by anyone else does not become Joe's.
pub(crate) fn withdraw_held(chat: &str, blocks: &[crate::types::chat::ContentBlock]) {
    let Some(text) = held_text(blocks) else { return };
    if let Some(ch) = book().chats.get_mut(chat) {
        let mut kept = VecDeque::new();
        for a in std::mem::take(&mut ch.announced) {
            if a.scoped || !(a.source.is_joes() && a.written == text) {
                kept.push_back(a);
            } else {
                ch.unpass(&a);
            }
        }
        ch.announced = kept;
    }
}

/// The daemon is about to write `written` to `chat` and says what it is. Never Joe's.
pub(crate) fn announce_source(chat: &str, written: &str, source: Source) {
    debug_assert!(!source.is_joes(), "Joe's words are announced with `announce`, never by name");
    if source.is_joes() {
        return;
    }
    book().chats.entry(chat.to_string()).or_default().push_announced(Announced::new(written, source, String::new()));
}

/// `subchat send` is about to give `sub` the text `written`, which carries `joes`, the
/// message `main` received. His part is read from `main`'s own entry for it, so the
/// main chat's words around his never count, and a text no entry vouches for passes on
/// with no typed part.
///
/// Withdrawn when the guard drops, so a delivery that fails leaves nothing behind:
/// `keep()` once the text is delivered or held.
pub(crate) fn announce_passed(main: &str, sub: &str, written: &str, joes: &str) -> Announcement {
    let mut b = book();
    let (typed, by_card) = joes_words_of(b.chats.get(main), joes);
    let ch = b.chats.entry(sub.to_string()).or_default();
    let typed = without_not_joes(ch, &typed);
    let card_pushed = by_card && !typed.is_empty();
    if card_pushed {
        if ch.card_passed.len() >= LEDGER_MAX {
            ch.card_passed.pop_front();
        }
        ch.card_passed.push_back(typed.clone());
    }
    // No typed part still announces the pass: it is then a `passed` entry with nothing in it.
    let mut a = Announced::new(written, Source::Passed, typed);
    a.scoped = true;
    a.card_pushed = card_pushed;
    Announcement { chat: sub.to_string(), id: ch.push_announced(a) }
}

/// What of `text`, a message that reached `main`, Joe typed: its entry's typed part
/// (or, for text delivered into a running turn, the delivered pieces that make it up), and whether
/// that entry was a card answer rather than typing.
fn joes_words_of(main: Option<&Chat>, text: &str) -> (String, bool) {
    let Some(ch) = main else { return (String::new(), false) };
    if let Some(e) = ch.ledger.iter().rev().find(|e| !e.delivered && e.clean == text && e.source.is_joes()) {
        // A pass the main chat itself received from a card (a nested pass) is still a click.
        return (e.typed.clone(), e.source == Source::Card || (e.source == Source::Passed && ch.card_passed.contains(&e.typed)));
    }
    // Held messages delivered mid-turn read as Joe's latest message joined by blank lines.
    let delivered: Vec<&Entry> = ch.ledger.iter().rev().filter(|e| e.delivered).collect();
    for n in 1..=delivered.len().min(8) {
        let joined = delivered[..n].iter().rev().map(|e| e.typed.as_str()).collect::<Vec<_>>().join("\n\n");
        if joined == text {
            return (joined, delivered[..n].iter().any(|e| e.source == Source::Card));
        }
    }
    (String::new(), false)
}

/// The rate-limit resume rescheduled `prompt`, the exact text of `chat`'s refused turn
/// (`rate_limit.rs`): the schedule that fires it next reads `replay`. Named by where the
/// schedule came from, never by matching text, or a model's own schedule item of Joe's
/// earlier words would fire as his.
pub(crate) fn note_replay(chat: &str, prompt: &str) {
    let mut b = book();
    let ch = b.chats.entry(chat.to_string()).or_default();
    ch.replays.retain(|(p, at)| p != prompt && at.elapsed() < REPLAY_TTL);
    if ch.replays.len() >= LEDGER_MAX {
        ch.replays.pop_front();
    }
    ch.replays.push_back((prompt.into(), Instant::now()));
}

/// A scheduled prompt fires into `chat` as `written` (the schedule tag in front of
/// `prompt`). A prompt the rate-limit resume rescheduled ([`note_replay`]) reads
/// `replay` and carries the typed part of the ledger entry that holds it; anything else
/// is `schedule`. Never typed: Joe is not typing now.
pub(crate) fn announce_scheduled(chat: &str, written: &str, prompt: &str) {
    let mut b = book();
    let ch = b.chats.entry(chat.to_string()).or_default();
    ch.replays.retain(|(_, at)| at.elapsed() < REPLAY_TTL);
    let is_replay = ch.replays.iter().position(|(p, _)| p == prompt).map(|at| ch.replays.remove(at)).is_some();
    let original = ch.ledger.iter().rev().find(|e| !e.delivered && e.clean == prompt);
    let (source, typed) = match original {
        Some(e) if is_replay => (Source::Replay, e.typed.clone()),
        _ if is_replay => (Source::Replay, String::new()),
        _ => (Source::Schedule, String::new()),
    };
    ch.push_announced(Announced::new(written, source, typed));
}

/// `text` is going into the sub's held queue and is not Joe's (`tool::hold_plain`).
pub(crate) fn disown(sub: &str, text: &str) {
    let mut b = book();
    let ch = b.chats.entry(sub.to_string()).or_default();
    // No count cap: evicting a mark would hand text that is still queued to Joe.
    ch.not_joes.retain(|t| t != text);
    ch.not_joes.push_back(text.into());
    // Joe's words of the same text that are already announced were announced before the
    // mark existed: they must not be spent on the main chat's item (a mid-turn delivery).
    // Not a `Passed` one: `subchat send` announces the pass and then holds the same text
    // here, and that pass is the one announcement that text is meant to keep.
    ch.announced.retain(|a| !(matches!(a.source, Source::Typed | Source::Card) && a.written == text));
}

/// Held messages about to be written as the one turn `joined`: the announcements of
/// each piece carry into the joined text. Withdrawn when the guard drops, so a write that
/// never happens leaves no announcement of the joined text waiting.
pub(crate) fn on_joined(chat: &str, texts: &[String], joined: &str) -> Announcement {
    let mut b = book();
    let Some(ch) = b.chats.get_mut(chat) else { return Announcement { chat: chat.to_string(), id: None } };
    let taken: Vec<Announced> = texts.iter().filter_map(|t| ch.take_announced(t, true)).collect();
    if taken.is_empty() {
        return Announcement { chat: chat.to_string(), id: None };
    }
    let source = if taken.iter().any(|a| a.source == Source::Card) { Source::Card } else { Source::Typed };
    let typed = taken.iter().map(|a| a.typed.as_str()).collect::<Vec<_>>().join("\n\n");
    let mut a = Announced::new(joined, source, typed);
    a.scoped = true;
    Announcement { chat: chat.to_string(), id: ch.push_announced(a) }
}

/// Held messages the mid-turn hook delivered into a running turn. They reach the model
/// as `PostToolBatch` context, never as a prompt, so each becomes a delivered entry the
/// route lists. Unannounced text is not recorded: it was not Joe's.
pub(crate) fn on_delivered(chat: &str, texts: &[String]) {
    let mut b = book();
    let Some(ch) = b.chats.get_mut(chat) else { return };
    for text in texts {
        if let Some(a) = ch.take_announced(text, true) {
            ch.push_entry(text, text, a.source, a.typed, true);
        }
    }
}

/// A write to `chat`'s child, about to be made: `clean` is what `send_message` was
/// given, `wire` the text of the stdin line. Called BEFORE the write, because the CLI
/// fires its hook as soon as it reads the line.
pub(crate) fn stamp_guarded(chat: &str, clean: &str, wire: &str, is_meta: bool, author: Option<&str>) -> Stamped {
    let mut b = book();
    let ch = b.chats.entry(chat.to_string()).or_default();
    // Joe's expired announcements would otherwise sit in the book until the next push.
    ch.announced.retain(|a| a.at.elapsed() < ttl(a.source));
    let (source, typed, taken) = if let Some(a) = ch.take_announced(clean, false) {
        (a.source, a.typed.clone(), Some(a))
    } else if author.is_some() {
        (Source::Relay, String::new(), None)
    } else if is_meta {
        (Source::Daemon, String::new(), None)
    } else if let Some(a) = ch.take_announced(clean, true) {
        (a.source, a.typed.clone(), Some(a))
    } else {
        (Source::Daemon, String::new(), None)
    };
    let seq = ch.push_entry(clean, wire, source, typed, false);
    Stamped { chat: chat.to_string(), seq, taken, armed: true }
}

/// [`stamp_guarded`] for a line that is certain to be written.
#[cfg(test)]
pub(crate) fn stamp(chat: &str, clean: &str, wire: &str, is_meta: bool, author: Option<&str>) {
    stamp_guarded(chat, clean, wire, is_meta, author).confirm();
}

/// What [`stamp_guarded`] did, undone when it drops unless [`Stamped::confirm`] ran: a
/// write that failed (or was cancelled mid-write) never reached the CLI, so no hook will
/// ask about its entry. The entry goes, and the announcement it took is put back, so
/// Joe's words are still announced for whoever sends them again (a held message, a
/// caller that retries) and a dead entry cannot claim a later write of the same text.
#[must_use = "dropping an unconfirmed stamp undoes it"]
pub(crate) struct Stamped {
    chat: String,
    seq: u64,
    taken: Option<Announced>,
    armed: bool,
}

impl Stamped {
    /// The line was written and flushed.
    pub(crate) fn confirm(mut self) {
        self.armed = false;
    }
}

impl Drop for Stamped {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut b = book();
        let Some(ch) = b.chats.get_mut(&self.chat) else { return };
        ch.ledger.retain(|e| e.seq != self.seq);
        if let Some(a) = self.taken.take() {
            // Not over an equal announcement made while the write was in flight, and
            // never past the cap.
            let joes = a.source.is_joes();
            if let Some(o) = ch.announced.iter_mut().find(|o| o.written == a.written && o.source.is_joes() == joes) {
                // As `push_announced` does: a held item's announcement is never left to a send's guard.
                if o.scoped && !a.scoped {
                    o.scoped = false;
                    o.id = a.id;
                }
            } else if ch.announced.len() < ANNOUNCED_MAX {
                ch.announced.push_front(a);
            }
        }
    }
}

/// A command the daemon wrote verbatim (`/compact`): program text, whatever it says.
pub(crate) fn stamp_bare(chat: &str, text: &str) -> Stamped {
    let seq = book().chats.entry(chat.to_string()).or_default().push_entry(text, text, Source::Daemon, String::new(), false);
    Stamped { chat: chat.to_string(), seq, taken: None, armed: true }
}

/// Joe's typed words of the writes still in `chat`'s ledger, oldest first (the session review marks which transcript
/// messages are his by them). Read only: it matches nothing and marks nothing. A restart empties the ledger, so a
/// chat Joe has not written to since reads as having none, which is the closed side for the review.
pub(crate) fn joes_words(chat: &str) -> Vec<String> {
    let b = book();
    let Some(ch) = b.chats.get(chat) else { return Vec::new() };
    ch.ledger.iter().filter(|e| e.source.is_joes() && !e.typed.trim().is_empty()).map(|e| e.typed.clone()).collect()
}

/// A quote shorter than this proves nothing: a one-letter quote sits inside any message.
pub(crate) const MIN_QUOTE_CHARS: usize = 4;

/// What the ledger says about a quote.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct TypedProof {
    pub typed: bool,
    /// The source of the entry that holds the quote: `typed` or `passed` when `typed`, `card` when
    /// the words are only in a card answer (a click, not typing), `none` when no entry has them.
    pub source: &'static str,
    /// The matching entry's `seq`, 0 for none.
    pub seq: u64,
}

/// Did Joe type `quote` in `chat`? True only when the quote is a stretch of the typed part of a
/// `typed` or `passed` entry still in the ledger (a plain message, a held message delivered mid-turn,
/// or Joe's words a main chat passed to a sub). Everything is read from the ledger's own entries, which
/// only the daemon's entry points write: nothing the caller sends but the quote itself is used. A card
/// answer, a relay, a brief, a replay or the daemon's own text never makes it true. The ledger is
/// in memory and keeps the last 50 writes, so a restarted daemon or an older message reads `false`:
/// the closed side for the caller. Read only, like [`lookup`]. The match is a plain substring (after
/// whitespace is normalised), not a whole line: a quote that sits inside a longer negation ("do not push to
/// master") also proves "push to master", so a caller that needs the meaning must quote whole sentences.
pub(crate) fn typed_proof(chat: &str, quote: &str) -> TypedProof {
    let none = TypedProof { typed: false, source: "none", seq: 0 };
    let wanted = norm(quote);
    if wanted.chars().count() < MIN_QUOTE_CHARS {
        return none;
    }
    let b = book();
    let Some(ch) = b.chats.get(chat) else { return none };
    let mut card_seq = None;
    for e in ch.ledger.iter().rev() {
        if !e.source.is_joes() || !norm(&e.typed).contains(&wanted) {
            continue;
        }
        // A main chat can forward a card click to a sub; the sub's `passed` entry holds the same words.
        if e.source == Source::Card || (e.source == Source::Passed && ch.card_passed.contains(&e.typed)) {
            card_seq.get_or_insert(e.seq);
        } else {
            return TypedProof { typed: true, source: e.source.as_str(), seq: e.seq };
        }
    }
    match card_seq {
        Some(seq) => TypedProof { typed: false, source: Source::Card.as_str(), seq },
        None => none,
    }
}

/// The chat ended.
pub(crate) fn forget(chat: &str) {
    book().chats.remove(chat);
}

/// What the route answers.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Verdict {
    pub source: &'static str,
    pub typed: String,
    pub seq: u64,
    /// Held messages of Joe's delivered mid-turn with a `seq` past the caller's `after_seq`:
    /// `(seq, words)`. Listing never marks anything: the caller remembers the highest `seq`
    /// it has taken in, so a caller that is not the hook (a model that curls its own
    /// `CC_PROVENANCE_URL`), or a hook that timed out, costs the real hook nothing.
    pub delivered: Vec<(u64, String)>,
}

/// Normalised for a compare only: a trailing newline or CRLF must not turn Joe's words
/// into program text. The typed part never comes from the prompt, only from the entry.
fn norm(s: &str) -> String {
    s.replace("\r\n", "\n").trim().to_string()
}

/// Looks `prompt`, the text the CLI's hook saw, up in `chat`'s ledger. Unknown (the
/// chat, or the text) answers `unknown` with no typed part: program text.
pub(crate) fn lookup(chat: &str, prompt: &str) -> Verdict {
    lookup_after(chat, prompt, 0)
}

/// [`lookup`] that lists only delivered entries past `after_seq`.
pub(crate) fn lookup_after(chat: &str, prompt: &str, after_seq: u64) -> Verdict {
    lookup_inner(chat, prompt, after_seq, Instant::now())
}

#[cfg(test)]
fn lookup_at(chat: &str, prompt: &str, now: Instant) -> Verdict {
    lookup_inner(chat, prompt, 0, now)
}

fn lookup_inner(chat: &str, prompt: &str, after_seq: u64, now: Instant) -> Verdict {
    let mut b = book();
    let Some(ch) = b.chats.get_mut(chat) else {
        return Verdict { source: "unknown", typed: String::new(), seq: 0, delivered: Vec::new() };
    };
    // Read only: nothing here changes what the next caller sees.
    let delivered: Vec<(u64, String)> = ch.ledger.iter().filter(|e| e.delivered && e.seq > after_seq).map(|e| (e.seq, e.typed.clone())).collect();
    let wanted = norm(prompt);
    let same = |e: &Entry| !e.delivered && (e.wire == prompt || norm(&e.wire) == wanted);
    // The oldest write not yet matched is the next prompt the CLI reads; a matched one
    // answers again only for a moment (several hooks ask about one prompt).
    let at = ch
        .ledger
        .iter()
        .position(|e| same(e) && e.first_match.is_none() && now.saturating_duration_since(e.at) < UNREAD_TTL)
        .or_else(|| ch.ledger.iter().rposition(|e| same(e) && e.first_match.is_some_and(|t| now.saturating_duration_since(t) < REASK_GRACE)));
    let Some(at) = at else {
        return Verdict { source: "unknown", typed: String::new(), seq: 0, delivered };
    };
    let e = &mut ch.ledger[at];
    e.first_match.get_or_insert(now);
    Verdict { source: e.source.as_str(), typed: e.typed.clone(), seq: e.seq, delivered }
}

#[cfg(test)]
#[path = "provenance_tests.rs"]
mod tests;
