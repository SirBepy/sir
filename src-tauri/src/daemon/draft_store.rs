//! Cross-surface draft store: composer text, AUQ partial answers, and the
//! held-message queue, fetched on demand per session
//! (`daemon::methods::drafts`). `Instance.held_count` is the cheap sibling
//! signal that DOES ride `instances_changed` - see that field's doc.

//! Composer and AUQ drafts stay in memory: every surface keeps its own
//! localStorage copy of those, which survives a daemon restart on its own.
//! The held queue is also written to `held-messages.json` (see
//! [`DraftStore::restore_from`]): the daemon sends a hidden sub's queued message
//! itself when no page does (`subchats::window_held`), so a message only its
//! queue held was lost at a restart, and a page reconciling against an empty
//! list after one dropped its own copy as "sent elsewhere".

use crate::daemon::subchats::jsonfile;
use crate::types::ContentBlock;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Hard cap on tracked sessions. Bounds memory regardless of how a session
/// ends (a crash or force-kill never fires a cleanup hook, so tying eviction
/// to session-end would be unreliable). Generous for a single-user daemon;
/// the least-recently-touched entry is dropped to make room for a new one.
const MAX_SESSIONS: usize = 200;

#[derive(Clone, Serialize, Default)]
pub struct ComposerDraft {
    pub text: String,
    pub updated_at: String,
}

#[derive(Clone, Serialize)]
pub struct AuqDraft {
    pub prompt_id: String,
    pub payload: Value,
    pub updated_at: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct HeldDraftItem {
    pub id: u64,
    #[serde(default)]
    pub blocks: Vec<ContentBlock>,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Serialize, Default)]
pub struct SessionDrafts {
    pub composer: Option<ComposerDraft>,
    pub auq: Option<AuqDraft>,
    pub held: Vec<HeldDraftItem>,
    pub held_updated_at: Option<String>,
}

/// Per-session cap on remembered nudge-served ids; a clear only ever needs
/// the recent ones, since the client asks about items it queued moments ago.
const MAX_INJECTED_IDS: usize = 32;

/// Per-session cap on remembered claimed ids, for the same reason.
const MAX_CLAIMED_IDS: usize = 32;

/// First held id a session hands out in this daemon run. Ids are only unique per
/// session, and a chat with nothing saved starts its count afresh, so counting from 1 after a restart
/// would give a page that slept through it an older item whose id now names a
/// newer one. The boot time in milliseconds moves every run past every id of the
/// run before (a run hands out far fewer ids than the milliseconds it takes to
/// restart). The page's own local ids start above any of these (`LOCAL_ID_BASE`).
fn first_held_id() -> u64 {
    static BOOT: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *BOOT.get_or_init(|| u64::try_from(chrono::Utc::now().timestamp_millis()).unwrap_or(1).max(1))
}

struct Entry {
    drafts: SessionDrafts,
    next_held_id: u64,
    touched_seq: u64,
    injected: Vec<u64>,
    /// Ids a claim (`clear_held_ids`) took, with who claimed them, newest last.
    claimed: Vec<(u64, String)>,
    /// The last text a send delivered for this session and when (trimmed).
    last_sent: Option<(String, Instant)>,
}

/// How long after a send a write of that same text is treated as the typed-text
/// write that raced it. Short on purpose: the same words typed again later are
/// a new draft, and only requests sent within the same moment get reordered.
const SENT_ECHO_WINDOW: Duration = Duration::from_secs(30);

pub struct DraftStore {
    inner: Mutex<HashMap<String, Entry>>,
    /// Monotonic counter (not wall-clock) so LRU ordering is deterministic
    /// under test and immune to clock-resolution ties.
    seq: AtomicU64,
    /// Where the held queues are written. Unset until [`Self::restore_from`]
    /// runs at boot, so tests and the app side never write a file.
    file: OnceLock<PathBuf>,
    /// Snapshot-and-write runs under this, so an older snapshot never lands
    /// after a newer one. Taken before `inner`, never while holding it.
    write_order: Mutex<()>,
}

/// One chat's held queue as `held-messages.json` keeps it. Every field is
/// optional, so a file from an older or newer build still reads.
#[derive(Serialize, Deserialize, Default)]
struct HeldRecord {
    #[serde(default)]
    held: Vec<HeldDraftItem>,
    #[serde(default)]
    held_updated_at: Option<String>,
    #[serde(default)]
    next_held_id: u64,
    #[serde(default)]
    injected: Vec<u64>,
    #[serde(default)]
    claimed: Vec<(u64, String)>,
}

