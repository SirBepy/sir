//! Opening a Google chat's `agy acp` session in the daemon's own process: start the agent,
//! `initialize`, resume or load or create the conversation, pin the `default` mode, apply the
//! chat's model and effort, and record the pair in the session map. The same steps, in the same
//! order and with the same texts, as `harness::shim::Shim::start`, built from the same library
//! parts (`harness::acp`, `harness::shim::{session_map, enter_default_mode, open_existing}`).
//! Read docs/architecture/harness-adapter.md ("Round K8a1").
//!
//! Not here: a turn (prompts, updates, the interrupt), the rules text, the MCP server list and
//! the permission relay. The caller hands the system prompt and the servers in; permission
//! requests are answered `cancelled` until the in-process `TurnHooks` (K8b1) take them, so the
//! driver can never approve a tool on its own.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;

use super::env::AcpEnv;
use crate::harness::acp::client::system_prompt_meta;
use crate::harness::acp::wire::{ConfigOption, McpServer, PermissionOutcome, SessionUpdate};
use crate::harness::acp::{AcpClient, AcpErrorKind, PermissionHandler};
use crate::harness::shim::session_map::{self, SessionRecord};
use crate::harness::shim::{drain_keeping_commands, enter_default_mode, error_text, open_existing, CUT_OFF_NOTE, FRESH_START_NOTE};

/// What a session's open needs from the caller.
pub struct OpenParams<'a> {
    /// The Conductor chat id: the key of the session map.
    pub session_id: &'a str,
    /// A plain resume (`--resume` without a fork). A fork is refused before any open.
    pub resume: bool,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// The system prompt append (rules text, the daemon's text, the harness note), built by the
    /// caller. Its fingerprint decides whether a resume sends it again.
    pub append: &'a str,
    pub mcp: &'a [McpServer],
}

/// A note the driver could not apply silently: the chat shows it as a `system` line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigNote {
    pub subtype: &'static str,
    pub text: String,
}

/// An open that failed: the text is what the chat shows as the error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenError {
    pub text: String,
    /// The agent's own error kind, when the failure came from it (`AuthRequired` raises the
    /// expired-login card).
    pub kind: Option<AcpErrorKind>,
}

impl OpenError {
    fn text(text: impl Into<String>) -> OpenError {
        OpenError { text: text.into(), kind: None }
    }

    fn acp(e: &crate::harness::acp::AcpError) -> OpenError {
        OpenError { text: error_text(e), kind: Some(e.kind.clone()) }
    }
}

/// A session that is open and in `default` mode.
pub struct Opened {
    pub client: AcpClient,
    pub updates: UnboundedReceiver<SessionUpdate>,
    pub agy_session_id: String,
    pub record: SessionRecord,
    /// Goes in front of the next prompt: a fresh conversation after a failed restore, or a turn
    /// cut off by a kill.
    pub note: Option<&'static str>,
    /// agy's slash commands, announced once at session start.
    pub commands: Option<Vec<Value>>,
    pub config_notes: Vec<ConfigNote>,
    config_dir: PathBuf,
    session_id: String,
}

impl Opened {
    /// Records whether a turn is running, so a kill mid-turn is told to the model next time.
    pub fn mark_turn(&mut self, open: bool) {
        self.record.turn_open = open;
        self.save_record();
    }

    fn save_record(&self) {
        if let Err(e) = session_map::save(&self.config_dir, &self.session_id, &self.record) {
            log::warn!("acp driver: cannot save the session map: {e}");
        }
    }
}

/// Answers every permission request `cancelled`: nothing is approved before the in-process
/// permission relay exists (K8b1), and a cancelled request is a refusal in ACP.
pub fn refuse_all_permissions() -> PermissionHandler {
    Arc::new(|_req| Box::pin(async { PermissionOutcome::Cancelled }))
}

