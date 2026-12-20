//! Overlap check at spawn: a new writing sub whose declared `files` meet the `files` of
//! another writer of the same main chat (running, queued, or finished with its commits
//! not landed yet) is reported to the main chat in the spawn result and to the new sub in
//! its first message. It only warns: the spawn goes on exactly as it would without the
//! check, nothing is stored, no card is drawn and nobody is woken.
//!
//! Everything compared is the main chat's own file lists (briefs), never a sub's text.

use super::tool::{label, status_word};
use super::{held, is_gate, is_sub, SubchatBrief};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::git::path_key;
use crate::daemon::subchats::spawn::{HoldPlan, SubPlan};
use crate::types::Instance;
use serde_json::{json, Value};

/// Files named per hit in the result and the first message.
const FILES_SHOWN: usize = 6;
const FILE_CAP: usize = 80;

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
    // Lowercased only for this check: `path_key` keeps case off Windows.
    let low = key.to_lowercase();
    // Lockfiles, README and CLAUDE.md are noise at any depth (`src-tauri/Cargo.lock`).
    let base = low.rsplit('/').next().unwrap_or(&low);
    let noise = NOISE_FILES.contains(&low.as_str()) || NOISE_NAMES.contains(&base) || NOISE_DIRS.iter().any(|d| low == *d || low.starts_with(&format!("{d}/")));
    (!noise).then_some(Pat { key, dir })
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

/// The other writers of `plan`'s main chat whose declared files meet the new sub's. Empty
/// for a reader, a gate, a brief that names no files, and when the new sub already waits
/// for or carries on the other one.
pub fn find(state: &DaemonState, plan: &SubPlan) -> Vec<Hit> {
    find_for(state, &plan.parent, &plan.brief, plan.hold.as_ref(), plan.continue_from.as_deref())
}

/// [`find`] on the plan's parts, so a test needs no spawn reservation.
fn find_for(state: &DaemonState, parent: &str, brief: &SubchatBrief, hold: Option<&HoldPlan>, continue_from: Option<&str>) -> Vec<Hit> {
    if brief.gate || !brief.writes || brief.files.is_empty() {
        return Vec::new();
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
        return Vec::new();
    }
    // Briefs name absolute paths: the main chat's checkout and every sub's own tree are
    // cut back to repo-relative.
    let mut roots: Vec<String> = state.registry.get(parent).map(|c| vec![path_key(&c.cwd.to_string_lossy())]).unwrap_or_default();
    for (_, b) in &others {
        if let Some(w) = &b.worktree_at {
            roots.extend([&w.repo, &w.path, &w.cwd].into_iter().filter(|p| !p.is_empty()).map(|p| path_key(p)));
        }
    }
    let pats = |files: &[String]| -> Vec<Pat> { files.iter().filter_map(|f| pattern(f, &roots)).collect() };
    let mine = pats(&brief.files);
    if mine.is_empty() {
        return Vec::new();
    }
    others
        .into_iter()
        .filter_map(|(i, b)| {
            let files = shared(&mine, &pats(&b.files));
            (!files.is_empty()).then(|| Hit {
                name: super::wake::safe_name(&label(&i)),
                id: i.session_id.clone(),
                state: status_word(&i),
                files,
            })
        })
        .collect()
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
        .map(|h| json!({"sub": h.name, "state": h.state, "from": "brief", "files": h.files.iter().take(FILES_SHOWN).map(|f| crate::util::text::flat_clip(f, FILE_CAP)).collect::<Vec<_>>()}))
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
    out.push_str("\nIf you need what that sub builds, call siblings with action wait naming it and end your turn. If you both must change the same lines, agree with it who builds the piece.");
    Some(out)
}

/// The same check across a run plan's own steps (R3).
pub mod plan;

#[cfg(test)]
mod tests;