/// `held-messages<instance>.json` under the daemon's data folder.
pub fn held_messages_path(app_data: &Path) -> PathBuf {
    let suffix = crate::daemon::instance::instance_suffix();
    app_data.join(format!("held-messages{suffix}.json"))
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

impl DraftStore {
    pub fn new() -> Self {
        Self { inner: Mutex::new(HashMap::new()), seq: AtomicU64::new(0), file: OnceLock::new(), write_order: Mutex::new(()) }
    }

    /// Boot step: reads back the held queues a previous daemon left in `path`,
    /// ahead of anything queued since, and writes every held change to it from
    /// here on. A chat entry that does not decode costs only itself, and the
    /// whole text is kept as `<name>.bad` first. A file that exists but cannot be
    /// read now (locked), or whose copy cannot be kept, turns saving off for
    /// this run: writing would replace queues that were never read. True when
    /// saving is on.
    pub fn restore_from(&self, path: &Path) -> bool {
        if self.file.get().is_some() {
            return false;
        }
        let records = match Self::read_records(path) {
            Ok(r) => r,
            Err(e) => {
                log::error!("draft_store: {} could not be read ({e}); held messages are not saved this run", path.display());
                return false;
            }
        };
        {
            let mut map = self.inner.lock().unwrap();
            for (sid, rec) in records {
                if rec.held.is_empty() && rec.injected.is_empty() && rec.claimed.is_empty() {
                    continue;
                }
                let e = self.touch(&mut map, &sid);
                // The file's items are from the run before, so they go first.
                let mut held = rec.held;
                held.append(&mut e.drafts.held);
                e.drafts.held = held;
                if e.drafts.held_updated_at.is_none() {
                    e.drafts.held_updated_at = rec.held_updated_at;
                }
                e.next_held_id = e.next_held_id.max(rec.next_held_id);
                let mut injected = rec.injected;
                injected.append(&mut e.injected);
                e.injected = injected;
                cap_front(&mut e.injected, MAX_INJECTED_IDS);
                let mut claimed = rec.claimed;
                claimed.append(&mut e.claimed);
                e.claimed = claimed;
                cap_front(&mut e.claimed, MAX_CLAIMED_IDS);
            }
        }
        // Set only once the old queues are in: a write before this point would
        // replace the file with only what was queued since.
        let _ = self.file.set(path.to_path_buf());
        self.persist();
        true
    }

    fn read_records(path: &Path) -> std::io::Result<Vec<(String, HeldRecord)>> {
        let Some((raw, value)) = jsonfile::read_json_guarded(path)? else { return Ok(Vec::new()) };
        let Value::Object(entries) = value else {
            jsonfile::keep_bad_copy(path, &raw, "it is not an object of chats")?;
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(entries.len());
        let mut unreadable = 0;
        for (sid, entry) in entries {
            match serde_json::from_value::<HeldRecord>(entry) {
                Ok(rec) => out.push((sid, rec)),
                Err(_) => unreadable += 1,
            }
        }
        if unreadable > 0 {
            jsonfile::keep_bad_copy(path, &raw, &format!("{unreadable} of its chats did not decode"))?;
        }
        Ok(out)
    }

    /// Writes every chat's held queue to the file [`Self::restore_from`] set, one
    /// small write per held change (an add, an edit push, a removal, a claim, an
    /// inject). A no-op before that. Failures are logged: a held message must not
    /// fail to queue because the data folder is read-only.
    fn persist(&self) {
        let Some(path) = self.file.get() else { return };
        let _order = self.write_order.lock().unwrap_or_else(|e| e.into_inner());
        let records: BTreeMap<String, HeldRecord> = {
            let map = self.inner.lock().unwrap();
            map.iter()
                .filter(|(_, e)| !e.drafts.held.is_empty() || !e.injected.is_empty() || !e.claimed.is_empty())
                .map(|(sid, e)| {
                    (sid.clone(), HeldRecord {
                        held: e.drafts.held.clone(),
                        held_updated_at: e.drafts.held_updated_at.clone(),
                        next_held_id: e.next_held_id,
                        injected: e.injected.clone(),
                        claimed: e.claimed.clone(),
                    })
                })
                .collect()
        };
        if let Err(e) = jsonfile::write_json(path, &records) {
            log::warn!("draft_store: could not write held messages to {}: {e}", path.display());
        }
    }

    /// Every chat with a queued message and the ids queued, for the boot step
    /// that gives each a sender again (`subchats::window_held::rewatch_at_boot`).
    pub fn held_ids(&self) -> Vec<(String, Vec<u64>)> {
        let map = self.inner.lock().unwrap();
        map.iter()
            .filter(|(_, e)| !e.drafts.held.is_empty())
            .map(|(sid, e)| (sid.clone(), e.drafts.held.iter().map(|i| i.id).collect()))
            .collect()
    }

    /// Get-or-create `session_id`'s entry, evicting the least-recently-
    /// touched one first if already at [`MAX_SESSIONS`]. Every write path
    /// goes through this so activity always refreshes LRU position. An entry
    /// that holds a queued message or the ids a page still asks about is never
    /// the victim: the next [`Self::persist`] would drop it from the file too, and
    /// the message would be lost at a restart. With only such entries left the
    /// map grows past the cap instead, bounded by what is really queued.
    fn touch<'a>(&self, map: &'a mut HashMap<String, Entry>, session_id: &str) -> &'a mut Entry {
        if !map.contains_key(session_id) && map.len() >= MAX_SESSIONS {
            let victim = map
                .iter()
                .filter(|(_, e)| e.drafts.held.is_empty() && e.injected.is_empty() && e.claimed.is_empty())
                .min_by_key(|(_, e)| e.touched_seq)
                .map(|(k, _)| k.clone());
            if let Some(victim) = victim {
                map.remove(&victim);
            }
        }
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let entry = map.entry(session_id.to_string()).or_insert_with(|| {
            Entry { drafts: SessionDrafts::default(), next_held_id: first_held_id(), touched_seq: seq, injected: Vec::new(), claimed: Vec::new(), last_sent: None }
        });
        entry.touched_seq = seq;
        entry
    }

    /// Full snapshot for one session - the single round trip a freshly-opened
    /// surface needs to reconcile without trusting the lossy broadcast. A
    /// pure read never creates or evicts an entry.
    pub fn get(&self, session_id: &str) -> SessionDrafts {
        self.inner.lock().unwrap().get(session_id).map(|e| e.drafts.clone()).unwrap_or_default()
    }

    pub fn set_composer(&self, session_id: &str, text: String) -> String {
        self.set_composer_at(session_id, text, Instant::now())
    }

    /// A write of the text a send just delivered is dropped for [`SENT_ECHO_WINDOW`]:
    /// the phone's typed-text write and its send travel as separate requests with
    /// no ordering, so the write can land after the send and would otherwise
    /// make the sent text the newest draft again. The caller still gets a
    /// timestamp, so its own baseline moves on as if the write had landed.
    fn set_composer_at(&self, session_id: &str, text: String, at: Instant) -> String {
        let now = now_iso();
        let mut map = self.inner.lock().unwrap();
        let entry = self.touch(&mut map, session_id);
        let echo = entry.last_sent.as_ref().is_some_and(|(sent, when)| {
            at.saturating_duration_since(*when) < SENT_ECHO_WINDOW && sent == text.trim()
        });
        if !echo {
            entry.drafts.composer = Some(ComposerDraft { text, updated_at: now.clone() });
            // A different draft landed: the send's racing write is behind us, so
            // the same words typed next are a new message, not that write.
            entry.last_sent = None;
        }
        now
    }

    /// Records an empty-text TOMBSTONE rather than dropping the draft: a
    /// `None` composer is indistinguishable from "never had one", so another
    /// surface's reconcile has no timestamp to compare and silently keeps
    /// showing text this device already sent.
    pub fn clear_composer(&self, session_id: &str) -> String {
        let now = now_iso();
        let mut map = self.inner.lock().unwrap();
        if let Some(e) = map.get_mut(session_id) {
            e.drafts.composer = Some(ComposerDraft { text: String::new(), updated_at: now.clone() });
        }
        now
    }

    /// A send's own clear: tombstones the composer draft only when it still
    /// holds the text that was just sent (compared trimmed, the way the phone
    /// trims what it sends). A draft the user has since changed on any surface
    /// is a different, unsent message and stays. Also remembers the text so a
    /// typed-text write that lands after the send is ignored (`set_composer_at`).
    pub fn note_sent(&self, session_id: &str, sent: &str) -> bool {
        let sent = sent.trim();
        if sent.is_empty() {
            return false;
        }
        let mut map = self.inner.lock().unwrap();
        let e = self.touch(&mut map, session_id);
        Self::retire_draft(e, sent)
    }

    /// Shared by a delivered send and a send staged into the held queue: both
    /// consume the composer text, and the page's own clear is the request that
    /// can be lost.
    fn retire_draft(e: &mut Entry, sent: &str) -> bool {
        e.last_sent = Some((sent.to_string(), Instant::now()));
        let same = e.drafts.composer.as_ref().is_some_and(|c| c.text.trim() == sent);
        if same {
            e.drafts.composer = Some(ComposerDraft { text: String::new(), updated_at: now_iso() });
        }
        same
    }

    pub fn set_auq(&self, session_id: &str, prompt_id: String, payload: Value) -> String {
        let now = now_iso();
        let mut map = self.inner.lock().unwrap();
        self.touch(&mut map, session_id).drafts.auq = Some(AuqDraft { prompt_id, payload, updated_at: now.clone() });
        now
    }

    /// Clears the AUQ draft only if `prompt_id` matches what's stored - a
    /// stale clear from a superseded prompt's UI must not wipe a newer
    /// prompt's in-progress draft. Returns whether it actually cleared.
    pub fn clear_auq(&self, session_id: &str, prompt_id: &str) -> bool {
        let mut map = self.inner.lock().unwrap();
        let Some(e) = map.get_mut(session_id) else { return false };
        if e.drafts.auq.as_ref().map(|a| a.prompt_id.as_str()) != Some(prompt_id) {
            return false;
        }
        e.drafts.auq = None;
        true
    }

    pub fn add_held(&self, session_id: &str, blocks: Vec<ContentBlock>) -> (u64, String) {
        let now = now_iso();
        let mut map = self.inner.lock().unwrap();
        let e = self.touch(&mut map, session_id);
        // A message sent while the chat is mid-turn is staged here instead of
        // delivered: the composer draft it came from retires the same way.
        let staged: Vec<&str> = blocks.iter().filter_map(|b| match b {
            ContentBlock::Text { text } => Some(text.as_str()),
            _ => None,
        }).collect();
        let staged = staged.join("\n");
        if !staged.trim().is_empty() {
            Self::retire_draft(e, staged.trim());
        }
        let id = e.next_held_id;
        e.next_held_id += 1;
        e.drafts.held.push(HeldDraftItem { id, blocks, updated_at: now.clone() });
        e.drafts.held_updated_at = Some(now.clone());
        drop(map);
        self.persist();
        (id, now)
    }

    pub fn update_held(&self, session_id: &str, id: u64, blocks: Vec<ContentBlock>) -> Option<String> {
        let now = now_iso();
        {
            let mut map = self.inner.lock().unwrap();
            let e = map.get_mut(session_id)?;
            let item = e.drafts.held.iter_mut().find(|i| i.id == id)?;
            item.blocks = blocks;
            item.updated_at = now.clone();
            e.drafts.held_updated_at = Some(now.clone());
        }
        self.persist();
        Some(now)
    }

    pub fn remove_held(&self, session_id: &str, id: u64) -> Option<String> {
        let now = now_iso();
        {
            let mut map = self.inner.lock().unwrap();
            let e = map.get_mut(session_id)?;
            let before = e.drafts.held.len();
            e.drafts.held.retain(|i| i.id != id);
            if e.drafts.held.len() == before {
                return None;
            }
            e.drafts.held_updated_at = Some(now.clone());
        }
        self.persist();
        Some(now)
    }

    /// Puts back an item [`Self::remove_held`] took for a send that did not happen,
    /// under the id it had: a page still holding that id must find it here, or it
    /// reads it as sent and drops its own copy while this one waits.
    pub fn restore_held(&self, session_id: &str, item: HeldDraftItem) {
        {
            let mut map = self.inner.lock().unwrap();
            let e = self.touch(&mut map, session_id);
            let at = e.drafts.held.iter().position(|i| i.id > item.id).unwrap_or(e.drafts.held.len());
            e.drafts.held.insert(at, item);
            e.drafts.held_updated_at = Some(now_iso());
        }
        self.persist();
    }

    /// Empties the queue and returns the timestamp plus the ids it actually
    /// removed. A caller that is about to send those messages itself needs the
    /// ids: an item the mid-turn inject (`hooks_server::nudge`) already took is
    /// absent here, and sending it again would deliver it twice.
    pub fn clear_held(&self, session_id: &str) -> (String, Vec<u64>) {
        let (now, removed, _) = self.clear_held_ids(session_id, None, None);
        (now, removed)
    }

    /// A claim. With `ids`, only those items leave the queue: what another surface
    /// or the daemon's own tools queued, and the claiming page does not hold, stays
    /// for whoever owns it. Without them the whole queue goes (a client that does
    /// not name its items). Returns the timestamp, the ids removed, and the `ids`
    /// that were claimed earlier by a DIFFERENT `claimer`: the same message is
    /// being sent from there, so the caller must not send its copy. A claim the
    /// same claimer made before is no such answer, or it would drop its own send.
    pub fn clear_held_ids(&self, session_id: &str, ids: Option<&[u64]>, claimer: Option<&str>) -> (String, Vec<u64>, Vec<u64>) {
        let now = now_iso();
        let mut map = self.inner.lock().unwrap();
        let mut removed = Vec::new();
        let mut taken = Vec::new();
        if let Some(e) = map.get_mut(session_id) {
            match ids {
                None => removed = e.drafts.held.drain(..).map(|i| i.id).collect(),
                Some(ids) => {
                    e.drafts.held.retain(|i| {
                        let ours = ids.contains(&i.id);
                        if ours {
                            removed.push(i.id);
                        }
                        !ours
                    });
                    taken = ids
                        .iter()
                        .copied()
                        .filter(|id| !removed.contains(id) && e.claimed.iter().any(|(c, by)| c == id && Some(by.as_str()) != claimer))
                        .collect();
                }
            }
            e.drafts.held_updated_at = Some(now.clone());
            if !removed.is_empty() {
                if let Some(by) = claimer {
                    e.claimed.extend(removed.iter().map(|id| (*id, by.to_string())));
                    cap_front(&mut e.claimed, MAX_CLAIMED_IDS);
                }
            }
        }
        drop(map);
        if !removed.is_empty() {
            self.persist();
        }
        (now, removed, taken)
    }

    /// Remembers ids the mid-turn nudge removed and served, newest last, capped
    /// at [`MAX_INJECTED_IDS`]. `clear_held`'s `removed_ids` cannot say this:
    /// a client that sees an id missing from it cannot tell "already injected"
    /// from "this daemon never held it" (one whose file was unreadable, or a
    /// removal by another page).
    pub fn record_injected(&self, session_id: &str, ids: &[u64]) {
        {
            let mut map = self.inner.lock().unwrap();
            let e = self.touch(&mut map, session_id);
            e.injected.extend_from_slice(ids);
            cap_front(&mut e.injected, MAX_INJECTED_IDS);
        }
        self.persist();
    }

    pub fn injected_ids(&self, session_id: &str) -> Vec<u64> {
        self.inner.lock().unwrap().get(session_id).map(|e| e.injected.clone()).unwrap_or_default()
    }

    pub fn held_count(&self, session_id: &str) -> usize {
        self.inner.lock().unwrap().get(session_id).map(|e| e.drafts.held.len()).unwrap_or(0)
    }

    /// Hands `from`'s held queue to `to` (a respawn successor), appended after
    /// anything `to` already holds. Items get fresh ids from `to`'s counter,
    /// since ids are only unique per session. Every surface reconciles its
    /// held set from this store on attach, so a queue left under the old id
    /// is wiped from the successor's chip the moment the pane follows it.
    /// Returns how many items moved.
    pub fn move_held(&self, from: &str, to: &str) -> usize {
        if from == to {
            return 0;
        }
        let mut map = self.inner.lock().unwrap();
        let Some(src) = map.get_mut(from) else { return 0 };
        if src.drafts.held.is_empty() {
            return 0;
        }
        let now = now_iso();
        let items = std::mem::take(&mut src.drafts.held);
        src.drafts.held_updated_at = Some(now.clone());
        let moved = items.len();
        let dst = self.touch(&mut map, to);
        for item in items {
            let id = dst.next_held_id;
            dst.next_held_id += 1;
            dst.drafts.held.push(HeldDraftItem { id, blocks: item.blocks, updated_at: now.clone() });
        }
        dst.drafts.held_updated_at = Some(now);
        drop(map);
        self.persist();
        moved
    }
}

