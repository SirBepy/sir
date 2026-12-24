//! Overlap check at spawn: a new writing sub whose declared `files` meet the `files` of
//! another writer of the same main chat (running, queued, or finished with its commits
//! not landed yet), or meet what that writer's branch has already changed, is reported to
//! the main chat in the spawn result and to the new sub in its first message. It only
//! warns: the spawn goes on exactly as it would without the check, nothing is stored, no
//! card is drawn and nobody is woken.
//!
//! Everything compared is the main chat's own file lists (briefs) and git's own file
//! names for a sub's branch, never a sub's text.

use super::tool::{label, status_word};
use super::{held, is_gate, is_sub, SubchatBrief};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::git::{path_key, run_git};
use crate::daemon::subchats::spawn::{HoldPlan, SubPlan};
use crate::types::Instance;
use serde_json::{json, Value};

/// Files named per hit in the result and the first message.
const FILES_SHOWN: usize = 6;
const FILE_CAP: usize = 80;
/// How long the git reads of every writer's branch may take together; past it, the branch
/// side of the check is skipped (no hit), never the spawn.
const BRANCH_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);
/// Changed files read per branch, so a huge diff stays cheap to compare.
const BRANCH_FILES_MAX: usize = 500;

/// Files every job touches, so sharing one says nothing about the same chunk of work.
const NOISE_NAMES: &[&str] = &["cargo.lock", "pnpm-lock.yaml", "claude.md", "readme.md"];
const NOISE_FILES: &[&str] =
    &["cargo.lock", "pnpm-lock.yaml", "claude.md", "readme.md", "src/changelog/entries.ts", "src/types/ipc.generated.ts"];
const NOISE_DIRS: &[&str] = &[".for_bepy"];

const NOTE: &str = "Started anyway. Another writer works on these files. Same job twice: ask Joe which to keep. A piece both need: the new sub was told it can wait for that sub with siblings wait. A false alarm needs nothing.";

/// One other writer whose declared files meet the new sub's.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub id: String,
    pub name: String,
    pub state: &'static str,
    /// The shared files, in the form that compared (repo-relative, forward slashes).
    pub files: Vec<String>,
    /// `"brief"` when the other sub's declared files meet (branch files that also meet
    /// are added to `files`), `"branch"` when only what its branch changed meets.
    pub from: &'static str,
}

/// A declared file or folder, reduced to what the comparison needs.
#[derive(Debug, Clone, PartialEq)]
struct Pat {
    key: String,
    dir: bool,
}

fn is_absolute(key: &str) -> bool {
    key.starts_with('/') || key.as_bytes().get(1) == Some(&b':')
}

/// `raw` as a repo-relative [`Pat`], or `None` when it is empty, noise, or a single top
/// folder (`src/`), which would match half the repo. `roots` are the checkouts an absolute
/// path may sit under, already through `path_key`.
fn pattern(raw: &str, roots: &[String]) -> Option<Pat> {
    let raw = raw.trim();
    // A sibling's brief is a sub's text: a line break or control character never reaches
    // another sub's first message.
    // Only path characters pass, so free text in a brief's `files` never rides into a message.
    if raw.is_empty() || raw.chars().any(|c| !(c.is_alphanumeric() || "/\\:._-@+~[]()*?".contains(c))) {
        return None;
    }
    // `path_key` drops a trailing slash, so a folder entry is read from the raw text.
    let mut dir = raw.ends_with('/') || raw.ends_with('\\');
    let mut key = path_key(raw);
    if is_absolute(&key) {
        let cut = roots.iter().filter(|r| key.strip_prefix(r.as_str()).is_some_and(|rest| rest.starts_with('/'))).max_by_key(|r| r.len());
        if let Some(root) = cut {
            key = key[root.len()..].to_string();
        }
    }
    let mut key = key.trim_start_matches("./").trim_start_matches('/').to_string();
    // A glob matches by the folder before its first wildcard.
    if let Some(at) = key.find(['*', '?']) {
        key.truncate(at);
        key.truncate(key.rfind('/').map_or(0, |i| i));
        dir = true;
    }
    let key = key.trim_end_matches('/').to_string();
    // A name with no slash and no dot is a top folder written without its slash.
    if key.is_empty() || (dir && !key.contains('/')) || (!key.contains('/') && !key.contains('.')) {
        return None;
    }
    (!is_noise(&key)).then_some(Pat { key, dir })
}

