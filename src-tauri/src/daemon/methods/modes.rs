//! The mode popup's RPCs (docs/architecture/modes-sleep.md): `set_mode`, `mode_preview`, `mode_log` and
//! `undo_mode_entry`. `set_mode` and `mode_preview` (and `get_mode`, `methods/gaming_mode.rs`) are phone-only rows of
//! `remote_transport_table::TRANSPORT_TABLE`: Joe's own phone may switch the mode, a paired machine never may. `mode_log` and
//! `undo_mode_entry` stay desktop-pipe only (pinned by `the_mode_switch_is_phone_only_and_the_log_and_undo_stay_desktop_only`
//! there), because the popup does not use them and an undo reopens a card Sleep answered.
//!
//! `set_mode` is the only door that can start Sleep with the daemon-acting flags: a request through it is
//! in-app (`ModeRequest::for_mode_id` sets `in_app`), which `POST /hooks/mode` can never be.

use crate::daemon::modes::{self, mode_log, preview, ModeRequest, AWAY, GAMING, NORMAL, SLEEP};
use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// The log rows `mode_log` answers: enough for a night, never the whole file.
const LOG_ROWS: usize = 120;

fn params<T: serde::de::DeserializeOwned>(p: Option<Value>) -> Result<T, RpcError> {
    serde_json::from_value(p.unwrap_or(Value::Null)).map_err(|e| RpcError::invalid_params(e.to_string()))
}

pub fn register_modes(router: &mut Router, state: Arc<DaemonState>) {
    let s = state.clone();
    router.register("set_mode", move |p, _ctx| {
        let state = s.clone();
        async move {
            #[derive(Deserialize)]
            struct P {
                mode: String,
                #[serde(default)]
                until: Option<String>,
            }
            let p: P = params(p)?;
            set_mode(&state, &p.mode, p.until).await.map(|m| modes::state_json(&m)).map_err(RpcError::invalid_params)
        }
    });

    let s = state.clone();
    router.register("mode_preview", move |p, _ctx| {
        let state = s.clone();
        async move {
            #[derive(Deserialize)]
            struct P {
                mode: String,
            }
            let p: P = params(p)?;
            let out = preview::preview(&p.mode, &state.registry.list(), &state.settings.snapshot());
            Ok(serde_json::to_value(out).unwrap_or(Value::Null))
        }
    });

    router.register("mode_log", move |_p, _ctx| async move {
        let rows = tokio::task::spawn_blocking(|| {
            let mut rows = mode_log::all();
            let skip = rows.len().saturating_sub(LOG_ROWS);
            rows.drain(..skip);
            rows.reverse();
            rows
        })
        .await
        .map_err(|e| RpcError::internal(e.to_string()))?;
        Ok(json!({ "rows": rows }))
    });

    router.register("undo_mode_entry", move |p, _ctx| {
        let state = state.clone();
        async move {
            #[derive(Deserialize)]
            struct P {
                row_id: String,
            }
            let p: P = params(p)?;
            crate::daemon::sleep::undo_row(&state, &p.row_id).await.map_err(RpcError::invalid_params)?;
            Ok(json!({ "ok": true }))
        }
    });
}

/// Switches to `mode` as Joe's own pick (`set_by: "joe"`). Sleep switched on by hand acts (the flags come
/// from the in-app definition); Gaming goes through the tray's toggle so its rows and park stay in step.
pub(crate) async fn set_mode(state: &Arc<DaemonState>, mode: &str, until: Option<String>) -> Result<modes::ModeState, String> {
    match mode {
        GAMING => {
            let s = state.clone();
            tokio::task::spawn_blocking(move || modes::set_gaming(&s, true)).await.map_err(|e| e.to_string())?;
        }
        NORMAL => {
            modes::apply(state, ModeRequest::clear()).await?;
        }
        SLEEP | AWAY => {
            let req = ModeRequest::for_mode_id(mode, until, true, "joe").ok_or("no such mode")?;
            modes::apply(state, req).await?;
        }
        other => return Err(format!("unknown mode \"{other}\": use normal, gaming, sleep or away")),
    }
    tokio::task::spawn_blocking(modes::current).await.map_err(|e| e.to_string())
}