/// Keeps the newest `cap` entries of a newest-last list.
fn cap_front<T>(list: &mut Vec<T>, cap: usize) {
    if list.len() > cap {
        let excess = list.len() - cap;
        list.drain(..excess);
    }
}

impl Default for DraftStore {
    fn default() -> Self { Self::new() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_composer_draft() {
        let s = DraftStore::new();
        let t = s.set_composer("a", "hi".into());
        assert_eq!(s.get("a").composer.unwrap().text, "hi");
        assert!(!t.is_empty());
    }

    #[test]
    fn a_send_clears_only_the_draft_that_holds_the_sent_text() {
        let s = DraftStore::new();
        s.set_composer("a", "  hello there\n".into());
        assert!(!s.note_sent("a", "something else"), "a different draft is a new message");
        assert_eq!(s.get("a").composer.unwrap().text, "  hello there\n");
        assert!(s.note_sent("a", "hello there"));
        let c = s.get("a").composer.unwrap();
        assert_eq!(c.text, "", "the tombstone keeps its timestamp so another surface's reconcile sees it");
        assert!(!s.note_sent("a", ""), "an empty send matches nothing");
        assert!(!s.note_sent("ghost", "hello there"));
        assert!(s.get("ghost").composer.is_none(), "no draft is invented");
    }

    #[test]
    fn a_typed_text_write_that_lands_after_its_send_is_ignored() {
        let s = DraftStore::new();
        // The phone's write and its send travel as separate requests: the send
        // is processed first, the write arrives second.
        assert!(!s.note_sent("a", "ship it"));
        s.set_composer("a", "ship it ".into());
        assert!(s.get("a").composer.is_none(), "the sent text must not become the newest draft");
        s.set_composer("a", "something new".into());
        assert_eq!(s.get("a").composer.unwrap().text, "something new", "a different draft is kept");
        // ...and once it landed, retyping the sent words is a new draft, not the echo.
        s.set_composer("a", "ship it".into());
        assert_eq!(s.get("a").composer.unwrap().text, "ship it");
    }

    #[test]
    fn staging_a_message_into_the_held_queue_retires_the_draft_it_came_from() {
        let s = DraftStore::new();
        s.set_composer("a", "run the tests".into());
        s.add_held("a", text("run the tests"));
        assert_eq!(s.get("a").composer.unwrap().text, "", "a staged message is no longer a draft");
        s.set_composer("a", "run the tests".into());
        assert!(s.get("a").composer.unwrap().text.is_empty(), "the typed-text write that lands after it is dropped");
        s.set_composer("b", "keep me".into());
        s.add_held("b", text("something else"));
        assert_eq!(s.get("b").composer.unwrap().text, "keep me", "a different draft stays");
    }

    #[test]
    fn the_same_words_typed_again_later_are_a_new_draft() {
        let s = DraftStore::new();
        s.note_sent("a", "continue");
        let later = Instant::now() + SENT_ECHO_WINDOW + Duration::from_secs(1);
        s.set_composer_at("a", "continue".into(), later);
        assert_eq!(s.get("a").composer.unwrap().text, "continue");
    }

    #[test]
    fn writing_one_kind_leaves_others_intact() {
        let s = DraftStore::new();
        s.set_composer("a", "text".into());
        s.set_auq("a", "p1".into(), serde_json::json!({"x": 1}));
        s.add_held("a", vec![]);
        let d = s.get("a");
        assert_eq!(d.composer.unwrap().text, "text");
        assert_eq!(d.auq.unwrap().prompt_id, "p1");
        assert_eq!(d.held.len(), 1);
    }

    #[test]
    fn held_ids_are_assigned_in_order_and_survive_edit_remove() {
        let s = DraftStore::new();
        let (id1, _) = s.add_held("a", vec![]);
        let (id2, _) = s.add_held("a", vec![]);
        assert_eq!(id2, id1 + 1);
        assert!(s.update_held("a", id2, vec![]).is_some());
        assert!(s.remove_held("a", id1).is_some());
        let d = s.get("a");
        assert_eq!(d.held.len(), 1);
        assert_eq!(d.held[0].id, id2);
    }

    fn held_texts(s: &DraftStore, sid: &str) -> Vec<String> {
        s.get(sid)
            .held
            .iter()
            .map(|i| match i.blocks.first() {
                Some(ContentBlock::Text { text }) => text.clone(),
                _ => String::new(),
            })
            .collect()
    }

    fn text(t: &str) -> Vec<ContentBlock> {
        vec![ContentBlock::Text { text: t.into() }]
    }

    #[test]
    fn move_held_hands_the_queue_to_the_successor_in_order() {
        let s = DraftStore::new();
        s.add_held("old", text("one"));
        s.add_held("old", text("two"));
        s.add_held("new", text("already here"));
        assert_eq!(s.move_held("old", "new"), 2);
        assert!(s.get("old").held.is_empty());
        assert_eq!(held_texts(&s, "new"), ["already here", "one", "two"]);
        let ids: Vec<u64> = s.get("new").held.iter().map(|i| i.id).collect();
        assert_eq!(ids, [ids[0], ids[0] + 1, ids[0] + 2], "moved items take fresh ids from the successor's counter");
    }

    #[test]
    fn held_ids_never_restart_at_a_small_number() {
        // A page that slept through a daemon restart still holds ids from the run
        // before; counting from 1 again would hand one of them to a new message.
        let s = DraftStore::new();
        let (id, _) = s.add_held("a", vec![]);
        assert!(id > 1_000_000_000_000, "{id} is not past every id an earlier run could have handed out");
        assert!(id < 100_000_000_000_000, "{id} reaches the page's local ids");
    }

    #[test]
    fn a_claim_by_ids_leaves_other_items_and_names_what_another_claimer_took() {
        let s = DraftStore::new();
        let (a, _) = s.add_held("s", text("mine"));
        let (b, _) = s.add_held("s", text("theirs"));
        let (_, removed, taken) = s.clear_held_ids("s", Some(&[a]), Some("page-1"));
        assert_eq!((removed, taken), (vec![a], vec![]));
        assert_eq!(held_texts(&s, "s"), ["theirs"], "an item the claim does not name stays queued");
        // A second page holding the same item asks for it: the first got it.
        let (_, removed, taken) = s.clear_held_ids("s", Some(&[a, b]), Some("page-2"));
        assert_eq!((removed, taken), (vec![b], vec![a]));
        // The same page asking again is not told its own send went elsewhere.
        let (_, removed, taken) = s.clear_held_ids("s", Some(&[a]), Some("page-1"));
        assert_eq!((removed, taken), (vec![], vec![]));
    }

    #[test]
    fn a_queued_message_survives_a_daemon_restart_under_its_id() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("held-messages.json");
        let before = DraftStore::new();
        assert!(before.restore_from(&path));
        let (a, _) = before.add_held("s", text("one"));
        let (b, _) = before.add_held("s", text("two"));
        let (sent, _) = before.add_held("s", text("sent mid-turn"));
        before.remove_held("s", sent);
        before.record_injected("s", &[sent]);
        before.clear_held_ids("s", Some(&[a]), Some("page-1"));
        before.set_composer("s", "not saved".into());

        let after = DraftStore::new();
        assert!(after.restore_from(&path));
        assert_eq!(held_texts(&after, "s"), ["two"]);
        assert_eq!(after.get("s").held[0].id, b, "a page holding this id must find it");
        assert!(after.get("s").composer.is_none(), "composer drafts stay in memory");
        assert_eq!(after.injected_ids("s"), [sent], "a page asking after the restart hears it was sent");
        let (_, removed, taken) = after.clear_held_ids("s", Some(&[a, b]), Some("page-2"));
        assert_eq!((removed, taken), (vec![b], vec![a]), "the claim made before the restart still counts");
        let (next, _) = after.add_held("s", text("three"));
        assert!(next > sent, "ids keep counting past the run before");
    }

