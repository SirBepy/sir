//! The held queue's copy on disk, `held-messages.json`: its schema, the boot
//! read that puts a previous daemon's queues back, and the write every held
//! change makes. The in-memory store itself lives in the parent module.

use super::{cap_front, DraftStore, HeldDraftItem, MAX_CLAIMED_IDS, MAX_INJECTED_IDS};
use crate::daemon::subchats::jsonfile;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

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

impl DraftStore {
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
        let records = match read_records(path) {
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

    /// Writes every chat's held queue to the file [`Self::restore_from`] set, one
    /// small write per held change (an add, an edit push, a removal, a claim, an
    /// inject). A no-op before that. Failures are logged: a held message must not
    /// fail to queue because the data folder is read-only.
    pub(super) fn persist(&self) {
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
