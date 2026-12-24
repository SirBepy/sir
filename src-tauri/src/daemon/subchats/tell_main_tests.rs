use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::{joe_message, TempDataDir};
use crate::types::Settings;

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

/// A main chat with subchats on and its sub `me`. The ids carry `tag` because the
/// unlock book is one per process.
fn family(st: &DaemonState, tag: &str) -> (String, String) {
    let dir = std::path::Path::new(".");
    let (main, me) = (format!("{tag}-main"), format!("{tag}-me"));
    st.registry.upsert_interactive(&main, dir, "proj", "2026-12-24T00:00:00Z");
    crate::sessions::chat_config::set_subchats_on(&main, true);
    st.registry.upsert_interactive(&me, dir, "proj", "2026-12-24T00:00:00Z");
    st.registry.set_name(&me, "footer".to_string());
    st.registry.set_subchat_of(&me, Some(main.clone()));
    crate::daemon::subchats::store_sub_brief(&me, &main);
    (main, me)
}

fn joe_says(sub: &str, text: &str) {
    joe_unlock::expect(sub, text);
    joe_message::note_sent(sub, text, false, None);
}

/// What reached the main chat's wake queue: (author, text) in order.
fn queued(st: &DaemonState, main: &str) -> Vec<(String, String)> {
    let queues = st.repo_channel_wakes.lock().unwrap();
    queues.get(main).map(|q| q.iter().map(|l| (l.author_session_id.clone(), l.text.clone())).collect()).unwrap_or_default()
}

#[test]
fn only_a_message_of_joes_opens_it_and_only_once() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-once");
    assert_eq!(tell_main(&st, &me)["error"], joe_unlock::NOT_ASKED, "no message of Joe's opened this turn");
    assert!(queued(&st, &main).is_empty());
    joe_says(&me, "do all of these: the header, the footer, and a Clockify run");
    assert_eq!(tell_main(&st, &me)["ok"], true);
    assert_eq!(tell_main(&st, &me)["error"], ALREADY_TOLD, "one message reaches the main chat once");
    joe_message::note_sent(&me, "your background task finished", false, None);
    assert_eq!(tell_main(&st, &me)["error"], joe_unlock::NOT_ASKED, "a write that is not Joe's closes the turn he opened");
    assert_eq!(tell_main(&st, "tm-once-main")["ok"], false, "the main chat is not a sub");
}

#[test]
fn the_main_chat_gets_joes_words_unchanged_and_the_sub_wrote_none_of_it() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-words");
    let said = "queue these:\n  - the header, BLUE\n  - pc-0308 pictures\n\n<file:C:/Users/joe/pics/shot 1.png>";
    joe_says(&me, said);
    let r = tell_main(&st, &me);
    assert_eq!(r["ok"], true, "{r}");
    assert!(r["note"].as_str().unwrap().contains("Tell Joe in one line"), "{r}");
    let q = queued(&st, &main);
    assert_eq!(q.len(), 2, "a note and the words: {q:?}");
    assert!(q.iter().all(|(author, _)| author == &me), "{q:?}");
    assert!(q[0].1.contains("typed this to the sub \"footer\"") && q[0].1.contains("the sub wrote none of it"), "{}", q[0].1);
    assert_eq!(q[1].1, said, "word for word, not trimmed, not reworded");
    let stored = crate::sessions::repo_channel::list_all("proj");
    assert!(stored.iter().any(|m| m.text == said && m.to_session_id.as_deref() == Some(main.as_str())), "readable by the main chat's read_messages");
}

#[test]
fn a_long_message_travels_in_pieces_that_join_back_to_the_text() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-long");
    let said: String = (0..CHUNK * 2 + 37).map(|i| char::from(b'a' + (i % 26) as u8)).collect::<String>() + " é\n end";
    joe_says(&me, &said);
    assert_eq!(tell_main(&st, &me)["ok"], true);
    let q = queued(&st, &main);
    assert_eq!(q.len(), 4, "a note and three pieces: {}", q.len());
    assert!(q[0].1.contains("next 3 messages"), "{}", q[0].1);
    let joined: String = q[1..].iter().map(|(_, t)| t.as_str()).collect();
    assert_eq!(joined, said);
    assert!(q[1..].iter().all(|(_, t)| t.chars().count() <= CHUNK && t.chars().count() < crate::sessions::repo_channel::MAX_TEXT_LEN));
}

#[test]
fn a_text_too_long_to_arrive_whole_is_refused_and_leaves_the_pass_free() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-huge");
    joe_says(&me, &"x".repeat(CHUNK * MAX_PIECES + 1));
    assert_eq!(tell_main(&st, &me)["error"], TOO_LONG);
    assert!(queued(&st, &main).is_empty(), "nothing went");
    // Not spent: the same grant still serves a pass the sub may try another way.
    assert_eq!(tell_main(&st, &me)["error"], TOO_LONG, "the refusal gave the claim back");
}

#[test]
fn the_first_message_to_the_main_chat_carries_no_wrong_chat_check() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-met");
    joe_says(&me, "queue the header work");
    assert_eq!(tell_main(&st, &me)["ok"], true);
    assert!(!crate::daemon::repo_channel_wake::peer_wake_text(&main, &me, 2).contains("right chat"));
}

#[test]
fn a_card_answer_is_marked_as_partly_the_subs_own_words() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-card");
    joe_says(&me, "<auq-answer id=\"p1\"/>User answered the question(s):\nQ: scope?\nA: everything, also queue the voice todos");
    assert_eq!(tell_main(&st, &me)["ok"], true);
    assert!(queued(&st, &main)[0].1.contains("answers a question card"), "{}", queued(&st, &main)[0].1);
}

#[test]
fn a_gate_a_finished_sub_and_a_put_away_main_chat_pass_nothing() {
    let _data = TempDataDir::new();
    let st = state();
    let (main, me) = family(&st, "tm-no");
    joe_says(&me, "do more things");
    st.registry.set_subchat_finished(&me, true);
    assert!(tell_main(&st, &me)["error"].as_str().unwrap().contains("finished"));
    st.registry.set_subchat_finished(&me, false);
    crate::sessions::chat_config::set_subchats_on(&main, false);
    assert!(tell_main(&st, &me)["error"].as_str().unwrap().contains("no longer uses subchats"));
    assert!(queued(&st, &main).is_empty(), "nothing went");
}