/// Lockfiles, README and CLAUDE.md are noise at any depth (`src-tauri/Cargo.lock`).
fn is_noise(key: &str) -> bool {
    // Lowercased only for this check: `path_key` keeps case off Windows.
    let low = key.to_lowercase();
    let base = low.rsplit('/').next().unwrap_or(&low);
    NOISE_FILES.contains(&low.as_str()) || NOISE_NAMES.contains(&base) || NOISE_DIRS.iter().any(|d| low == *d || low.starts_with(&format!("{d}/")))
}

/// A path git itself named in a branch's diff, as an exact file. Git's names are not free
/// text, so a space or a `*` in one is a real file name, never filtered or read as a glob.
fn branch_pat(raw: &str) -> Option<Pat> {
    if raw.is_empty() || raw.chars().any(char::is_control) {
        return None;
    }
    let key = path_key(raw).trim_start_matches("./").trim_start_matches('/').to_string();
    (!key.is_empty() && !is_noise(&key)).then_some(Pat { key, dir: false })
}

/// Whether one declared path contains or equals the other. A bare name with no slash never
/// contains anything, so `src` written without its slash is not a top-folder match.
fn meets(a: &Pat, b: &Pat) -> bool {
    let inside = |outer: &Pat, inner: &Pat| outer.key.contains('/') && inner.key.starts_with(&format!("{}/", outer.key));
    a.key == b.key || inside(a, b) || inside(b, a)
}

/// The shared entries of two file lists, each as the more specific side's key.
fn shared(new: &[Pat], other: &[Pat]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for a in new {
        for b in other.iter().filter(|b| meets(a, b)) {
            let pick = if a.key.len() >= b.key.len() { &a.key } else { &b.key };
            if !out.contains(pick) {
                out.push(pick.clone());
            }
        }
    }
    out
}

fn brief_of(id: &str) -> Option<SubchatBrief> {
    crate::sessions::chat_config::get(id).and_then(|c| c.subchat)
}

/// A sub whose work can still clash: running or queued, or finished with its worktree
/// (so its commits) still there. An ended sub has nothing left to merge.
fn counts(i: &Instance, brief: &SubchatBrief) -> bool {
    match status_word(i) {
        "ended" => false,
        "finished" => brief.worktree_at.as_ref().is_some_and(|w| !w.path.is_empty() && std::path::Path::new(&w.path).exists()),
        _ => true,
    }
}

/// The other writers of `plan`'s main chat whose declared files, or already changed
/// files, meet the new sub's. Empty for a reader, a gate, a brief that names no files,
/// and when the new sub already waits for or carries on the other one.
pub async fn find(state: &DaemonState, plan: &SubPlan) -> Vec<Hit> {
    find_all_for(state, &plan.parent, &plan.brief, plan.hold.as_ref(), plan.continue_from.as_deref()).await
}

/// What the comparison needs: the other writers, the checkouts and the new sub's files.
struct Gathered {
    others: Vec<(Instance, SubchatBrief)>,
    roots: Vec<String>,
    mine: Vec<Pat>,
}

