//! Which chats the session review may never read: those in a client's repository.
//!
//! Mirrors the brain's own rule (`brain/rawlog.py`: `_client_lists`, `_client_slugs`, `_is_client`): the person's list
//! `refs/client-repos.txt` holds `owner/repo` lines, and a repository is a client's when any of its remotes, normalised
//! to `host/owner/repo`, equals a line or ends with `/<line>`. It is matched by remote, not by folder, so a second
//! checkout or a worktree of the repository counts too. The review turns Joe's words into notes in a vault that is
//! pushed, so client work must never reach it; a chat that cannot be told apart is therefore skipped, never reviewed:
//! a missing or unreadable list skips every chat, and so does a git that cannot run.

use crate::daemon::subchats::remote::project_match::normalize_origin;
use std::path::{Path, PathBuf};

/// The client list as read: its lines (lowercase `owner/repo`) and whether it could not be trusted.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ClientList {
    pub slugs: Vec<String>,
    /// No list was found, or one was there and could not be read, or a list named by the person is missing. Every chat is
    /// skipped then: "no clients" is a claim only a list the person wrote can make.
    pub broken: bool,
}

/// Where the list is looked for: a named list (which must exist), else `refs/client-repos.txt` in the Claude config dir
/// and in `~/.claude`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Places {
    pub paths: Vec<PathBuf>,
    pub must_exist: bool,
}

pub(crate) fn places(named: Option<&str>, config_dir: Option<PathBuf>, home: Option<PathBuf>) -> Places {
    if let Some(named) = named.map(str::trim).filter(|n| !n.is_empty()) {
        return Places { paths: vec![PathBuf::from(named)], must_exist: true };
    }
    let mut paths: Vec<PathBuf> = Vec::new();
    for base in [config_dir, home.map(|h| h.join(".claude"))].into_iter().flatten() {
        let path = base.join("refs").join("client-repos.txt");
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    Places { paths, must_exist: false }
}

fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// The places on this machine, as the brain's own plugin option and environment name them.
pub(crate) fn real_places() -> Places {
    let named = env_nonempty("BRAIN_CLIENT_REPOS").or_else(|| env_nonempty("CLAUDE_PLUGIN_OPTION_CLIENT_REPOS"));
    places(named.as_deref(), env_nonempty("CLAUDE_CONFIG_DIR").map(PathBuf::from), dirs::home_dir())
}

/// Reads the list. With no named list, absent files are fine as long as one list was read; none at all is `broken`.
pub(crate) fn load(places: &Places) -> ClientList {
    let mut list = ClientList::default();
    let mut read_any = false;
    for path in &places.paths {
        match std::fs::read(path) {
            Ok(bytes) => {
                read_any = true;
                let text = String::from_utf8_lossy(&bytes);
                // A UTF-16 file (what an old PowerShell `>` writes) decodes to NULs and replacement characters: its
                // lines would be slugs that match nothing, which would read as "no clients". Not a list we can read.
                if text.contains(['\u{FFFD}', '\0']) {
                    list.broken = true;
                    continue;
                }
                for line in text.trim_start_matches('\u{FEFF}').lines() {
                    let line = line.trim();
                    if !line.is_empty() && !line.starts_with('#') {
                        // `owner/repo.git` and `owner/repo/` name the repository too.
                        let slug = line.to_lowercase();
                        list.slugs.push(slug.trim_end_matches('/').trim_end_matches(".git").trim_end_matches('/').to_string());
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => list.broken |= places.must_exist,
            Err(_) => list.broken = true,
        }
    }
    list.broken |= !read_any;
    list
}

pub(crate) fn real_list() -> ClientList {
    load(&real_places())
}

/// `host/owner/repo` of a remote URL; a form `normalize_origin` refuses still keeps its lowercase text, so an odd URL
/// can still be caught by the `/owner/repo` ending.
fn normal(url: &str) -> String {
    normalize_origin(url).unwrap_or_else(|| {
        let lower = url.trim().to_lowercase();
        lower.trim_end_matches('/').trim_end_matches(".git").trim_end_matches('/').to_string()
    })
}

/// True when any of `remotes` (raw URLs) is a repository on the list.
pub(crate) fn on_list(slugs: &[String], remotes: &[String]) -> bool {
    remotes.iter().map(|r| normal(r)).any(|remote| slugs.iter().any(|s| remote == *s || remote.ends_with(&format!("/{s}"))))
}

/// Every remote URL of the repository holding `dir`. `Some(empty)` for a folder that is no repository or has no remote,
/// `None` when git could not be run at all (the caller skips the chat). The config read is the repository's own, shared
/// by its worktrees, so a worktree finds its repository's remotes.
pub(crate) fn remotes_of(dir: &Path) -> Option<Vec<String>> {
    let git = |args: &[&str]| -> Option<(Option<i32>, String, String)> {
        let mut cmd = std::process::Command::new("git");
        // The English message is what tells "not a repository" from every other refusal.
        cmd.arg("-C").arg(dir).args(args).env("LC_ALL", "C");
        crate::util::process::hide_console(&mut cmd);
        let out = cmd.output().ok()?;
        Some((out.status.code(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned()))
    };
    let (code, _, err) = git(&["rev-parse", "--git-common-dir"])?;
    if code != Some(0) {
        // Only git's own "not a repository" is proof of no remote. Any other refusal (dubious ownership, an unreadable
        // `.git`, a corrupt repository) says nothing about where the folder belongs.
        return err.to_lowercase().contains("not a git repository").then(Vec::new);
    }
    // Exit 1 is "no remote configured"; anything above it is a config git could not read.
    let (code, out, _) = git(&["config", "--get-regexp", r"^remote\..*\.url$"])?;
    if !matches!(code, Some(0 | 1)) {
        return None;
    }
    Some(out.lines().filter_map(|l| l.split_once(char::is_whitespace).map(|(_, url)| url.trim().to_string())).filter(|u| !u.is_empty()).collect())
}

/// Why a chat in `dir` is skipped, or None when it may be reviewed. Fails closed on every doubt.
pub(crate) fn skip_reason(list: &ClientList, remotes: impl FnOnce() -> Option<Vec<String>>) -> Option<&'static str> {
    if list.broken {
        return Some("the client list is missing or unreadable");
    }
    if list.slugs.is_empty() {
        return None;
    }
    match remotes() {
        None => Some("git could not be run to find its repository"),
        Some(r) if on_list(&list.slugs, &r) => Some("a client's repository"),
        Some(_) => None,
    }
}
