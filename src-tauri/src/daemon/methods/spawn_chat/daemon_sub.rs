//! The start of a sub the daemon itself launches (`voice_inbox`), with no `spawn_chat` call
//! behind it. `subchats::spawn::plan_for_daemon` has already applied every rule of a main chat's
//! spawn; this is the other half: the same register-and-mark step `spawn_chat` ends with
//! (`adopt_spawned`), so the row, its link to the main chat, the stored brief and the first
//! message are made exactly as for any sub.
//!
//! Only the plain path is here: no `after` hold, no worktree and no writer slot, because a
//! daemon sub is read-only and starts at once.

use std::sync::Arc;

use super::{adopt_spawned, resolve_model_effort, Spawned};
use crate::daemon::lifecycle::{self, StartSessionParams};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::spawn::SubPlan;

/// Starts `plan`'s sub under the session id `sub_id` and returns it. The id is chosen by the
/// caller so a folder named after it (`voice_inbox::batch_dir`) exists before the child does.
/// The brief is stored before the launch: the launch reads the sub's role from the stored brief
/// (`subchats::role_launch`), which is what applies a locked kind's argv at the first start.
pub(crate) async fn spawn_daemon_sub(state: &Arc<DaemonState>, mut plan: SubPlan, sub_id: &str, name: &str) -> Result<String, String> {
    let main_id = plan.parent.clone();
    let main = state.registry.get(&main_id).ok_or_else(|| format!("main chat {main_id} is not running"))?;
    let inherited = crate::sessions::chat_config::get(&main_id).unwrap_or_default();
    let cwd = main.cwd.clone();
    let (model, effort) = resolve_model_effort(state, &cwd, Some(&plan.model), Some(&plan.effort), &inherited, false);
    let account_id = plan.account_id.clone().or_else(|| Some(inherited.account_id.clone()).filter(|a| !a.is_empty()));
    crate::sessions::chat_config::set_subchat(sub_id, Some(plan.brief.clone()));
    // The lock is applied from the stored brief at launch. A brief that did not store (or did not
    // read back as voice) would start an unlocked sub that reads transcripts, so it is not started.
    if plan.brief.voice && !crate::daemon::subchats::is_voice(sub_id) {
        crate::sessions::chat_config::set_subchat(sub_id, None);
        return Err("the voice sub's brief did not store, so it was not started".into());
    }
    let params = StartSessionParams {
        cwd: cwd.clone(),
        model: model.clone(),
        effort: effort.clone(),
        resume_id: None,
        account_id,
        fork: false,
        new_session_id: Some(sub_id.to_string()),
    };
    let session = match lifecycle::spawn_session_as(state, params, Some(&main_id)).await {
        Ok(s) => s,
        Err(e) => {
            crate::sessions::chat_config::set_subchat(sub_id, None);
            return Err(e.to_string());
        }
    };
    let sid = session.session_id.clone();
    let first_message = crate::daemon::subchats::siblings::with_start_block(state, &main_id, &sid, &plan.first_message);
    let first_send = async {
        // A brief the daemon wrote: never Joe's words (`daemon::provenance`).
        crate::daemon::provenance::announce_source(&sid, &first_message, crate::daemon::provenance::Source::Brief);
        lifecycle::send_message(&session, &first_message, false).await.map_err(|e| e.to_string())
    };
    let spawned = Spawned { sid: &sid, cwd: &cwd, model: &model, effort: &effort, account_id: &session.account_id };
    let mut sub = Some(plan);
    let adopted = adopt_spawned(state, &spawned, &main_id, Some(name), false, &inherited, &mut sub, first_send).await;
    if adopted.is_err() {
        // `adopt_spawned` ended the orphaned sub; the stored brief goes with it.
        crate::sessions::chat_config::set_subchat(sub_id, None);
    }
    adopted.map(|()| sid)
}
