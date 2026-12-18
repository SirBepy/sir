//! `Router` wiring for the draft-message RPCs. Handler logic lives in the
//! parent `drafts_store` module; this file only parses params and dispatches.

use super::{list_message_drafts, set_draft_body, set_draft_state, set_draft_version};
use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde_json::Value;
use std::sync::Arc;

pub fn register_drafts_store(router: &mut Router, state: Arc<DaemonState>) {
    #[derive(serde::Deserialize)]
    struct SessionOnly {
        session_id: String,
    }

    {
        let state = state.clone();
        router.register("list_message_drafts", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: SessionOnly = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                list_message_drafts(&state, &p.session_id).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_draft_body", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    id: String,
                    #[serde(default)]
                    recipient: String,
                    body: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                set_draft_body(&state, &p.session_id, &p.id, &p.recipient, &p.body).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_draft_version", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    id: String,
                    #[serde(default)]
                    recipient: String,
                    n: u32,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                set_draft_version(&state, &p.session_id, &p.id, &p.recipient, p.n).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        // Joe's click on Send: posts the shown version through the API broker (`send.rs`). The transport is
        // read from the connection, never from the params, and `send.rs` refuses all but the desktop and the phone.
        router.register("send_message_draft", move |params, ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    id: String,
                    #[serde(default)]
                    recipient: String,
                    version: u32,
                    client_msg_id: String,
                    ticket: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let p = super::send::SendParams { session_id: p.session_id, id: p.id, recipient: p.recipient, version: p.version, client_msg_id: p.client_msg_id, ticket: p.ticket };
                super::send::send_message_draft_in(None, &state, &ctx.transport, p).await.map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        // Joe's click on "Send after Claude checks": arms one wording for the chat's `checked` answer (`check.rs`).
        router.register("arm_draft_send", move |params, ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    id: String,
                    #[serde(default)]
                    recipient: String,
                    #[serde(default)]
                    version: u32,
                    #[serde(default)]
                    ticket: String,
                    #[serde(default)]
                    disarm: bool,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let p = super::check::ArmParams { session_id: p.session_id, id: p.id, recipient: p.recipient, version: p.version, ticket: p.ticket, disarm: p.disarm };
                super::check::arm_draft_send_in(None, &state, &ctx.transport, p).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_draft_state", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    id: String,
                    state: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                set_draft_state(&state, &p.session_id, &p.id, &p.state).map_err(RpcError::internal)
            }
        });
    }
}
