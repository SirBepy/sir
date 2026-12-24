//! The real runners of a daemon-run review (`harness_review`): a Claude account runs a lean
//! `claude -p` call, a Google one the in-process ACP driver. The parts that can be tested without
//! a real account are in `harness_review_tests.rs`.

use super::harness_review::ReviewRequest;
use crate::chat_core::drivers::acp::{open, refuse_all_permissions, system_prompt, AcpDecoder, AcpEnv, OpenParams};
use crate::chat_core::event::CcpEvent;
use std::time::Duration;

/// A review that outlives this is killed and counted as not run.
const TIMEOUT: Duration = Duration::from_secs(8 * 60);

pub(super) async fn run(req: &ReviewRequest) -> Result<String, String> {
    if !req.route.account.is_harness() {
        return run_claude(req).await;
    }
    run_core(req).await
}

/// A Google (Harness) account on the in-process driver: the same guarded `agy acp` a Google
/// chat runs, opened in the daemon's own process with every permission refused (the reviewer has no
/// tool and no MCP config), one prompt, and the turn's closing text read back through the decoder
/// the chats use. The open and the turn are pinned against the fake agent in
/// `harness_review_tests.rs`.
async fn run_core(req: &ReviewRequest) -> Result<String, String> {
    let work_dir = crate::settings::paths::data_dir().map_err(|e| e.to_string())?.join("sub-review");
    std::fs::create_dir_all(&work_dir).map_err(|e| format!("cannot create {}: {e}", work_dir.display()))?;
    let session_id = uuid::Uuid::new_v4().to_string();
    let config_dir = std::path::PathBuf::from(&req.route.account.config_dir);
    let env = AcpEnv::guarded_from_process(config_dir.clone(), work_dir.clone(), &session_id)?;
    run_core_in(&env, req, &session_id, &config_dir, &work_dir).await
}

/// [`run_core`] over an env a test supplies.
pub(super) async fn run_core_in(
    env: &AcpEnv,
    req: &ReviewRequest,
    session_id: &str,
    config_dir: &std::path::Path,
    work_dir: &std::path::Path,
) -> Result<String, String> {
    let home = dirs::home_dir().unwrap_or_default();
    let append = system_prompt(&home, config_dir, work_dir, Some(&req.system), "");
    let params = OpenParams {
        session_id,
        resume: false,
        model: Some(req.route.model.as_str()),
        effort: Some(req.route.effort.as_str()),
        append: &append,
        mcp: &[],
    };
    let mut opened = open(env, params, refuse_all_permissions()).await.map_err(|e| format!("the Google reviewer could not open: {}", e.text))?;
    let agy = opened.agy_session_id.clone();
    let mut drift: Option<String> = None;
    let turn = async {
        let mut dec = AcpDecoder::new(Vec::new());
        let mut events = dec.begin_turn();
        let started = std::time::Instant::now();
        let reply = {
            let fut = opened.client.prompt_blocks(&agy, vec![serde_json::json!({"type": "text", "text": req.prompt})]);
            tokio::pin!(fut);
            loop {
                tokio::select! {
                    biased;
                    r = &mut fut => break r,
                    Some(u) = opened.updates.recv() => {
                        events.extend(dec.update(u));
                        // A mode switch lets agy's calls skip the refuse-all handler: stop it now.
                        if let Some(m) = dec.take_mode_drift() {
                            drift.get_or_insert(m);
                            opened.client.kill().await;
                        }
                    }
                }
            }
        };
        while let Ok(u) = opened.updates.try_recv() {
            events.extend(dec.update(u));
        }
        if let Some(m) = dec.take_mode_drift() {
            drift.get_or_insert(m);
        }
        events.extend(dec.finish_turn(reply, started.elapsed().as_millis() as u64));
        events.into_iter().find_map(|e| match e {
            CcpEvent::TurnEnd(end) => Some(end),
            _ => None,
        })
    };
    let ended = tokio::time::timeout(TIMEOUT, turn).await;
    opened.client.kill().await;
    if let Some(mode) = drift {
        return Err(format!("the Google reviewer failed: Antigravity switched itself to its `{mode}` mode"));
    }
    match ended {
        Err(_) => Err(format!("the Google reviewer took longer than {}s", TIMEOUT.as_secs())),
        Ok(None) => Err("the Google reviewer returned no result.".to_string()),
        Ok(Some(end)) if end.is_error || end.result_text.trim().is_empty() => Err(format!("the Google reviewer failed: {}", end.result_text.trim())),
        Ok(Some(end)) => Ok(end.result_text),
    }
}

/// A Claude subscription account: one `claude -p` call with no tool, hook, MCP server or session
/// log (`lean_call`), run in a scratch folder so no repo file can steer it.
async fn run_claude(req: &ReviewRequest) -> Result<String, String> {
    let work_dir = crate::settings::paths::data_dir().map_err(|e| e.to_string())?.join("sub-review");
    let call = crate::daemon::lean_call::LeanCall {
        work_dir: &work_dir,
        name: "sub-review",
        purpose: "the daemon-run review of a sub",
        model: &req.route.model,
        effort: &req.route.effort,
        timeout: TIMEOUT,
    };
    crate::daemon::lean_call::run_on(&req.route.account, &call, &req.system, &req.prompt)
        .await
        .map_err(|e| match e {
            crate::daemon::lean_call::LeanError::Unavailable(m) | crate::daemon::lean_call::LeanError::Failed(m) => m,
        })
}
