//! `/reminders/write`: HTTP half of the `remind_me` MCP tool. The claimed `session_id` is untrusted and
//! checked against the registry by `reminders::create_from_tool`. The outcome rides in the body at `200 OK`
//! like every MCP route here, so a refusal reaches the model as a readable reason. Nothing on this route
//! starts a turn: it writes one row of the reminders file.

use super::rejected_sends;
use super::validated_json::ValidatedJson;
use super::HookCtx;
use crate::daemon::reminders::create_from_tool;
use axum::{extract::State as AxState, http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
pub(super) struct RemindBody {
    session_id: String,
    #[serde(default)]
    text: Option<String>,
    // Option, not a bare default: `#[serde(default)]` covers a missing key, not an explicit null.
    #[serde(default)]
    topic: Option<String>,
    #[serde(default)]
    in_minutes: Option<i64>,
    #[serde(default)]
    at: Option<String>,
}

pub(super) async fn on_remind_me(
    AxState(ctx): AxState<Arc<HookCtx>>,
    ValidatedJson(body): ValidatedJson<RemindBody>,
) -> impl IntoResponse {
    super::mark_mcp_tool_used(&ctx, &body.session_id);
    let out = create_from_tool(
        &ctx.state,
        &body.session_id,
        body.text.as_deref().unwrap_or_default(),
        body.topic.as_deref().unwrap_or_default(),
        body.in_minutes,
        body.at.as_deref(),
    );
    if out["ok"] == false {
        return rejected_sends::reply("/reminders/write", &body.session_id, out["error"].as_str().unwrap_or("refused"));
    }
    (StatusCode::OK, Json(out))
}
