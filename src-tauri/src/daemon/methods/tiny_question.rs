//! `respond_tiny_question`: the answer to a tiny yes/no (`ask_user_question` with
//! `kind: "yes_no"`, posted by `hooks_server::tiny_question`).
//!
//! A thin, strict door onto the one answer path every card uses
//! (`permission::respond_question_as`, which logs the decision through
//! `record_card_answer` and settles the card). `respond_question` forgives an id it
//! does not know, because a ghost card must be clearable; a Feed tap that names the
//! wrong card must instead be told so, and a typed reply must be kept as written.
//! So this method refuses, with `ok:false` and the fix named, an id that is not an
//! open tiny question, one that belongs to another chat, and an empty answer.
//!
//! Like any card, the answer reaches the model as the ordinary
//! `<auq-answer id="..."/>` message the client sends after this call; this method
//! only settles the card and writes the decision.

use crate::daemon::hooks_server::tiny_question::payload_is_tiny;
use crate::daemon::rpc::{RpcError, Router};
use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::sync::Arc;

/// Cap on a typed reply. Far past any sentence a person types into a tiny card; it
/// stops a pasted log from riding the decisions log.
const MAX_ANSWER_BYTES: usize = 8 * 1024;

/// `yes`/`no` in any case or spacing is the card's own button, answered with the
/// card's own labels; anything else is the typed reply, kept as written.
pub(crate) fn answer_text(answer: &str) -> String {
    match answer.trim().to_ascii_lowercase().as_str() {
        "yes" => "Yes".to_string(),
        "no" => "No".to_string(),
        _ => answer.trim().to_string(),
    }
}

fn refused(error: String) -> Value {
    json!({ "ok": false, "error": error })
}

/// The whole method, split out of the router closure so tests drive it directly.
pub(crate) async fn respond_tiny_question(
    state: &Arc<DaemonState>,
    request_id: &str,
    session_id: Option<&str>,
    answer: &str,
) -> Value {
    let Some(payload) = state.prompt_payload(request_id).await else {
        return refused(format!(
            "no open yes/no question has the id {request_id:?}: it was already answered or withdrawn, or the id is wrong. \
Take the id from the card in the Feed and send it again"
        ));
    };
    if state.prompt_event(request_id).await.as_deref() != Some("question-requested") || !payload_is_tiny(&payload) {
        return refused(format!(
            "{request_id:?} is not a yes/no question: answer an ordinary question card with respond_question"
        ));
    }
    let owner = payload["session_id"].as_str().unwrap_or_default();
    // A sub's card shows in its main chat, so a client that only knows the window it drew
    // the card in names that chat; the asker and the display chat both belong to this answer.
    let display = payload["display_session_id"].as_str().unwrap_or_default();
    if let Some(sid) = session_id.filter(|s| !s.is_empty()) {
        if sid != owner && sid != display {
            return refused(format!(
                "the yes/no question {request_id:?} belongs to another chat than {sid:?}: answer it from the chat that asked it"
            ));
        }
    }
    let text = answer_text(answer);
    if text.is_empty() {
        return refused("an empty answer: send yes, no, or the words you typed".to_string());
    }
    // A brain card's buttons are its own option labels, and words settle nothing on a card of choices (the brain
    // refuses them too): a typed reply would end the card with nothing applied, so it is refused with the card open.
    if let Some(choices) = payload["tiny_choices"].as_array() {
        if !choices.iter().any(|c| c.as_str() == Some(text.as_str())) {
            let names: Vec<&str> = choices.iter().filter_map(Value::as_str).collect();
            return refused(format!("this card takes one of its buttons ({}), not {text:?}: send one of them", names.join(", ")));
        }
    }
    if text.len() > MAX_ANSWER_BYTES {
        return refused(format!("the answer is {} bytes, over the {MAX_ANSWER_BYTES}-byte cap: shorten it", text.len()));
    }
    let Some(question) = payload["questions"][0]["question"].as_str() else {
        return refused(format!("the yes/no question {request_id:?} has no question text to answer"));
    };
    let delivered =
        super::permission::respond_question_as(state, request_id, json!({ question: text }), false, false).await;
    // A chat with no child keeps its card until the answer message wakes it, so an
    // answer can be accepted and the card still open.
    let settled = state.prompt_session_id(request_id).await.is_none();
    json!({ "ok": true, "answer": text, "delivered": delivered, "settled": settled })
}

