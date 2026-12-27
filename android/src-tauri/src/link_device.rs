//! The name this phone gives itself in a `/1` session's `Hello`: a random id made
//! once per install and kept in the app's data folder, so the PC can tell two
//! paired phones' sessions apart (its phone-vanished tracker must not read phone B
//! starting a session as phone A coming back). Not a secret and never checked by
//! the PC: the iroh endpoint is rebound with a fresh key on every redial, so it
//! cannot say which phone it is.

use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::sync::OnceLock;

const FILE: &str = "link-device-id";

/// What every APK before this one sent, and what is sent until the id is loaded.
const UNNAMED: &str = "android";

static NAME: OnceLock<String> = OnceLock::new();

/// The id for `Hello`.
pub(crate) fn name() -> String {
    NAME.get().cloned().unwrap_or_else(|| UNNAMED.to_string())
}

/// Loads this install's id (making it on the first run) for every later `Hello`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn load(dir: &Path) {
    match load_or_create(dir) {
        Ok(id) => {
            let _ = NAME.set(id);
        }
        Err(e) => log::warn!("link device id not kept: {e}"),
    }
}

fn load_or_create(dir: &Path) -> std::io::Result<String> {
    let path = dir.join(FILE);
    if let Ok(text) = std::fs::read_to_string(&path) {
        let id = text.trim();
        if is_id(id) {
            return Ok(id.to_string());
        }
    }
    let id = new_id();
    std::fs::create_dir_all(dir)?;
    std::fs::write(&path, &id)?;
    Ok(id)
}

fn is_id(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 64 random bits: `RandomState` is seeded from the OS's randomness, and a few
/// phones per PC need nothing stronger than telling each other apart.
fn new_id() -> String {
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    format!("{:016x}", h.finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::tests::TempDir;

    #[test]
    fn an_install_makes_its_id_once_and_reads_it_back_on_every_start() {
        let dir = TempDir::new("device-a");
        let first = load_or_create(&dir.0).unwrap();
        assert!(is_id(&first), "{first}");
        assert_eq!(load_or_create(&dir.0).unwrap(), first, "the next process names the same phone");
        let other = TempDir::new("device-b");
        assert_ne!(load_or_create(&other.0).unwrap(), first, "another install is another phone");
    }

    #[test]
    fn a_broken_id_file_is_replaced() {
        let dir = TempDir::new("device-broken");
        std::fs::write(dir.0.join(FILE), "not an id\n").unwrap();
        let id = load_or_create(&dir.0).unwrap();
        assert!(is_id(&id), "{id}");
        assert_eq!(std::fs::read_to_string(dir.0.join(FILE)).unwrap(), id);
    }
}
