//! `POST /hooks/brain/verify`: the brain's verbs `card-answer` and `import` ask the daemon whether it started them
//! (`daemon::brain::grants`, `docs/brain-click-contract.md`).
//!
//! The answer is `ok: true` once for a grant the daemon minted for exactly this run, and `ok: false` for everything
//! else, always with status 200 and `"daemon": "conductor"`: a verb that gets any answer at all knows a Conductor
//! daemon runs on this machine and then refuses to act without a grant, so a model that runs a verb by hand, or unsets
//! an environment variable, gets a refusal and not today's plain-terminal behaviour. The body names no chat and the
//! route reads nothing else.

use super::validated_json::ValidatedJson;
use crate::daemon::brain::grants;
use axum::{http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct VerifyBody {
    #[serde(default)]
    grant: String,
    #[serde(default)]
    bind: String,
}

pub(super) async fn on_brain_verify(ValidatedJson(body): ValidatedJson<VerifyBody>) -> impl IntoResponse {
    let ok = !body.grant.is_empty() && grants::redeem(&body.grant, &body.bind);
    (StatusCode::OK, Json(json!({ "ok": ok, "daemon": "conductor" })))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn ask(grant: &str, bind: &str) -> serde_json::Value {
        let resp = on_brain_verify(ValidatedJson(VerifyBody { grant: grant.into(), bind: bind.into() })).await.into_response();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    /// A caller with no grant, a guessed one or the right grant for another run learns only that a daemon is there.
    #[tokio::test]
    async fn only_the_grant_of_this_exact_run_is_ok_and_only_once() {
        let g = grants::mint("import\nagent\ncandidate\nabc");
        for (grant, bind) in [("", ""), ("guess", "import\nagent\ncandidate\nabc"), (g.token(), "import\nagent\nlive\nabc")] {
            let v = ask(grant, bind).await;
            assert_eq!((v["ok"].clone(), v["daemon"].clone()), (json!(false), json!("conductor")), "{grant:?}");
        }
        // The wrong bind above burned it.
        assert_eq!(ask(g.token(), "import\nagent\ncandidate\nabc").await["ok"], false);
        let g = grants::mint("import\nagent\ncandidate\nabc");
        assert_eq!(ask(g.token(), "import\nagent\ncandidate\nabc").await["ok"], true);
        assert_eq!(ask(g.token(), "import\nagent\ncandidate\nabc").await["ok"], false, "one use");
    }

    #[test]
    fn a_body_with_anything_else_is_not_read() {
        assert!(serde_json::from_str::<VerifyBody>(r#"{"grant":"a","bind":"b","chat":"x"}"#).is_err());
    }
}
