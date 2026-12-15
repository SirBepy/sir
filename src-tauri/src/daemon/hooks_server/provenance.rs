//! `POST /hooks/provenance?session_id=<tracking id>`: who wrote the prompt a
//! `UserPromptSubmit` hook just saw (`daemon::provenance`). Read only.
//!
//! The chat is named by the URL alone, baked into the `CC_PROVENANCE_URL` env var of
//! the chat's own child (`lifecycle::spawn`); a field of the body never names it, or a
//! model could ask about another chat's ledger by editing a payload. A nested `claude`
//! run a chat starts from Bash inherits the URL, and its prompt is in nobody's ledger,
//! so it reads `unknown`. The caller treats `unknown`, and the daemon being down, as
//! program text.

use super::validated_json::ValidatedJson;
use super::HookCtx;
use axum::{extract::Query, extract::State as AxState, http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

/// A prompt bigger than this is not Joe typing; a larger body is refused by the router.
pub(super) const BODY_LIMIT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
pub(super) struct ProvenanceQuery {
    #[serde(default)]
    session_id: String,
}

#[derive(Deserialize)]
pub(super) struct ProvenanceBody {
    /// The hook payload's `prompt`. The rest of the payload (the CLI's own session id,
    /// transcript path) is ignored: none of it names a chat.
    #[serde(default)]
    prompt: String,
    /// The highest delivered `seq` the caller has already taken in. The route lists only later ones and
    /// never marks any as listed (`provenance::lookup_after`), so another caller or a timed-out hook
    /// cannot use up what the real hook has not read yet.
    #[serde(default)]
    after_seq: u64,
}

pub(super) async fn on_provenance(
    AxState(_ctx): AxState<Arc<HookCtx>>,
    Query(q): Query<ProvenanceQuery>,
    ValidatedJson(body): ValidatedJson<ProvenanceBody>,
) -> impl IntoResponse {
    let v = crate::daemon::provenance::lookup_after(&q.session_id, &body.prompt, body.after_seq);
    let delivered: Vec<_> = v.delivered.iter().map(|(seq, typed)| json!({ "seq": seq, "typed": typed })).collect();
    (StatusCode::OK, Json(json!({ "source": v.source, "typed": v.typed, "seq": v.seq, "delivered": delivered })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::provenance as ledger;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::state::DaemonState;
    use crate::types::Settings;

    fn ctx() -> Arc<HookCtx> {
        Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) })
    }

    async fn ask(chat: &str, prompt: &str) -> serde_json::Value {
        let resp = on_provenance(
            AxState(ctx()),
            Query(ProvenanceQuery { session_id: chat.to_string() }),
            ValidatedJson(ProvenanceBody { prompt: prompt.to_string(), after_seq: 0 }),
        )
        .await
        .into_response();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn the_route_answers_from_the_ledger_of_the_chat_in_the_url_only() {
        ledger::announce("pv-route-a", "ship the footer", "ship the footer");
        ledger::stamp("pv-route-a", "ship the footer", "ship the footer", false, None);
        let own = ask("pv-route-a", "ship the footer").await;
        assert_eq!(own["source"], "typed");
        assert_eq!(own["typed"], "ship the footer");
        // Another chat's id, and an empty one, never read this chat's entry.
        assert_eq!(ask("pv-route-b", "ship the footer").await["source"], "unknown");
        assert_eq!(ask("", "ship the footer").await["source"], "unknown");
    }

    /// Finding 3 of the Phase 3 review, through the route: whoever asks (the real hook, a model's own curl, a hook that
    /// timed out) leaves the list where it was, and only `after_seq` moves what a caller is told.
    #[tokio::test]
    async fn asking_for_the_delivered_list_never_drains_it() {
        let chat = "pv-route-drain";
        ledger::announce_held(chat, &[crate::types::chat::ContentBlock::Text { text: "also: use tabs".into() }]);
        ledger::on_delivered(chat, &["also: use tabs".to_string()]);
        for _ in 0..3 {
            let v = ask(chat, "anything").await;
            assert_eq!(v["delivered"], json!([{ "seq": 1, "typed": "also: use tabs" }]));
        }
        let resp = on_provenance(
            AxState(ctx()),
            Query(ProvenanceQuery { session_id: chat.into() }),
            ValidatedJson(ProvenanceBody { prompt: "next".into(), after_seq: 1 }),
        )
        .await
        .into_response();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["delivered"], json!([]), "past what the caller has taken in");
    }

    /// The body's own `session_id` is ignored: the id comes from the URL.
    #[tokio::test]
    async fn a_session_id_in_the_body_names_nothing() {
        ledger::announce("pv-route-c", "words", "words");
        ledger::stamp("pv-route-c", "words", "words", false, None);
        let body: ProvenanceBody = serde_json::from_str(r#"{"prompt":"words","session_id":"pv-route-c"}"#).unwrap();
        let resp = on_provenance(
            AxState(ctx()),
            Query(ProvenanceQuery { session_id: "pv-route-other".into() }),
            ValidatedJson(body),
        )
        .await
        .into_response();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["source"], "unknown");
    }
}