/// Starts the agent and opens the chat's conversation. The mode is pinned to `default` before
/// the session map is saved or anything is returned, so no tool can run unasked.
pub async fn open(env: &AcpEnv, p: OpenParams<'_>, on_permission: PermissionHandler) -> Result<Opened, OpenError> {
    let cwd = env.cwd.to_string_lossy().into_owned();
    let hash = session_map::fingerprint(p.append);
    let (client, mut updates) = crate::harness::acp::AcpClient::spawn((env.agent)(), on_permission, env.timeouts)
        .map_err(|e| OpenError::text(format!("Could not start Antigravity (agy): {e}. Is it installed?")))?;
    if let Err(e) = client.initialize().await {
        client.kill().await;
        return Err(OpenError::acp(&e));
    }

    let mut record = if p.resume { session_map::load(&env.config_dir, p.session_id) } else { None };
    let mut note = None;
    let opened = match record.clone() {
        Some(rec) => {
            let changed = (rec.prompt_hash != hash).then(|| p.append.to_string());
            match open_existing(&client, &mut updates, &rec, &cwd, p.mcp, changed.as_ref()).await {
                Ok(Some(options)) => {
                    if rec.turn_open {
                        note = Some(CUT_OFF_NOTE);
                    }
                    Ok(Some((rec.agy_session_id.clone(), options)))
                }
                Ok(None) => Ok(None),
                Err(e) => Err(e),
            }
        }
        None => Ok(None),
    };
    let (agy_session_id, options) = match opened {
        Err(e) => {
            client.kill().await;
            return Err(OpenError::acp(&e));
        }
        Ok(Some(open)) => open,
        Ok(None) => {
            if p.resume {
                note = Some(FRESH_START_NOTE);
            }
            match client.new_session(&cwd, p.mcp, Some(system_prompt_meta(p.append))).await {
                Ok(setup) => {
                    record = Some(SessionRecord { agy_session_id: setup.session_id.clone(), prompt_hash: hash.clone(), turn_open: false });
                    (setup.session_id, setup.config_options)
                }
                Err(e) => {
                    client.kill().await;
                    return Err(OpenError::acp(&e));
                }
            }
        }
    };
    // Before the map is saved or a prompt sent: agy resets the mode on every resume, and a mode
    // that auto-approves would run tools without the relay.
    if let Err(text) = enter_default_mode(&client, &agy_session_id).await {
        client.kill().await;
        return Err(OpenError::text(text));
    }
    // The mode was read back as `default`, so what agy announced before that is stale; left
    // queued, the first turn would read it as a switch.
    let commands = drain_keeping_commands(&mut updates);
    let record = record.unwrap_or_else(|| SessionRecord { agy_session_id: agy_session_id.clone(), prompt_hash: hash, turn_open: false });
    if let Err(e) = session_map::save(&env.config_dir, p.session_id, &record) {
        log::warn!("acp driver: cannot save the session map: {e}");
    }
    let config_notes = apply_config(&client, &agy_session_id, &options, p.model, p.effort).await;
    Ok(Opened {
        client,
        updates,
        agy_session_id,
        record,
        note,
        commands,
        config_notes,
        config_dir: env.config_dir.clone(),
        session_id: p.session_id.to_string(),
    })
}

/// Model and effort come from the chat; mode, thought level and model reset on every resume
/// (S1-0 check 2), so this runs after each open. Only values the session's `configOptions` offer
/// are sent, `default` is the daemon's own sentinel and never sent, and a value agy does not
/// offer is a note and keeps agy's default.
async fn apply_config(
    client: &AcpClient,
    agy_session_id: &str,
    options: &[ConfigOption],
    model: Option<&str>,
    effort: Option<&str>,
) -> Vec<ConfigNote> {
    let mut notes = Vec::new();
    for (id, want) in [("model", model), ("thought_level", effort)] {
        let Some(want) = want.filter(|w| !w.is_empty() && *w != "default") else { continue };
        let Some(opt) = options.iter().find(|o| o.id == id) else { continue };
        if opt.current_value.as_deref() == Some(want) {
            continue;
        }
        if !opt.choices().iter().any(|c| c.value == want) {
            notes.push(ConfigNote { subtype: "model_unavailable", text: format!("{id} {want} is not offered by this account; keeping the default") });
            continue;
        }
        if let Err(e) = client.set_config_option(agy_session_id, id, want).await {
            notes.push(ConfigNote { subtype: "model_unavailable", text: format!("could not set {id} to {want}: {}", e.message) });
        }
    }
    notes
}