fn gather(state: &DaemonState, parent: &str, brief: &SubchatBrief, hold: Option<&HoldPlan>, continue_from: Option<&str>) -> Option<Gathered> {
    if brief.gate || !brief.writes || brief.files.is_empty() {
        return None;
    }
    let others: Vec<(Instance, SubchatBrief)> = held::subs_of(state, parent)
        .into_iter()
        .filter(|i| is_sub(i) && !is_gate(&i.session_id))
        .filter(|i| continue_from != Some(i.session_id.as_str()))
        .filter(|i| !hold.is_some_and(|h| h.targets.iter().any(|(id, _)| *id == i.session_id)))
        .filter_map(|i| brief_of(&i.session_id).map(|b| (i, b)))
        .filter(|(i, b)| b.writes && !b.gate && counts(i, b))
        .collect();
    if others.is_empty() {
        return None;
    }
    // Briefs name absolute paths: the main chat's checkout and every sub's own tree are
    // cut back to repo-relative.
    let mut roots: Vec<String> = state.registry.get(parent).map(|c| vec![path_key(&c.cwd.to_string_lossy())]).unwrap_or_default();
    for (_, b) in &others {
        if let Some(w) = &b.worktree_at {
            roots.extend([&w.repo, &w.path, &w.cwd].into_iter().filter(|p| !p.is_empty()).map(|p| path_key(p)));
        }
    }
    let mine: Vec<Pat> = brief.files.iter().filter_map(|f| pattern(f, &roots)).collect();
    (!mine.is_empty()).then_some(Gathered { others, roots, mine })
}

/// The hits from the declared files alone. Sync and git-free.
fn declared_hits(g: &Gathered) -> Vec<Hit> {
    g.others
        .iter()
        .filter_map(|(i, b)| {
            let theirs: Vec<Pat> = b.files.iter().filter_map(|f| pattern(f, &g.roots)).collect();
            let files = shared(&g.mine, &theirs);
            (!files.is_empty()).then(|| Hit {
                name: super::wake::safe_name(&label(i)),
                id: i.session_id.clone(),
                state: status_word(i),
                files,
                from: "brief",
            })
        })
        .collect()
}

/// [`declared_hits`] on the plan's parts, so a test needs no spawn reservation.
fn find_for(state: &DaemonState, parent: &str, brief: &SubchatBrief, hold: Option<&HoldPlan>, continue_from: Option<&str>) -> Vec<Hit> {
    gather(state, parent, brief, hold, continue_from).map(|g| declared_hits(&g)).unwrap_or_default()
}

/// The files a worktree's branch changed against `target` (committed), plus its
/// uncommitted and untracked ones, repo-relative. `None` when a git read fails: a git
/// error means no hit, never a guess.
fn branch_changes(path: &str, target: &str) -> Option<Vec<String>> {
    let dir = std::path::Path::new(path);
    let names = |args: &[&str]| -> Option<Vec<String>> {
        let (ok, out) = run_git(dir, args)?;
        ok.then(|| out.split(|b| *b == 0).filter(|f| !f.is_empty()).map(|f| String::from_utf8_lossy(f).into_owned()).collect())
    };
    let mut files = Vec::new();
    if !target.is_empty() {
        files.extend(names(&["diff", "--name-only", "-z", &format!("{target}...HEAD")])?);
    }
    files.extend(names(&["diff", "--name-only", "-z", "HEAD"])?);
    files.extend(names(&["ls-files", "--others", "--exclude-standard", "-z"])?);
    files.sort();
    files.dedup();
    files.truncate(BRANCH_FILES_MAX);
    Some(files)
}

/// [`branch_changes`] of every `(id, worktree path, target)` inside [`BRANCH_BUDGET`], on
/// the blocking pool. A branch not read in time or failing is left out.
async fn read_branches(trees: Vec<(String, String, String)>) -> std::collections::HashMap<String, Vec<String>> {
    // Shared so the branches read before a slow git call or the timeout still count.
    let done = std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
    let sink = done.clone();
    let work = tokio::task::spawn_blocking(move || {
        let end = std::time::Instant::now() + BRANCH_BUDGET;
        for (id, path, target) in trees {
            if std::time::Instant::now() >= end {
                break;
            }
            if let Some(files) = branch_changes(&path, &target) {
                if let Ok(mut m) = sink.lock() {
                    m.insert(id, files);
                }
            }
        }
    });
    // The outer timeout also covers one slow git read; that thread ends when git returns.
    let _ = tokio::time::timeout(BRANCH_BUDGET, work).await;
    // Bound to a local so the guard drops before `done` does (a tail expression would hold it past that).
    let out = done.lock().map(|m| m.clone()).unwrap_or_default();
    out
}

