//! Locating the Antigravity CLI (`agy`), the program behind a Google account's chat.
//!
//! Same shape as `claude_bin` and the same reason: a GUI-launched app does not
//! inherit the user's shell PATH, so a bare `agy` can be invisible. Resolution
//! order, cheapest first:
//! 1. `CC_AGY_BIN`, an explicit full path, wins over everything.
//! 2. `which::which("agy")`; on success the BARE NAME is returned, so a platform
//!    where PATH already works keeps its exact spawn behaviour.
//! 3. Fixed install locations (`fixed_candidates`). On Windows that is
//!    `%LOCALAPPDATA%\agy\bin\agy.exe`. The macOS and Linux paths are guesses
//!    from the usual per-user and Homebrew prefixes, UNVERIFIED on a real install.
//! 4. Unix only: the user's login shell (`command -v agy`), through the probe
//!    `claude_bin` already owns.
//!
//! There is no version lookup here: the version comes from the `initialize`
//! reply's `agentInfo.version`, so a spawn never runs `agy --version`.
//!
//! The daemon starts `agy` only through the guarded env of the ACP driver
//! (`chat_core::drivers::acp::env`), never with the daemon's own env; this module
//! only names the program.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::claude_bin::{first_existing, run_shell_command};

/// Escape hatch: full path to `agy`, honored ahead of every other lookup. It is
/// also in the child env allowlist so the shim finds the same binary.
pub const BIN_ENV: &str = "CC_AGY_BIN";

/// The `agy` CLI could not be located; carries what was searched.
#[derive(Debug, Clone)]
pub struct NotFound {
    searched: Vec<PathBuf>,
    shell_probed: bool,
}

impl std::fmt::Display for NotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "agy (Antigravity CLI) not found. Searched PATH")?;
        if self.shell_probed {
            write!(f, ", your login shell")?;
        }
        for p in &self.searched {
            write!(f, ", {}", p.display())?;
        }
        write!(f, ". Install Antigravity, or set {BIN_ENV} to the full path of agy, then restart {}.", crate::util::APP_NAME)
    }
}

impl std::error::Error for NotFound {}

