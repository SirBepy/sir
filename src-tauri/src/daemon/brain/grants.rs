//! Grants: how the brain's verbs `card-answer` and `import` know the daemon asked for them.
//!
//! A verb that changes what the brain enforces (a click on a card, an import of rows) must run only because Joe clicked
//! or because the daemon fed it. A model with a shell can run `brain.py` itself, and a name or an environment variable
//! the verb checks is a barrier the model can step over (`env -u`, a file that imports the module). So the daemon keeps
//! the proof in its own memory:
//!
//! 1. For each run it starts, the daemon [`mint`]s a one-use token bound to a description of the run (`bind`) and gives
//!    it to the child's environment as `BRAIN_GRANT`. The child is the daemon's, not the chat's, so the chat's shell
//!    never holds it.
//! 2. The verb asks the daemon's hook port `POST /hooks/brain/verify {"grant", "bind"}` ([`redeem`]) before it does
//!    anything. The daemon answers `ok: true` once, for the exact `bind` it was minted for, within [`TTL`].
//!
//! The contract the brain follows is in `docs/brain-click-contract.md`.
//!
//! **Limit, stated plainly.** Same-user processes cannot be fully stopped: a process that can read the daemon's memory
//! or a running verb's environment in the window of one run can use that run's grant for that run's exact `bind` and
//! nothing else. What this closes is the cheap routes: running the verb, importing the module or writing a file.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// The environment variable that carries a grant to the verb the daemon starts.
pub(crate) const ENV: &str = "BRAIN_GRANT";
/// A grant is for one run that starts at once; one that is not used inside this is dead.
pub(crate) const TTL: Duration = Duration::from_secs(120);
/// Runs in flight at once are a handful (one answer at a time, one import at a time); a flood of mints is a bug.
const MAX_LIVE: usize = 64;

struct Entry {
    bind: String,
    at: Instant,
}

fn live() -> MutexGuard<'static, HashMap<String, Entry>> {
    static LIVE: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    LIVE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// The proof of one run. Dropping it withdraws the grant, so a run that never started leaves nothing behind.
pub(crate) struct Grant {
    token: String,
}

impl Grant {
    /// The value for the child's `BRAIN_GRANT` environment variable.
    pub(crate) fn token(&self) -> &str {
        &self.token
    }
}

impl Drop for Grant {
    fn drop(&mut self) {
        live().remove(&self.token);
    }
}

/// A new grant for a run described by `bind`. 256 random bits: nothing about it can be guessed.
pub(crate) fn mint(bind: &str) -> Grant {
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    insert(&mut live(), &token, bind, MAX_LIVE);
    Grant { token }
}

fn insert(map: &mut HashMap<String, Entry>, token: &str, bind: &str, max: usize) {
    map.retain(|_, e| e.at.elapsed() < TTL);
    if map.len() >= max {
        // The oldest goes: a flood cannot push out a fresh grant.
        if let Some(oldest) = map.iter().min_by_key(|(_, e)| e.at).map(|(k, _)| k.clone()) {
            map.remove(&oldest);
        }
    }
    map.insert(token.to_string(), Entry { bind: bind.to_string(), at: Instant::now() });
}

/// True once, for the `bind` the grant was minted for. A wrong `bind` burns the grant too, so a leaked token cannot be
/// tried against several runs.
pub(crate) fn redeem(token: &str, bind: &str) -> bool {
    let Some(e) = live().remove(token) else { return false };
    e.at.elapsed() < TTL && crate::daemon::broker::session::constant_time_eq(e.bind.as_bytes(), bind.as_bytes())
}

// ---- scope grants: what a card-answer run may do while it runs -----------------------------------------------------------
//
// `card-answer` is where a rule goes live or ends (`rules.ground`, `rules.promote`, `rules.end` run inside it). Those calls
// are also reachable from any Python file that imports the brain's modules, with the brain's own state key, so they ask
// the daemon too (`POST /hooks/brain/verify-op`). The one-use grant above is spent by the verb's first check, so the run
// also gets a SCOPE grant: valid for one card id, for as many checks as the run makes, gone when the run ends.

/// The environment variable that carries a scope grant to the `card-answer` run the daemon starts.
pub(crate) const ENV_SCOPE: &str = "BRAIN_SCOPE_GRANT";
/// Card-answer runs in flight at once are one or two; the cap only bounds a flood.
const MAX_SCOPES: usize = 16;

struct Scope {
    card: String,
    at: Instant,
}

fn scopes() -> MutexGuard<'static, HashMap<String, Scope>> {
    static SCOPES: OnceLock<Mutex<HashMap<String, Scope>>> = OnceLock::new();
    SCOPES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// The proof that a `card-answer` run for one card is the daemon's. Dropping it (the run ended) withdraws it.
pub(crate) struct ScopeGrant {
    token: String,
}

impl ScopeGrant {
    /// The value for the child's `BRAIN_SCOPE_GRANT` environment variable.
    pub(crate) fn token(&self) -> &str {
        &self.token
    }
}

impl Drop for ScopeGrant {
    fn drop(&mut self) {
        scopes().remove(&self.token);
    }
}

/// A scope grant for a run that answers card `card`.
pub(crate) fn mint_scope(card: &str) -> ScopeGrant {
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let mut map = scopes();
    map.retain(|_, s| s.at.elapsed() < TTL);
    if map.len() >= MAX_SCOPES {
        if let Some(oldest) = map.iter().min_by_key(|(_, s)| s.at).map(|(k, _)| k.clone()) {
            map.remove(&oldest);
        }
    }
    map.insert(token.clone(), Scope { card: card.to_string(), at: Instant::now() });
    ScopeGrant { token }
}