pub(super) fn register(router: &mut Router, state: Arc<DaemonState>) {
    router.register("respond_tiny_question", move |params, _ctx| {
        let state = state.clone();
        async move {
            #[derive(serde::Deserialize)]
            struct Body {
                request_id: String,
                /// `yes`, `no`, or the typed reply.
                answer: String,
                /// The chat the card shows in, as the client knows it. Also what lets
                /// `machines/forward.rs` route a mirrored chat's answer to its host.
                #[serde(default)]
                session_id: Option<String>,
            }
            let b: Body = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|e| RpcError::invalid_params(e.to_string()))?;
            Ok(respond_tiny_question(&state, &b.request_id, b.session_id.as_deref(), &b.answer).await)
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    use std::path::Path;

    const ASKED: &str = "Push it now?";

    /// A main chat with a sub, so the answer has a decisions log to land in.
    fn world() -> Arc<DaemonState> {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        for (id, name) in [("tq-main", "main"), ("tq-sub", "push")] {
            st.registry.upsert_interactive(id, Path::new("."), "proj", "2026-12-12T00:00:00Z");
            st.registry.set_name(id, name.to_string());
        }
        st.registry.set_subchat_of("tq-sub", Some("tq-main".into()));
        st
    }

    async fn tiny(st: &Arc<DaemonState>, id: &str, session: &str) {
        let payload = json!({
            "id": id, "session_id": session, "tiny": true, "kind": "yes_no",
            "questions": [{"question": ASKED, "options": [{"label": "Yes"}, {"label": "No"}]}],
        });
        st.add_prompt(id, "question-requested", payload, true).await;
    }

    #[tokio::test]
    async fn yes_no_and_a_typed_reply_settle_the_card_and_land_in_the_decisions_log() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let st = world();
        for (id, said, logged) in [("a", "yes", "Yes"), ("b", " NO ", "No"), ("c", "only after lunch", "only after lunch")] {
            tiny(&st, id, "tq-sub").await;
            let out = respond_tiny_question(&st, id, Some("tq-sub"), said).await;
            assert_eq!(out["ok"], true, "{out}");
            assert_eq!(out["answer"], logged);
            assert_eq!(out["settled"], true, "the card is gone: {out}");
            assert!(st.prompt_payload(id).await.is_none());
            let log = crate::daemon::subchats::decisions::read_log("tq-main").expect("a decisions log");
            assert!(log.contains(&format!("Answer: {logged}")), "{logged:?} missing from\n{log}");
        }
        let log = crate::daemon::subchats::decisions::read_log("tq-main").unwrap();
        assert_eq!(log.matches(&format!("Question: {ASKED}")).count(), 3, "one entry per answer:\n{log}");
    }

    #[tokio::test]
    async fn the_chat_a_subs_card_shows_in_may_answer_it_but_a_stranger_may_not() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let st = world();
        st.add_prompt(
            "ts1",
            "question-requested",
            json!({"id": "ts1", "session_id": "tq-sub", "display_session_id": "tq-main", "tiny": true, "kind": "yes_no",
                   "questions": [{"question": ASKED}]}),
            true,
        )
        .await;
        let stranger = respond_tiny_question(&st, "ts1", Some("tq-other"), "yes").await;
        assert_eq!(stranger["ok"], false, "{stranger}");
        let shown_in = respond_tiny_question(&st, "ts1", Some("tq-main"), "yes").await;
        assert_eq!(shown_in["ok"], true, "{shown_in}");
    }

    #[tokio::test]
    async fn a_wrong_id_an_ordinary_card_another_chat_and_an_empty_answer_are_refused_naming_the_fix() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let st = world();
        tiny(&st, "t1", "tq-sub").await;
        st.add_prompt(
            "plain",
            "question-requested",
            json!({"session_id": "tq-sub", "questions": [{"question": "Which?"}]}),
            true,
        )
        .await;

        let ghost = respond_tiny_question(&st, "nope", None, "yes").await;
        assert_eq!(ghost["ok"], false);
        assert!(ghost["error"].as_str().unwrap().contains("Take the id from the card in the Feed"), "{ghost}");

        let ordinary = respond_tiny_question(&st, "plain", None, "yes").await;
        assert_eq!(ordinary["ok"], false);
        assert!(ordinary["error"].as_str().unwrap().contains("respond_question"), "{ordinary}");
        assert!(st.prompt_payload("plain").await.is_some(), "an ordinary card is left alone");

        let other = respond_tiny_question(&st, "t1", Some("someone-else"), "yes").await;
        assert_eq!(other["ok"], false);
        assert!(other["error"].as_str().unwrap().contains("belongs to another chat"), "{other}");

        let empty = respond_tiny_question(&st, "t1", Some("tq-sub"), "   ").await;
        assert_eq!(empty["ok"], false);
        assert!(empty["error"].as_str().unwrap().contains("send yes, no, or the words you typed"), "{empty}");
        let long = respond_tiny_question(&st, "t1", None, &"x".repeat(MAX_ANSWER_BYTES + 1)).await;
        assert_eq!(long["ok"], false);

        assert!(st.prompt_payload("t1").await.is_some(), "every refusal leaves the card open");
        assert!(crate::daemon::subchats::decisions::read_log("tq-main").is_none(), "and logs nothing");
    }

    /// A brain card's buttons are its own labels: any other answer is refused and the card stays open.
    #[tokio::test]
    async fn a_card_with_its_own_buttons_takes_only_those() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let st = world();
        st.add_prompt(
            "bc1",
            "question-requested",
            json!({"id": "bc1", "session_id": "tq-main", "tiny": true, "kind": "yes_no", "brain_card": "card-0123456789",
                   "tiny_choices": ["Keep it", "Drop it"], "questions": [{"question": "Keep it?"}]}),
            true,
        )
        .await;
        for refused in ["yes", "only after lunch", "keep it"] {
            let out = respond_tiny_question(&st, "bc1", Some("tq-main"), refused).await;
            assert_eq!(out["ok"], false, "{refused}: {out}");
            assert!(out["error"].as_str().unwrap().contains("Keep it, Drop it"), "{out}");
            assert!(st.prompt_payload("bc1").await.is_some(), "the card stays open");
        }
        let out = respond_tiny_question(&st, "bc1", Some("tq-main"), " Drop it ").await;
        assert_eq!(out["ok"], true, "{out}");
        assert_eq!(out["answer"], "Drop it");
    }

    /// The same method through the router, the way a phone or the desktop pipe calls it.
    #[tokio::test]
    async fn the_router_answers_ok_false_for_a_refusal_and_an_rpc_error_only_for_missing_params() {
        use crate::daemon::rpc::{ConnectionContext, Request};
        let st = world();
        let mut router = Router::new();
        register(&mut router, st.clone());
        let call = |params: Value| {
            let (tx, _rx) = tokio::sync::mpsc::channel(16);
            router.dispatch(Request { jsonrpc: "2.0".into(), id: json!(1), method: "respond_tiny_question".into(), params: Some(params) }, ConnectionContext::new(tx))
        };
        let refused = call(json!({"request_id": "nope", "answer": "yes"})).await;
        assert!(refused.error.is_none());
        assert_eq!(refused.result.unwrap()["ok"], false);
        assert_eq!(call(json!({"request_id": "nope"})).await.error.expect("missing answer").code, -32602);
    }
}
