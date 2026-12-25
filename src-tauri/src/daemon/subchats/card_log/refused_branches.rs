//! The branch behind each refused-merge Feed row (pc-2014 item 1).
//!
//! A [`Alert::RefusedMerge`] row is raised by `worktree::on_moved` after the sub left the sub
//! role, when its brief (and so `worktree::info_of`) is already cleared. The row's own sub id
//! can therefore no longer say whether the branch was merged since, and asking `has_unmerged`
//! for it would read "nothing unmerged" and retract a live row at once. So the move keeps the
//! tree's [`WorktreeInfo`] here, in `<data>/subchats/refused-branches.json`, and
//! [`settle_merged_refusals`] counts from that, off the async worker: once the branch holds
//! nothing its target lacks (Joe or the chat merged it by hand), every open row about it goes.
//!
//! Only a clean "0 commits ahead" is proof the work landed, or, for a branch that is gone
//! (merged by hand, then deleted), a target that holds the tip kept with it
//! ([`WorktreeInfo::tip`]). A gone branch kept with no tip (a row from an older build), or a
//! count git could not make, settles nothing. An entry is forgotten once its row is no longer
//! open anywhere and not held for a main chat either (the chat ended, the row was retracted).

use super::*;
use crate::daemon::subchats::brief::WorktreeInfo;

/// One kept branch. Every field has a default so a file an older or newer build wrote still loads.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RefusedBranch {
    #[serde(default)]
    pub sub_id: String,
    #[serde(default)]
    pub info: Option<WorktreeInfo>,
}

const BRANCHES_FILE: &str = "refused-branches.json";

pub(crate) fn branches_path(root: &Path) -> PathBuf {
    root.join("subchats").join(BRANCHES_FILE)
}

/// `Err` when the file exists but cannot be read now: a writer stops then, since replacing it
/// would drop every branch in it.
pub(crate) fn read_branches(root: &Path) -> std::io::Result<Vec<RefusedBranch>> {
    crate::daemon::subchats::jsonfile::read_list_guarded(&branches_path(root))
}

fn write_branches(root: &Path, list: &[RefusedBranch]) {
    let path = branches_path(root);
    if list.is_empty() {
        let _ = std::fs::remove_file(path);
    } else if let Err(e) = crate::daemon::subchats::jsonfile::write_json(&path, list) {
        log::warn!("subchats: could not keep the refused merge branches: {e}");
    }
}

/// Keeps `info` as the branch behind `sub_id`'s refused-merge row, replacing an older one.
pub(crate) fn keep_refused_branch_in(root: &Path, sub_id: &str, info: &WorktreeInfo) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(mut list) = read_branches(root) else { return };
    list.retain(|b| b.sub_id != sub_id);
    list.push(RefusedBranch { sub_id: sub_id.to_string(), info: Some(info.clone()) });
    write_branches(root, &list);
}

pub(crate) fn keep_refused_branch(sub_id: &str, info: &WorktreeInfo) {
    if let Some(root) = alert_root() {
        keep_refused_branch_in(&root, sub_id, info);
    }
}

/// Whether a refused-merge row about `sub_id` is open in any main chat's log, or held for one.
/// The caller holds [`LOG_LOCK`].
fn still_shown(root: &Path, sub_id: &str, held: &[HeldAlert]) -> bool {
    if held.iter().any(|h| h.sub_id == sub_id && h.alert == Alert::RefusedMerge.slug()) {
        return true;
    }
    let Ok(dir) = std::fs::read_dir(root.join("subchats")) else { return true };
    dir.flatten().any(|file| {
        let name = file.file_name().to_string_lossy().into_owned();
        name.strip_suffix(".cards.jsonl").is_some_and(|parent| read_in(root, parent).iter().any(|e| is_open(e, Alert::RefusedMerge, Some(sub_id))))
    })
}

/// Settles the refused-merge rows whose kept branch now holds nothing its target lacks, and
/// forgets the branches no open row needs any more. Returns how many rows it took down.
pub(crate) async fn settle_merged_refusals_in(root: &Path, state: &Arc<DaemonState>) -> usize {
    let kept: Vec<(String, WorktreeInfo)> = match read_branches(root) {
        Ok(list) => list.into_iter().filter_map(|b| Some((b.sub_id, b.info?))).collect(),
        Err(_) => return 0,
    };
    // `git rev-list` per branch: on the blocking pool, so the tick never holds a runtime worker.
    let merged: Vec<String> = if kept.is_empty() {
        Vec::new()
    } else {
        tokio::task::spawn_blocking(move || {
            kept.into_iter().filter(|(_, info)| crate::daemon::subchats::worktree::has_landed(info)).map(|(id, _)| id).collect()
        })
        .await
        .unwrap_or_default()
    };
    let mut settled = 0;
    for sub_id in &merged {
        let n = settle_sub_alert_everywhere_in(root, state, sub_id, Alert::RefusedMerge);
        if n > 0 {
            log::info!("subchats: the refused merge of {sub_id} landed by hand, took down {n} Feed row(s)");
        }
        settled += n;
    }
    let _guard = LOG_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(mut held) = read_held(root) else { return settled };
    let before = held.len();
    held.retain(|h| !(merged.contains(&h.sub_id) && h.alert == Alert::RefusedMerge.slug()));
    if held.len() != before {
        write_held(root, &held);
    }
    let Ok(list) = read_branches(root) else { return settled };
    // A merged branch whose row failed to come down is still shown, so it is kept and retried.
    let left: Vec<RefusedBranch> = list.iter().filter(|b| still_shown(root, &b.sub_id, &held)).cloned().collect();
    if left != list {
        write_branches(root, &left);
    }
    settled
}

/// [`settle_merged_refusals_in`] on the real data dir, at most once in five minutes: it reads
/// every card log.
pub async fn settle_merged_refusals(state: &Arc<DaemonState>) -> usize {
    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    let Some(root) = alert_root() else { return 0 };
    {
        let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
        if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(300)) {
            return 0;
        }
        *last = Some(std::time::Instant::now());
    }
    settle_merged_refusals_in(&root, state).await
}
