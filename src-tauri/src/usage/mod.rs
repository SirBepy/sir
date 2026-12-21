//! Claude plan limits (the 5h and weekly rings in the tray, the dashboard cards
//! and the phone header), read through the `claude` CLI itself instead of the
//! claude.ai cookie poll. Read docs/architecture/claude-usage.md before editing.
//!
//! The cookie code (`scraping`, `auth`, the scheduler's old cookie branch) stays
//! in the tree for one release and is not called; this module is the only
//! source of a Claude plan snapshot now.

pub mod cache;
pub mod cli_read;

use crate::accounts::Account;
use crate::types::UsageSnapshot;
use std::sync::OnceLock;
use std::time::Duration;

pub use cli_read::ReadError;

/// What asked for the read, which sets how old a cached answer may be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadReason {
    /// The scheduler's own tick.
    Scheduled,
    /// A chat's turn just ended (the hook), so figures moved.
    TurnEnd,
    /// Joe clicked a dial.
    Manual,
}

impl ReadReason {
    /// How old a cached answer may be and still stand in for a new read. The
    /// read costs one short `claude` process and no model call, so a click is
    /// answered fresh, but never closer than 15 s to the last read.
    pub fn max_age(self) -> Duration {
        match self {
            Self::Scheduled => cache::FRESH_FOR,
            Self::TurnEnd => Duration::from_secs(120),
            Self::Manual => Duration::from_secs(15),
        }
    }
}

fn shared_cache() -> &'static cache::ReadCache {
    static CACHE: OnceLock<cache::ReadCache> = OnceLock::new();
    CACHE.get_or_init(cache::ReadCache::default)
}

/// One account's plan limits, from the shared cache or a new CLI read. The
/// snapshot carries the account's id. `Err` is an unknown figure (not signed in,
/// no answer): the caller keeps no figure for it and never reads it as a limit.
pub async fn read_account(account: &Account, reason: ReadReason) -> Result<UsageSnapshot, ReadError> {
    let account = account.clone();
    let id = account.id.clone();
    let mut snap = shared_cache().read(&id, reason.max_age(), move || async move { cli_read::run_cli(&account).await }).await?;
    snap.account_id = Some(id);
    Ok(snap)
}
