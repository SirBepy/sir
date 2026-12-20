//! Overlap check for a run plan (R3): two writer steps of one plan that name the same files
//! with no `after` path between them are reported in the `run_plan` create and add result.
//! It only warns: the plan is stored and its lanes registered exactly as without the check.
//!
//! Only the plan's own text is compared (each step's declared `files`), through the same
//! matcher the spawn check uses, so the noise list and the folder and glob rules are one set.

use super::{pattern, shared, Pat, FILES_SHOWN, FILE_CAP};
use crate::daemon::subchats::git::path_key;
use crate::daemon::subchats::run::{Owner, Step};
use serde_json::{json, Value};
use std::collections::HashSet;

const NOTE: &str = "The plan is kept as written. These steps run at the same time and name the same files. Same job twice: drop one. A piece both need: make it its own step and give the others after it. A false alarm needs nothing.";

/// Two steps with no order between them that name the same files.
#[derive(Debug, Clone, PartialEq)]
pub struct PlanPair {
    pub a: String,
    pub b: String,
    /// The shared files, repo-relative with forward slashes.
    pub files: Vec<String>,
}

/// Whether `from` waits, directly or through other steps, for `to`.
fn waits_for(steps: &[Step], from: &str, to: &str) -> bool {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut todo: Vec<&str> = vec![from];
    while let Some(id) = todo.pop() {
        let Some(step) = steps.iter().find(|s| s.id == id) else { continue };
        for dep in &step.after {
            if dep == to {
                return true;
            }
            if seen.insert(dep.as_str()) {
                todo.push(dep.as_str());
            }
        }
    }
    false
}

/// A step that edits files and has a file list to compare. A gate, a reader, a main step
/// and one already done or skipped never clash: a finished step's commits may not have
/// landed yet, but that clash is the spawn check's (`find`), which a lane registered later
/// passes through.
fn declared(step: &Step, roots: &[String]) -> Option<Vec<Pat>> {
    let spec = step.spawn.as_ref()?;
    if step.owner != Owner::Sub || step.status.settled() || spec.gate == Some(true) || spec.writes != Some(true) {
        return None;
    }
    let pats: Vec<Pat> = spec.files.iter().flatten().filter_map(|f| pattern(f, roots)).collect();
    (!pats.is_empty()).then_some(pats)
}

/// The pairs among `steps` that share files with no `after` path either way, where at least
/// one of the two is in `new_ids` (a step an earlier call already reported is not reported
/// again). `roots` are the checkouts an absolute path may sit under.
pub fn find_pairs(steps: &[Step], new_ids: &HashSet<String>, roots: &[String]) -> Vec<PlanPair> {
    let roots: Vec<String> = roots.iter().map(|r| path_key(r)).collect();
    let writers: Vec<(&Step, Vec<Pat>)> = steps.iter().filter_map(|s| declared(s, &roots).map(|p| (s, p))).collect();
    let mut out = Vec::new();
    for (i, (a, pa)) in writers.iter().enumerate() {
        for (b, pb) in writers.iter().skip(i + 1) {
            if !new_ids.contains(&a.id) && !new_ids.contains(&b.id) {
                continue;
            }
            if waits_for(steps, &a.id, &b.id) || waits_for(steps, &b.id, &a.id) {
                continue;
            }
            let files = shared(pa, pb);
            if !files.is_empty() {
                out.push(PlanPair { a: a.id.clone(), b: b.id.clone(), files });
            }
        }
    }
    out
}

/// Adds `overlaps` and `overlap_note` to a create or add result; a body with no pair stays
/// byte-identical.
pub fn attach(body: &mut Value, pairs: &[PlanPair]) {
    if pairs.is_empty() {
        return;
    }
    let Some(obj) = body.as_object_mut() else { return };
    let rows: Vec<Value> = pairs
        .iter()
        .map(|p| json!({"steps": [p.a, p.b], "files": p.files.iter().take(FILES_SHOWN).map(|f| crate::util::text::flat_clip(f, FILE_CAP)).collect::<Vec<_>>()}))
        .collect();
    obj.insert("overlaps".to_string(), json!(rows));
    obj.insert("overlap_note".to_string(), json!(NOTE));
}

#[cfg(test)]
mod tests;
