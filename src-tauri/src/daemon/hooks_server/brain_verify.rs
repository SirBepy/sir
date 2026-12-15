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

/// What the brain's rule-changing calls ask about. Anything else is refused: a new op is a change of the contract.
const OPS: [&str; 4] = ["ground", "promote", "end", "recover"];

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct VerifyOpBody {
    #[serde(default)]
    op: String,
    /// The card the call belongs to.
    #[serde(default)]
    card: String,
    /// The run's scope grant (`BRAIN_SCOPE_GRANT`); `recover` carries none.
    #[serde(default)]
    grant: String,
    /// `recover` only: the button or the words the journal says were chosen, which must be the click the daemon holds.
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    text: Option<String>,
}

/// `POST /hooks/brain/verify-op`: may this call that changes what the brain enforces go ahead? Always 200 with
/// `"daemon": "conductor"`, like [`on_brain_verify`], so an answer of any kind tells the caller a daemon runs here.
///
/// - `ground`, `promote`, `end`: ok while the scope grant of the `card-answer` run for this card is alive. The daemon
///   started that run for a click of Joe's, so a Python file that imports the brain's modules has no such grant.
/// - `recover`: ok while the daemon itself holds an unapplied click on this card AND the journal's `label` or `text` is
///   exactly that click's choice. Nothing the brain stored in its own folder counts; a real click, or a record this
///   daemon signed and read at boot, is what vouches for it.
pub(super) async fn on_brain_verify_op(ValidatedJson(body): ValidatedJson<VerifyOpBody>) -> impl IntoResponse {
    let ok = OPS.contains(&body.op.as_str())
        && crate::daemon::brain::cards::valid_id(&body.card)
        && match body.op.as_str() {
            "recover" => crate::daemon::brain::cards::click_owed(&body.card, body.label.as_deref(), body.text.as_deref()),
            _ => grants::check_scope(&body.grant, &body.card),
        };
    (StatusCode::OK, Json(json!({ "ok": ok, "daemon": "conductor" })))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn ask_op(op: &str, card: &str, grant: &str) -> serde_json::Value {
        ask_recover(op, card, grant, None, None).await
    }

    async fn ask_recover(op: &str, card: &str, grant: &str, label: Option<&str>, text: Option<&str>) -> serde_json::Value {
        let body = VerifyOpBody { op: op.into(), card: card.into(), grant: grant.into(), label: label.map(Into::into), text: text.map(Into::into) };
        let resp = on_brain_verify_op(ValidatedJson(body)).await.into_response();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    const CARD: &str = "card-0123456789";

    /// A Python file that imports the brain's modules has no scope grant, so it cannot make a rule live or end one.
    #[tokio::test]
    async fn a_rule_change_is_ok_only_for_the_card_answer_run_of_that_card() {
        let g = grants::mint_scope(CARD);
        for op in ["ground", "promote", "end"] {
            assert_eq!(ask_op(op, CARD, g.token()).await, json!({"ok": true, "daemon": "conductor"}), "{op}");
        }
        for (op, card, grant) in [
            ("ground", CARD, ""),
            ("ground", CARD, "guess"),
            ("ground", "not-a-card", g.token()),
            ("delete", CARD, g.token()),
            ("", CARD, g.token()),
        ] {
            let v = ask_op(op, card, grant).await;
            assert_eq!((v["ok"].clone(), v["daemon"].clone()), (json!(false), json!("conductor")), "{op} {card} {grant}");
        }
        // The right grant for another card burns it.
        assert_eq!(ask_op("promote", "card-abcdef0123", g.token()).await["ok"], false);
        assert_eq!(ask_op("promote", CARD, g.token()).await["ok"], false);
        // A run that ended leaves nothing to ask with.
        let g = grants::mint_scope(CARD);
        let token = g.token().to_string();
        drop(g);
        assert_eq!(ask_op("end", CARD, &token).await["ok"], false);
    }

    /// The brain's own journal is not proof: only a click the daemon holds is.
    #[tokio::test]
    async fn recover_is_ok_only_while_the_daemon_holds_the_click() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        assert_eq!(ask_recover("recover", CARD, "", Some("Keep it"), None).await["ok"], false, "no click, whatever the brain's journal says");
        crate::daemon::brain::cards::tests_hold_click(CARD);
        assert_eq!(ask_recover("recover", CARD, "", Some("Keep it"), None).await["ok"], true);
        assert_eq!(ask_recover("recover", "card-abcdef0123", "", Some("Keep it"), None).await["ok"], false, "another card");
        // A forged journal that names another choice than Joe's click gets nothing, and so does one that names none.
        assert_eq!(ask_recover("recover", CARD, "", Some("Make it a rule"), None).await["ok"], false, "another button");
        assert_eq!(ask_recover("recover", CARD, "", None, Some("Keep it")).await["ok"], false, "words are not the button");
        assert_eq!(ask_recover("recover", CARD, "", None, None).await["ok"], false, "no choice named");
        assert_eq!(ask_recover("recover", CARD, "", Some("Keep it"), Some("x")).await["ok"], false, "two choices named");
    }

    #[test]
    fn a_body_with_anything_else_is_not_read_by_verify_op() {
        assert!(serde_json::from_str::<VerifyOpBody>(r#"{"op":"ground","card":"card-0123456789","grant":"a","chat":"x"}"#).is_err());
    }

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