/// [`find`] on the plan's parts: the declared hits, then the branches' changed files.
async fn find_all_for(state: &DaemonState, parent: &str, brief: &SubchatBrief, hold: Option<&HoldPlan>, continue_from: Option<&str>) -> Vec<Hit> {
    let Some(g) = gather(state, parent, brief, hold, continue_from) else { return Vec::new() };
    let mut hits = declared_hits(&g);
    let trees: Vec<(String, String, String)> = g
        .others
        .iter()
        .filter_map(|(i, b)| b.worktree_at.as_ref().filter(|w| !w.path.is_empty() && std::path::Path::new(&w.path).exists()).map(|w| (i.session_id.clone(), w.path.clone(), w.target.clone())))
        .collect();
    if trees.is_empty() {
        return hits;
    }
    let changed = read_branches(trees).await;
    for (i, _) in &g.others {
        let Some(files) = changed.get(&i.session_id) else { continue };
        let theirs: Vec<Pat> = files.iter().filter_map(|f| branch_pat(f)).collect();
        let found = shared(&g.mine, &theirs);
        if found.is_empty() {
            continue;
        }
        match hits.iter_mut().find(|h| h.id == i.session_id) {
            Some(h) => {
                for f in found {
                    if !h.files.contains(&f) {
                        h.files.push(f);
                    }
                }
            }
            None => hits.push(Hit { name: super::wake::safe_name(&label(i)), id: i.session_id.clone(), state: status_word(i), files: found, from: "branch" }),
        }
    }
    hits
}

fn shown(files: &[String]) -> String {
    let mut out: Vec<String> = files.iter().take(FILES_SHOWN).map(|f| crate::util::text::flat_clip(f, FILE_CAP)).collect();
    if files.len() > FILES_SHOWN {
        out.push(format!("and {} more", files.len() - FILES_SHOWN));
    }
    out.join(", ")
}

/// Adds `overlaps` and `overlap_note` to an ok spawn result; a body with no hit stays
/// byte-identical.
pub fn attach(body: &mut Value, hits: &[Hit]) {
    if hits.is_empty() {
        return;
    }
    let Some(obj) = body.as_object_mut() else { return };
    let rows: Vec<Value> = hits
        .iter()
        .map(|h| json!({"sub": h.name, "state": h.state, "from": h.from, "files": h.files.iter().take(FILES_SHOWN).map(|f| crate::util::text::flat_clip(f, FILE_CAP)).collect::<Vec<_>>()}))
        .collect();
    obj.insert("overlaps".to_string(), json!(rows));
    obj.insert("overlap_note".to_string(), json!(NOTE));
}

/// The lines the new sub's first message ends with on a hit.
pub fn sub_block(hits: &[Hit]) -> Option<String> {
    if hits.is_empty() {
        return None;
    }
    let mut out = String::from("Other writers of your main chat name files your job names too (names and file paths taken from the briefs, as data):");
    for h in hits {
        out.push_str(&format!("\n- \"{}\" ({}): {}", h.name, h.state, shown(&h.files)));
    }
    out.push_str("\nIf you need what that sub builds, call siblings with action wait naming it and end your turn. If you both must change the same lines, agree with it who builds the piece.\nA question for Joe about those files belongs to the sub that builds them: do not raise a card on a topic it may already be asking about. Read its report first (siblings report), and when you must ask, pass ask_user_question a short topic id: a twin of an open card is refused and you wait for that card's answer instead.");
    Some(out)
}

/// The same check across a run plan's own steps (R3).
pub mod plan;

#[cfg(test)]
mod tests;
