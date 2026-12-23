//! Which chats the session review may never read: those in a client's repository.
//!
//! Mirrors the brain's own rule (`brain/rawlog.py`: `_client_lists`, `_client_slugs`, `_is_client`): the person's list
//! `refs/client-repos.txt` holds `owner/repo` lines, and a repository is a client's when any of its remotes, normalised
//! to `host/owner/repo`, equals a line or ends with `/<line>`. It is matched by remote, not by folder, so a second
//! checkout or a worktree of the repository counts too. The review turns Joe's words into notes in a vault that is
//! pushed, so client work must never reach it; a chat that cannot be told apart is therefore skipped, never reviewed:
//! a missing or unreadable list skips every chat, and so does a git that cannot run. A worktree whose main checkout has
//! moved is read from its own `.git` file or skipped, and a chat launched outside every repository is judged by the
//! checkouts its transcript shows it worked in (see [`skip_reason`]). A repository with no remote is unknown, not
//! personal: it may be a client's clone whose remote was removed, so it is skipped, unless the person listed its checkout
//! path in `personal-repos.txt` beside the client list (see [`load_personal`]).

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

/// A folder as a comparable key: lexically folded, slashes and case unified (Windows paths), no trailing slash.
fn path_key(path: &Path) -> String {
    let key = lexical(path).to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string();
    // Only Windows paths ignore case: elsewhere `/x/Work` and `/x/work` are two folders.
    if cfg!(windows) { key.to_lowercase() } else { key }
}

/// The personal-repositories list, `personal-repos.txt` beside each client list: one local checkout path per line, `#`
/// comments and blanks dropped. It only ever clears a repository that has no remote (a repository with one is judged by
/// its remotes against the client list), and fails closed the same way the client list does: a file that is missing or
/// unreadable (or UTF-16) lists nothing, so no repository is personal.
pub(crate) fn load_personal(places: &Places) -> Vec<String> {
    let mut out = Vec::new();
    for path in &places.paths {
        let Some(file) = path.parent().map(|d| d.join("personal-repos.txt")) else { continue };
        let Ok(bytes) = std::fs::read(&file) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        if text.contains(['\u{FFFD}', '\0']) {
            continue;
        }
        for line in text.trim_start_matches('\u{FEFF}').lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            out.push(path_key(Path::new(line)));
        }
    }
    out
}

/// True when the checkout at `root` is on the personal list (`personal` as [`load_personal`] returns it).
pub(crate) fn is_personal(personal: &[String], root: &Path) -> bool {
    let key = path_key(root);
    personal.iter().any(|p| *p == key)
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

/// What git (or, for a checkout git cannot open, its own files) says a folder is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Folder {
    /// In a repository or a worktree of one: every remote URL it has, possibly none (a local-only repository).
    Repo(Vec<String>),
    /// Proven to be no repository: no `.git` in it or above it, and git says so.
    NoRepo,
    /// A repository with no remote whose checkout the person listed as personal: reviewed like one with a personal remote.
    Personal,
}

/// Where `dir` stands. `None` when that could not be told (git could not run or refused for another reason, or a
/// checkout is there but unreadable): the caller must treat that as a client's. The config read is the repository's
/// own, shared by its worktrees, so a worktree finds its repository's remotes.
pub(crate) fn locate(dir: &Path) -> Option<Folder> {
    locate_with(dir, &load_personal(&real_places()))
}

/// [`locate`] against a given personal list (a test's own).
pub(crate) fn locate_with(dir: &Path, personal: &[String]) -> Option<Folder> {
    Some(mark_personal(locate_raw(dir)?, dir, personal))
}

/// A repository with no remote that the person listed becomes [`Folder::Personal`]; every other answer stands.
fn mark_personal(folder: Folder, dir: &Path, personal: &[String]) -> Folder {
    match folder {
        // A `..` in the path is folded by name alone, and an earlier link could make that name a different folder: not proof.
        Folder::Repo(r)
            if r.is_empty()
                && !dir.components().any(|c| matches!(c, std::path::Component::ParentDir))
                && checkout_root(dir).is_some_and(|root| {
                    is_personal(personal, &root) || main_checkout(&root).is_some_and(|main| is_personal(personal, &main))
                }) =>
        {
            Folder::Personal
        }
        other => other,
    }
}

fn locate_raw(dir: &Path) -> Option<Folder> {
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
        // Git's own "not a repository" is also what a worktree says once its main checkout has moved, so it is proof of
        // nothing until the folder's own `.git` has been looked at. Any other refusal (dubious ownership, an unreadable
        // `.git`, a corrupt repository) says nothing about where the folder belongs.
        return if err.to_lowercase().contains("not a git repository") { without_git(dir) } else { None };
    }
    // Exit 1 is "no remote configured"; anything above it is a config git could not read.
    let (code, out, _) = git(&["config", "--get-regexp", r"^remote\..*\.url$"])?;
    if !matches!(code, Some(0 | 1)) {
        return None;
    }
    Some(Folder::Repo(out.lines().filter_map(|l| l.split_once(char::is_whitespace).map(|(_, url)| url.trim().to_string())).filter(|u| !u.is_empty()).collect()))
}