/// Fixed install locations checked when the PATH lookup fails. `home` and
/// `local_appdata` are parameters so a test names them instead of reading the env.
fn fixed_candidates(home: Option<&Path>, local_appdata: Option<&Path>) -> Vec<PathBuf> {
    let mut v = Vec::new();
    #[cfg(windows)]
    {
        let _ = home;
        if let Some(l) = local_appdata {
            v.push(l.join("agy").join("bin").join("agy.exe"));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = local_appdata;
        if let Some(h) = home {
            v.push(h.join(".local/bin/agy"));
        }
        v.push(PathBuf::from("/opt/homebrew/bin/agy"));
        v.push(PathBuf::from("/usr/local/bin/agy"));
        v.push(PathBuf::from("/usr/bin/agy"));
    }
    v
}

/// One `$SHELL <flags> 'command -v agy'` attempt. Windows has no login shell to ask.
fn login_shell_probe() -> Option<PathBuf> {
    if cfg!(windows) {
        return None;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    ["-lic", "-lc", "-ic", "-c"].iter().find_map(|flags| run_shell_command(&shell, &[flags, "command -v agy"]))
}

/// The lookup order, with every input a parameter so the order is testable.
/// `on_path` is the answer to "does a bare `agy` resolve through PATH".
fn search_with(
    override_bin: Option<OsString>,
    on_path: bool,
    home: Option<&Path>,
    local_appdata: Option<&Path>,
    shell_probe: &dyn Fn() -> Option<PathBuf>,
) -> Result<PathBuf, NotFound> {
    if let Some(over) = override_bin {
        let p = PathBuf::from(&over);
        if p.is_file() {
            return Ok(p);
        }
        log::warn!("agy_bin: {BIN_ENV} is set to {} but that is not a file", p.display());
    }
    if on_path {
        return Ok(PathBuf::from("agy"));
    }
    let candidates = fixed_candidates(home, local_appdata);
    if let Some(p) = first_existing(&candidates) {
        return Ok(p);
    }
    if let Some(p) = shell_probe() {
        return Ok(p);
    }
    Err(NotFound { searched: candidates, shell_probed: cfg!(not(windows)) })
}

/// The program to hand `Command::new`, or a `NotFound` naming what was tried.
/// Not cached: a Google chat is rare, and installing `agy` then opening a chat
/// must work without a restart.
pub fn resolve() -> Result<OsString, NotFound> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    search_with(
        std::env::var_os(BIN_ENV),
        which::which("agy").is_ok(),
        dirs::home_dir().as_deref(),
        local.as_deref(),
        &login_shell_probe,
    )
    .map(PathBuf::into_os_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_shell() -> Option<PathBuf> {
        None
    }

    #[test]
    fn the_override_env_wins_over_path_and_the_fixed_locations() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("my-agy");
        std::fs::write(&real, b"x").unwrap();
        let got = search_with(Some(real.clone().into_os_string()), true, None, None, &no_shell).unwrap();
        assert_eq!(got, real);
    }

    #[test]
    fn an_override_that_is_not_a_file_falls_through_to_path() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope");
        let got = search_with(Some(missing.into_os_string()), true, None, None, &no_shell).unwrap();
        assert_eq!(got, PathBuf::from("agy"), "the bare name is kept so PATH behaviour is unchanged");
    }

    #[test]
    fn a_path_hit_keeps_the_bare_name() {
        let got = search_with(None, true, None, None, &no_shell).unwrap();
        assert_eq!(got, PathBuf::from("agy"));
    }

    #[test]
    fn the_fixed_location_is_used_when_path_has_no_agy() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(windows)]
        let (home, local, want) = {
            let local = dir.path().to_path_buf();
            let want = local.join("agy").join("bin").join("agy.exe");
            std::fs::create_dir_all(want.parent().unwrap()).unwrap();
            (None::<PathBuf>, Some(local), want)
        };
        #[cfg(not(windows))]
        let (home, local, want) = {
            let home = dir.path().to_path_buf();
            let want = home.join(".local/bin/agy");
            std::fs::create_dir_all(want.parent().unwrap()).unwrap();
            (Some(home), None::<PathBuf>, want)
        };
        std::fs::write(&want, b"x").unwrap();
        let got = search_with(None, false, home.as_deref(), local.as_deref(), &no_shell).unwrap();
        assert_eq!(got, want);
    }

    #[test]
    fn the_login_shell_probe_is_the_last_resort() {
        let dir = tempfile::tempdir().unwrap();
        let found = dir.path().join("agy-from-shell");
        let probe = || Some(found.clone());
        let got = search_with(None, false, Some(dir.path()), Some(dir.path()), &probe).unwrap();
        assert_eq!(got, found);
    }

    #[test]
    fn nothing_found_names_the_override_and_what_was_searched() {
        let dir = tempfile::tempdir().unwrap();
        let err = search_with(None, false, Some(dir.path()), Some(dir.path()), &no_shell).unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains(BIN_ENV), "the escape hatch must be discoverable from the error: {msg}");
        assert!(msg.contains("agy"), "{msg}");
        assert!(err.searched.iter().all(|p| p.starts_with(dir.path()) || p.is_absolute()));
    }

    #[test]
    fn the_windows_location_is_local_appdata_agy_bin() {
        let l = Path::new("C:/Users/x/AppData/Local");
        let c = fixed_candidates(Some(Path::new("/home/x")), Some(l));
        #[cfg(windows)]
        assert_eq!(c, [l.join("agy").join("bin").join("agy.exe")]);
        #[cfg(not(windows))]
        assert_eq!(c[0], Path::new("/home/x").join(".local/bin/agy"));
    }
}
