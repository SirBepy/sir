//! `/hooks/voice-report`: the `voice_report` MCP tool of a voice-notes sub. The route only hands
//! the call to `voice_inbox::report::submit`, which refuses anything but a voice sub and checks
//! every claim against the transcripts. Every refusal is an `ok:false` naming the fix.

use super::rejected_sends;
use super::validated_json::ValidatedJson;
use super::HookCtx;
use axum::{extract::State as AxState, http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize, Default)]
pub(super) struct VoiceReportBody {
    session_id: String,
    #[serde(default)]
    notes: Value,
}

pub(super) async fn on_voice_report(AxState(ctx): AxState<Arc<HookCtx>>, ValidatedJson(body): ValidatedJson<VoiceReportBody>) -> impl IntoResponse {
    super::mark_mcp_tool_used(&ctx, &body.session_id);
    match crate::daemon::voice_inbox::report::submit(&ctx.state, &body.session_id, &json!({ "notes": body.notes })).await {
        Ok(message) => (StatusCode::OK, Json(json!({"ok": true, "message": message}))),
        Err(e) => rejected_sends::reply("/hooks/voice-report", &body.session_id, e),
    }
}