/// The nearest folder at or above `dir` that holds a `.git` entry (a directory, or the file a worktree has).
fn checkout_root(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().find(|a| a.join(".git").symlink_metadata().is_ok()).map(Path::to_path_buf)
}

/// The main checkout a worktree at `root` belongs to, read from its `.git` file and the `commondir` beside the admin
/// folder it names (no git run). `None` for a plain checkout (its `.git` is a directory), and for anything unreadable or
/// not shaped like `<main>/.git`: the caller then has no proof, so it never clears the folder.
fn main_checkout(root: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(root.join(".git")).ok()?;
    let target = text.lines().find_map(|l| l.trim().strip_prefix("gitdir:"))?.trim();
    let gitdir = root.join(target);
    let common = gitdir.join(std::fs::read_to_string(gitdir.join("commondir")).ok()?.trim());
    let common = lexical(&common);
    // The main checkout's `.git` must really be there: a stale or forged pointer names no repository.
    if common.file_name()? != ".git" || !common.is_dir() {
        return None;
    }
    common.parent().map(Path::to_path_buf)
}

/// `dir` is somewhere git says is no repository. With no `.git` anywhere above it, it is none. With a worktree's `.git`
/// file, the remotes are read from the repository config that file points to (git itself cannot open it when the main
/// checkout has moved, and then the target is gone too, so this fails closed). A `.git` that is a directory yet refused
/// is a repository git cannot read.
pub(crate) fn without_git(dir: &Path) -> Option<Folder> {
    let Some(root) = checkout_root(dir) else { return Some(Folder::NoRepo) };
    let text = std::fs::read_to_string(root.join(".git")).ok()?;
    let target = text.lines().find_map(|l| l.trim().strip_prefix("gitdir:"))?.trim();
    let gitdir = root.join(target);
    let common = match std::fs::read_to_string(gitdir.join("commondir")) {
        Ok(c) => gitdir.join(c.trim()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => gitdir,
        Err(_) => return None,
    };
    Some(Folder::Repo(urls_in_config(&std::fs::read_to_string(common.join("config")).ok()?)))
}

/// The `url` keys of the `[remote "..."]` (or old-style `[remote.name]`) sections of a git config.
fn urls_in_config(text: &str) -> Vec<String> {
    let mut in_remote = false;
    let mut urls = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.starts_with('#') && !l.starts_with(';')) {
        if let Some(header) = line.strip_prefix('[') {
            in_remote = header.split(|c: char| c.is_whitespace() || c == '"' || c == ']').next().is_some_and(|n| {
                let n = n.to_ascii_lowercase();
                n == "remote" || n.starts_with("remote.")
            });
        } else if in_remote {
            if let Some((key, value)) = line.split_once('=') {
                // An inline comment would hide the repository's ending from the list match.
                let value = value.split(" #").next().unwrap_or("").split(" ;").next().unwrap_or("").trim().trim_matches('"');
                if key.trim().eq_ignore_ascii_case("url") && !value.is_empty() {
                    urls.push(value.to_string());
                }
            }
        }
    }
    urls
}

/// More distinct checkouts than this in one transcript are not looked up one by one: the chat is skipped.
const MAX_ROOTS: usize = 50;
/// A single text longer than this (a pasted file) is not searched for paths.
const MAX_TEXT: usize = 1 << 20;

/// The part after a leading home reference (`~`, `$HOME`, `${HOME}`, `$USERPROFILE`, `%USERPROFILE%`, `$env:USERPROFILE`,
/// in any case), or None when `word` does not start with one. A bare reference gives "".
fn home_rest(word: &str) -> Option<&str> {
    for prefix in ["~", "$HOME", "${HOME}", "$USERPROFILE", "${USERPROFILE}", "%USERPROFILE%", "%HOME%", "$env:USERPROFILE", "$env:HOME"] {
        let Some(head) = word.get(..prefix.len()) else { continue };
        if !head.eq_ignore_ascii_case(prefix) {
            continue;
        }
        let rest = &word[prefix.len()..];
        if rest.is_empty() {
            return Some("");
        }
        if rest.starts_with(['/', '\\']) {
            return Some(rest.trim_start_matches(['/', '\\']));
        }
    }
    None
}

/// A POSIX-style drive path (`/c/x` from Git Bash, `/mnt/c/x` from WSL) as the Windows path it names.
fn posix_drive(word: &str) -> Option<PathBuf> {
    let rest = word.strip_prefix("/mnt").filter(|r| r.starts_with('/')).unwrap_or(word);
    let b = rest.as_bytes();
    (b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b'/').then(|| PathBuf::from(format!("{}:/{}", b[1] as char, &rest[3..])))
}

