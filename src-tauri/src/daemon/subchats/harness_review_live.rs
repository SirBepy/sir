//! The real runners of a daemon-run review (`harness_review`). UNVERIFIED live: neither path has
//! run against a real account (a billed run, never started unattended); the parts that can be
//! tested without one (the argv, the user line) are in `harness_review_tests.rs`.

use super::harness_review::ReviewRequest;
use crate::accounts::model::HarnessDriver;
use crate::chat_core::drivers::acp::{open, refuse_all_permissions, system_prompt, AcpDecoder, AcpEnv, OpenParams};
use crate::chat_core::event::CcpEvent;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

/// A review that outlives this is killed and counted as not run.
const TIMEOUT: Duration = Duration::from_secs(8 * 60);

pub(super) async fn run(req: &ReviewRequest) -> Result<String, String> {
    if !req.route.account.is_harness() {
        return run_claude(req).await;
    }
    // The account's driver picks the runner, as it picks a chat's: a core account never runs the
    // shim, or a live proof of the core would be a proof of the shim.
    if req.route.account.harness.as_ref().is_some_and(|c| c.driver == HarnessDriver::Core) {
        run_core(req).await
    } else {
        run_google(req).await
    }
}

/// A Google (Harness) account on the in-process driver: the same guarded `agy acp` the shim
/// runs, opened in the daemon's own process with every permission refused (the reviewer has no
/// tool and no MCP config), one prompt, and the turn's closing text read back through the decoder
/// the chats use. UNVERIFIED live like `run_google`; the open and the turn are pinned against the
/// fake agent in `harness_review_tests.rs`.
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

/// The argv after the executable for a Google reviewer: the hidden shim mode first, then the
/// Claude-style flags it reads. No `--mcp-config`, so the model has no Conductor tool, and a
/// fresh session id, so nothing is resumed.
pub(super) fn shim_argv(session_id: &str, model: &str, effort: &str, system: &str) -> Vec<String> {
    ["--acp-shim", "--session-id", session_id, "--model", model, "--effort", effort, "--append-system-prompt", system]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// The one stdin line the shim reads as a user turn (Claude's stream-json shape).
pub(super) fn user_line(prompt: &str) -> String {
    json_line(&serde_json::json!({"type": "user", "message": {"role": "user", "content": prompt}}))
}

fn json_line(v: &serde_json::Value) -> String {
    format!("{v}\n")
}

/// A Google (Harness) account: the daemon's own executable in the shim mode, started the way a
/// Google chat is (`spawn_harness`: no metered variable, the account's config folder) but with no
/// MCP config and no `CC_SESSION_ID`, so it cannot reach a Conductor tool or raise a card. The
/// permission relay answers for an unknown session, which is UNVERIFIED here: the system text
/// tells the model it has no tool, and a tool call it makes anyway is a refusal at worst.
async fn run_google(req: &ReviewRequest) -> Result<String, String> {
    let work_dir = crate::settings::paths::data_dir().map_err(|e| e.to_string())?.join("sub-review");
    std::fs::create_dir_all(&work_dir).map_err(|e| format!("cannot create {}: {e}", work_dir.display()))?;
    let exe = std::env::current_exe().map_err(|e| format!("cannot find the app's own executable: {e}"))?;
    let session_id = uuid::Uuid::new_v4().to_string();
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(shim_argv(&session_id, &req.route.model, &req.route.effort, &req.system))
        .current_dir(&work_dir)
        .env("CLAUDE_CONFIG_DIR", &req.route.account.config_dir)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    for name in crate::chat::billing_harness::NEVER_IN_CHILD {
        cmd.env_remove(name);
    }
    crate::util::process::hide_console_tokio(&mut cmd);
    cmd.kill_on_drop(true);
    let work = async {
        let mut child = cmd.spawn().map_err(|e| format!("cannot start the Google reviewer: {e}"))?;
        crate::util::process::guard_orphan_tree(&child);
        let mut stdin = child.stdin.take().ok_or("the Google reviewer has no stdin")?;
        stdin.write_all(user_line(&req.prompt).as_bytes()).await.map_err(|e| format!("cannot send the diff: {e}"))?;
        let stdout = child.stdout.take().ok_or("the Google reviewer has no stdout")?;
        let stderr = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut s = String::new();
            if let Some(mut se) = stderr {
                let _ = se.read_to_string(&mut s).await;
            }
            s
        });
        let mut result = None;
        let mut lines = BufReader::new(stdout).lines();
        while let Some(line) = lines.next_line().await.map_err(|e| format!("cannot read the reviewer's output: {e}"))? {
            if let Some(r) = crate::ask::sidecar::parse_ask_result_line(&line) {
                result = Some(r);
                // The turn is over: closing stdin lets the shim end instead of waiting for more.
                break;
            }
        }
        drop(stdin);
        let _ = child.kill().await;
        let stderr_out = stderr_task.await.unwrap_or_default();
        let result = result.ok_or_else(|| format!("the Google reviewer returned no result: {}", stderr_out.trim()))?;
        if result.is_error || result.text.trim().is_empty() {
            return Err(format!("the Google reviewer failed: {}", result.text.trim()));
        }
        Ok(result.text)
    };
    match tokio::time::timeout(TIMEOUT, work).await {
        Ok(r) => r,
        Err(_) => Err(format!("the Google reviewer took longer than {}s", TIMEOUT.as_secs())),
    }
}