/// True while the scope grant is alive and was minted for `card`. It is not used up (a run asks several times), but a
/// wrong card or an old grant ends it, so a leaked token cannot be tried against several cards.
pub(crate) fn check_scope(token: &str, card: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let mut map = scopes();
    let Some(s) = map.get(token) else { return false };
    if s.at.elapsed() < TTL && crate::daemon::broker::session::constant_time_eq(s.card.as_bytes(), card.as_bytes()) {
        return true;
    }
    map.remove(token);
    false
}

/// The `bind` of an `import` run: the verb's own arguments and the digest of the rows on its stdin, so a grant for
/// one set of rows cannot import another.
pub(crate) fn import_bind(source: &str, candidate: bool, rows: &[u8]) -> String {
    import_bind_mode(source, if candidate { "candidate" } else { "live" }, rows)
}

/// [`import_bind`] for any mode of the run: `candidate`, `live` or `personal` (the recall-only notes of a session review).
pub(crate) fn import_bind_mode(source: &str, mode: &str, rows: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("import\n{source}\n{mode}\n{}", crate::util::to_hex(&Sha256::digest(rows)))
}

/// The `bind` of a `card-answer` run: the card and the one choice, a button's label or typed words.
pub(crate) fn answer_bind(id: &str, label: Option<&str>, text: Option<&str>) -> String {
    match (label, text) {
        (Some(l), _) => format!("card-answer\n{id}\nlabel\n{l}"),
        (None, Some(t)) => format!("card-answer\n{id}\ntext\n{t}"),
        _ => format!("card-answer\n{id}\nnone\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_grant_redeems_once_for_its_own_bind_and_no_other() {
        let g = mint("card-answer\ncard-0123456789\nlabel\nKeep it");
        assert!(!redeem(g.token(), "card-answer\ncard-0123456789\nlabel\nMake it a rule"), "another choice");
        // The wrong try burned it.
        assert!(!redeem(g.token(), "card-answer\ncard-0123456789\nlabel\nKeep it"));
        let g = mint("x");
        assert!(redeem(g.token(), "x"));
        assert!(!redeem(g.token(), "x"), "one use");
    }

    #[test]
    fn a_guess_or_a_dropped_grant_redeems_nothing() {
        assert!(!redeem("", ""));
        assert!(!redeem("0123456789abcdef", "x"));
        let token = {
            let g = mint("x");
            g.token().to_string()
        };
        assert!(!redeem(&token, "x"), "a run that never started leaves nothing");
    }

    #[test]
    fn an_old_grant_is_dead() {
        let g = mint("x");
        // A fresh boot can have an `Instant` clock younger than the TTL: age the entry only when that can be shown.
        if let Some(old) = Instant::now().checked_sub(TTL + Duration::from_secs(1)) {
            live().get_mut(g.token()).unwrap().at = old;
            assert!(!redeem(g.token(), "x"));
        }
    }

    /// The brain verbs build these strings on their own side (docs/brain-click-contract.md): a change here is a
    /// change of the contract, so the exact bytes are pinned.
    #[test]
    fn the_bind_strings_are_the_contract_byte_for_byte() {
        assert_eq!(answer_bind("card-0123456789", Some("Keep it"), None), "card-answer\ncard-0123456789\nlabel\nKeep it");
        assert_eq!(answer_bind("card-0123456789", None, Some("two words")), "card-answer\ncard-0123456789\ntext\ntwo words");
        // sha256 of the three bytes `abc`.
        assert_eq!(
            import_bind("agent", true, b"abc"),
            "import\nagent\ncandidate\nba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(import_bind("agent", false, b"abc").starts_with("import\nagent\nlive\n"));
    }

    #[test]
    fn a_scope_grant_serves_every_check_of_its_own_card_and_ends_with_the_run() {
        let card = "card-0123456789";
        let g = mint_scope(card);
        assert!(check_scope(g.token(), card));
        assert!(check_scope(g.token(), card), "a run asks more than once");
        let token = g.token().to_string();
        // Another card burns it: a leaked token is not tried against several cards.
        assert!(!check_scope(&token, "card-abcdef0123"));
        assert!(!check_scope(&token, card));
        let g = mint_scope(card);
        let token = g.token().to_string();
        drop(g);
        assert!(!check_scope(&token, card), "the run ended");
        assert!(!check_scope("", card) && !check_scope("guess", card));
    }

    #[test]
    fn an_old_scope_grant_is_dead() {
        let g = mint_scope("card-0123456789");
        if let Some(old) = Instant::now().checked_sub(TTL + Duration::from_secs(1)) {
            scopes().get_mut(g.token()).unwrap().at = old;
            assert!(!check_scope(g.token(), "card-0123456789"));
        }
    }

    #[test]
    fn a_flood_of_mints_is_bounded_and_keeps_the_newest() {
        let mut map = HashMap::new();
        for i in 0..10 {
            insert(&mut map, &format!("t{i}"), &format!("run {i}"), 4);
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(map.len(), 4);
        assert!(map.contains_key("t9") && !map.contains_key("t0"));
    }

    #[test]
    fn the_binds_name_the_exact_run() {
        assert_ne!(import_bind("agent", true, b"a"), import_bind("agent", true, b"b"));
        assert_ne!(import_bind("agent", true, b"a"), import_bind("agent", false, b"a"));
        assert_ne!(answer_bind("card-0123456789", Some("Keep it"), None), answer_bind("card-0123456789", None, Some("Keep it")));
    }
}
