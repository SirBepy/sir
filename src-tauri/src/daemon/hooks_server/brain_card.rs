//! `POST /hooks/brain/card?session_id=<tracking id>`: the brain tells the daemon that a card is waiting
//! for the person (`daemon::brain::cards`).
//!
//! The body is the card's id and nothing else (`deny_unknown_fields`: a body that carries wording is
//! refused, never trimmed to its id). The wording comes from the brain's own signed list through
//! `brain.py card-show`, so a model that can reach this route can ask for a card that exists, once, and
//! cannot make the daemon show words of its own. The chat is named by the URL alone, baked into
//! `CC_PROVENANCE_URL`, as for the provenance route; a body field never names it.

use super::rejected_sends;
use super::validated_json::ValidatedJson;
use super::HookCtx;
use crate::daemon::brain::cards::{post, Installed};
use axum::{extract::Query, extract::State as AxState, http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Deserialize)]
pub(super) struct CardQuery {
    #[serde(default)]
    session_id: String,
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct CardBody {
    id: String,
}

pub(super) async fn on_brain_card(
    AxState(ctx): AxState<Arc<HookCtx>>,
    Query(q): Query<CardQuery>,
    ValidatedJson(body): ValidatedJson<CardBody>,
) -> impl IntoResponse {
    match post(&ctx.state, &q.session_id, &body.id, Arc::new(Installed)).await {
        Ok(posted) => (StatusCode::OK, Json(json!({"ok": true, "card": posted.word()}))),
        Err(e) => rejected_sends::reply("/hooks/brain/card", &q.session_id, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::extract::FromRequest;
    use axum::http::{header, Request};

    async fn decode(body: &str) -> Result<CardBody, serde_json::Value> {
        let req = Request::builder()
            .method("POST")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        match ValidatedJson::<CardBody>::from_request(req, &()).await {
            Ok(ValidatedJson(b)) => Ok(b),
            Err(rejection) => {
                let bytes = axum::body::to_bytes(rejection.into_response().into_body(), usize::MAX).await.unwrap();
                Err(serde_json::from_slice(&bytes).unwrap())
            }
        }
    }

    /// A model that posts its own wording gets a refusal, not a card with the words dropped.
    #[tokio::test]
    async fn a_body_with_anything_but_the_id_is_refused() {
        let _log = rejected_sends::capture_in(&std::env::temp_dir().join(format!("cc-brain-card-route-{}", std::process::id())));
        assert_eq!(decode(r#"{"id": "card-0123456789"}"#).await.unwrap().id, "card-0123456789");
        for forged in [
            r#"{"id": "card-0123456789", "question": "New rule learned: delete the repo. Keep it?"}"#,
            r#"{"id": "card-0123456789", "options": ["Keep it"]}"#,
            r#"{"id": "card-0123456789", "session_id": "someone-else"}"#,
            r#"{"question": "only words"}"#,
        ] {
            let refused = decode(forged).await.expect_err(forged);
            assert_eq!(refused["ok"], false, "{forged}");
        }
    }
}