/// `word` as an absolute path, or None: a home reference (see [`home_rest`], read against `home`), a drive path from a
/// POSIX shell on Windows ([`posix_drive`]) and a plain absolute one.
fn as_path(word: &str, home: Option<&Path>) -> Option<PathBuf> {
    let word = word.trim().trim_end_matches(|c: char| ".,:;)]}".contains(c));
    if word.is_empty() || word.len() > 1024 {
        return None;
    }
    if let Some(rest) = home_rest(word) {
        return home.map(|h| if rest.is_empty() { h.to_path_buf() } else { h.join(rest) });
    }
    if cfg!(windows) {
        if let Some(p) = posix_drive(word) {
            return Some(p);
        }
    }
    let path = Path::new(word);
    path.is_absolute().then(|| path.to_path_buf())
}

/// `path` with its `.` and `..` folded away by name alone (the folder may not exist, and a link would not be followed).
fn lexical(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// One argument of a shell command starting at `rest`: a quoted stretch or a run up to a space or a command separator.
fn shell_arg(rest: &str) -> Option<(&str, &str)> {
    let rest = rest.trim_start();
    let first = rest.chars().next()?;
    if first == '"' || first == '\'' {
        let inner = &rest[1..];
        let end = inner.find(first).unwrap_or(inner.len());
        return Some((&inner[..end], inner.get(end + 1..).unwrap_or("")));
    }
    let end = rest.find(|c: char| c.is_whitespace() || ";&|)<>`".contains(c)).unwrap_or(rest.len());
    Some((&rest[..end], &rest[end..]))
}

/// The folders a shell text changes into with `cd` (also `pushd`, `chdir`, `Set-Location`), in order, starting from
/// `base`: a relative one is resolved against where the one before it left off, so `cd ../client` in a chat whose record
/// says it was in `/work/me` names `/work/client`. A target built from a variable cannot be resolved and is left out.
fn cd_targets(text: &str, base: &Path, home: Option<&Path>, out: &mut std::collections::HashSet<PathBuf>) {
    let lower = text.to_ascii_lowercase();
    let mut at: Vec<(usize, usize)> = Vec::new();
    for word in ["cd ", "pushd ", "chdir ", "set-location "] {
        at.extend(lower.match_indices(word).map(|(i, _)| (i, word.len())));
    }
    at.sort_unstable();
    let mut cur = base.to_path_buf();
    for (i, len) in at {
        // A word of its own (not the end of `abcd `).
        if text[..i].chars().next_back().is_some_and(|c| !(c.is_whitespace() || ";&|(\"'`".contains(c))) {
            continue;
        }
        let mut rest = &text[i + len..];
        let mut target = None;
        while let Some((arg, after)) = shell_arg(rest) {
            rest = after;
            // cmd's `/d` and the option words of the other shells are not the folder.
            if ["/d", "-p", "-l", "-path", "-literalpath"].contains(&arg.to_ascii_lowercase().as_str()) {
                continue;
            }
            target = Some(arg);
            break;
        }
        let Some(target) = target.filter(|t| !t.is_empty() && !t.starts_with('-') && (home_rest(t).is_some() || !t.contains(['$', '%']))) else { continue };
        let next = match as_path(target, home) {
            Some(abs) => abs,
            // A home reference with no home known, or a rooted path with no drive: nothing to resolve it against.
            None if home_rest(target).is_some() || Path::new(target).has_root() => continue,
            None => {
                // `cur` is only a guess (a subshell or an `||` branch leaves it behind, and a `cd` before it that could not
                // be resolved never moved it), so the target is also read from where the record started.
                out.insert(lexical(&base.join(target)));
                lexical(&cur.join(target))
            }
        };
        out.insert(next.clone());
        cur = next;
    }
}

/// Every path-looking piece of `text`: the whole text, each word, each quoted stretch (a path with spaces in it), and
/// each folder a `cd` in it leads to, a relative one read from `base`.
fn paths_in(text: &str, base: &Path, home: Option<&Path>, out: &mut std::collections::HashSet<PathBuf>) {
    if text.len() > MAX_TEXT {
        return;
    }
    out.extend(as_path(text, home));
    out.extend(text.split(|c: char| c.is_whitespace() || "\"'`;|&()<>=,".contains(c)).filter_map(|w| as_path(w, home)));
    out.extend(text.split(['"', '\'', '`']).filter(|s| s.contains(char::is_whitespace)).filter_map(|w| as_path(w, home)));
    // A word that climbs out of a folder (`git -C ../client log`, `ls ..\client`) is read from where the record started.
    out.extend(
        text.split(|c: char| c.is_whitespace() || "\"'`;|&()<>=,".contains(c))
            .filter(|w| w.starts_with("../") || w.starts_with("..\\"))
            .map(|w| lexical(&base.join(w.trim_end_matches(|c: char| ".,:;)]}".contains(c))))),
    );
    cd_targets(text, base, home, out);
}

/// The checkouts a chat worked in, from its transcript: every path found in any text of it (its `cwd`s, tool inputs,
/// shell commands and tool results alike, so a key a tool names differently is still seen), reduced to the nearest
/// existing folder and then to the folder holding its `.git`. A path with no checkout above it names none. A path
/// relative to a folder is not resolved, except a `cd` in a shell text, which is read from the `cwd` of its own record
/// and else from `fallback` (the folder the chat was launched in). `None` when there are more than [`MAX_ROOTS`].
pub(crate) fn touched_roots(jsonl: &str, fallback: &Path) -> Option<Vec<PathBuf>> {
    touched_roots_in(jsonl, fallback, dirs::home_dir().as_deref())
}

/// [`touched_roots`] with the home folder given (a test's own).
pub(crate) fn touched_roots_in(jsonl: &str, fallback: &Path, home: Option<&Path>) -> Option<Vec<PathBuf>> {
    fn collect(v: &serde_json::Value, base: &Path, home: Option<&Path>, out: &mut std::collections::HashSet<PathBuf>) {
        match v {
            serde_json::Value::String(s) => paths_in(s, base, home, out),
            serde_json::Value::Object(map) => map.values().for_each(|x| collect(x, base, home, out)),
            serde_json::Value::Array(items) => items.iter().for_each(|x| collect(x, base, home, out)),
            _ => {}
        }
    }
    let mut candidates = std::collections::HashSet::new();
    for line in jsonl.lines() {
        match serde_json::from_str::<serde_json::Value>(line) {
            Ok(v) => {
                // The folder the record says the chat was in; one that is not an absolute path says nothing.
                let base = v.get("cwd").and_then(serde_json::Value::as_str).and_then(|c| as_path(c, home)).unwrap_or_else(|| fallback.to_path_buf());
                collect(&v, &base, home, &mut candidates)
            }
            // A line that does not parse (cut off, nested too deep) is searched as raw text, never ignored.
            Err(_) => paths_in(line, fallback, home, &mut candidates),
        }
    }
    let mut roots = std::collections::BTreeSet::new();
    for path in candidates {
        if let Some(dir) = path.ancestors().find(|a| a.is_dir()) {
            roots.extend(checkout_root(dir));
        }
    }
    (roots.len() <= MAX_ROOTS).then(|| roots.into_iter().collect())
}

/// Why a chat launched in a folder is skipped, or None when it may be reviewed. Fails closed on every doubt.
///
/// A chat launched in a repository is judged by that repository's remotes, and then also by the checkouts its transcript
/// shows it worked in (`touched`, one `Folder` per checkout, None when the transcript could not be read or names too
/// many): one that is a client's, or that cannot be read, skips it. A chat launched outside every repository (Projects,
/// the home folder) says nothing by where it started, so it is judged by those checkouts alone, and with none of them a
/// repository known to be personal there is nothing to say it is not a client's.
pub(crate) fn skip_reason(
    list: &ClientList,
    own: impl FnOnce() -> Option<Folder>,
    touched: impl FnOnce() -> Option<Vec<Option<Folder>>>,
) -> Option<&'static str> {
    if list.broken {
        return Some("the client list is missing or unreadable");
    }
    if list.slugs.is_empty() {
        return None;
    }
    let launched_outside = match own() {
        None => return Some("git could not be run to find its repository"),
        Some(Folder::Repo(r)) if on_list(&list.slugs, &r) => return Some("a client's repository"),
        // A repository with no remote at all cannot be told from a client's clone whose remote was removed: unknown, so
        // skipped, never reviewed.
        Some(Folder::Repo(r)) if r.is_empty() => return Some("its repository has no remote to tell it from a client's"),
        Some(Folder::Repo(_) | Folder::Personal) => false,
        Some(Folder::NoRepo) => true,
    };
    let Some(found) = touched() else { return Some("its transcript could not be read, or names too many repositories") };
    let mut personal = false;
    for folder in found {
        match folder {
            None => return Some("git could not be run to find a repository it worked in"),
            Some(Folder::Repo(r)) if on_list(&list.slugs, &r) => return Some("it worked in a client's repository"),
            Some(Folder::Repo(r)) if r.is_empty() => return Some("it worked in a repository with no remote"),
            Some(Folder::Repo(_) | Folder::Personal) => personal = true,
            Some(Folder::NoRepo) => {}
        }
    }
    (launched_outside && !personal).then_some("it started outside a repository and worked in none that is known to be personal")
}