    #[test]
    fn a_restored_queue_goes_ahead_of_what_was_queued_before_the_file_was_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("held-messages.json");
        let before = DraftStore::new();
        before.restore_from(&path);
        before.add_held("s", text("old"));
        let after = DraftStore::new();
        after.add_held("s", text("new"));
        after.restore_from(&path);
        assert_eq!(held_texts(&after, "s"), ["old", "new"]);
        assert!(!after.restore_from(&path), "read once per run");
    }

    #[test]
    fn a_store_never_given_a_file_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let s = DraftStore::new();
        s.add_held("s", text("x"));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn an_unreadable_chat_entry_costs_only_itself_and_the_whole_text_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("held-messages.json");
        let damaged = r#"{"good": {"held": [{"id": 7, "blocks": [{"type": "text", "text": "kept"}]}]}, "bad": {"held": "nope"}}"#;
        std::fs::write(&path, damaged).unwrap();
        let s = DraftStore::new();
        assert!(s.restore_from(&path));
        assert_eq!(held_texts(&s, "good"), ["kept"]);
        assert_eq!(std::fs::read_to_string(dir.path().join("held-messages.json.bad")).unwrap(), damaged);
        std::fs::write(&path, "{ torn").unwrap();
        let s = DraftStore::new();
        assert!(s.restore_from(&path), "a torn file is set aside, and saving goes on");
        assert!(s.get("good").held.is_empty());
        assert!(std::fs::read_dir(dir.path()).unwrap().flatten().any(|e| std::fs::read_to_string(e.path()).is_ok_and(|t| t == "{ torn")));
    }

    #[test]
    fn move_held_with_nothing_queued_creates_no_entry() {
        let s = DraftStore::new();
        assert_eq!(s.move_held("old", "new"), 0);
        s.set_composer("old", "draft".into());
        assert_eq!(s.move_held("old", "new"), 0);
        assert!(s.get("new").held_updated_at.is_none());
        assert_eq!(s.move_held("old", "old"), 0);
    }

    #[test]
    fn remove_held_unknown_id_returns_none() {
        let s = DraftStore::new();
        s.add_held("a", vec![]);
        assert!(s.remove_held("a", 999).is_none());
    }

    #[test]
    fn clear_held_returns_only_the_ids_still_queued() {
        let s = DraftStore::new();
        let (id1, _) = s.add_held("a", text("one"));
        let (id2, _) = s.add_held("a", text("two"));
        let (id3, _) = s.add_held("a", text("three"));
        s.remove_held("a", id2);
        let (_, removed) = s.clear_held("a");
        assert_eq!(removed, [id1, id3], "an item taken earlier must not be reported as cleared");
        assert!(s.get("a").held.is_empty());
        assert_eq!(s.clear_held("a").1, Vec::<u64>::new());
        assert_eq!(s.clear_held("ghost").1, Vec::<u64>::new());
    }

    #[test]
    fn injected_ids_keep_only_the_last_32_per_session() {
        let s = DraftStore::new();
        let ids: Vec<u64> = (1..=40).collect();
        s.record_injected("a", &ids);
        s.record_injected("b", &[7]);
        assert_eq!(s.injected_ids("a"), (9..=40).collect::<Vec<u64>>());
        assert_eq!(s.injected_ids("b"), [7]);
    }

    #[test]
    fn clear_auq_only_clears_matching_prompt_id() {
        let s = DraftStore::new();
        s.set_auq("a", "p1".into(), serde_json::json!({}));
        assert!(!s.clear_auq("a", "stale"), "mismatched prompt_id must not clear");
        assert!(s.get("a").auq.is_some());
        assert!(s.clear_auq("a", "p1"));
        assert!(s.get("a").auq.is_none());
    }

    #[test]
    fn eviction_drops_the_least_recently_touched_session_at_capacity() {
        let s = DraftStore::new();
        for i in 0..MAX_SESSIONS {
            s.set_composer(&format!("s{i}"), "x".into());
        }
        s.set_composer("overflow", "x".into());
        assert!(s.get("s0").composer.is_none(), "least-recently-touched entry must be evicted");
        assert!(s.get("overflow").composer.is_some());
        assert!(
            s.get(&format!("s{}", MAX_SESSIONS - 1)).composer.is_some(),
            "recently touched entries must survive"
        );
    }

    #[test]
    fn a_chat_with_a_queued_message_is_never_evicted_and_stays_in_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("held-messages.json");
        let s = DraftStore::new();
        assert!(s.restore_from(&path));
        let (id, _) = s.add_held("queued", text("keep me"));
        s.record_injected("served", &[7]);
        let (c, _) = s.add_held("claimed", text("taken"));
        s.clear_held_ids("claimed", Some(&[c]), Some("page-1"));
        for i in 0..MAX_SESSIONS {
            s.set_composer(&format!("s{i}"), "x".into());
        }
        // Any held change rewrites the file from what the map still has.
        s.add_held("last", text("x"));
        assert_eq!(held_texts(&s, "queued"), ["keep me"], "the oldest entry holds a message: another goes instead");
        assert_eq!(s.injected_ids("served"), [7]);
        let after = DraftStore::new();
        assert!(after.restore_from(&path));
        assert_eq!(held_texts(&after, "queued"), ["keep me"]);
        assert_eq!(after.get("queued").held[0].id, id);
        assert_eq!(after.injected_ids("served"), [7]);
        let (_, _, taken) = after.clear_held_ids("claimed", Some(&[c]), Some("page-2"));
        assert_eq!(taken, [c], "the claim survives too");
        assert!(s.get("s0").composer.is_none(), "an entry with only a draft is still the one evicted");
    }
}
