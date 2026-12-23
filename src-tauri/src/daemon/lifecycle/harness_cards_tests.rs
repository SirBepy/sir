//! The two cards a Google chat raises by itself (round G3a): the client-code notice and the
//! expired-login card. Cards are listed from the daemon's own prompt store, the way the window
//! reads them. `EXPIRED` is a process static, so every test uses its own account id.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use super::*;
use crate::accounts::{Account, AccountKind};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::TempDataDir;
use crate::harness::shim::AUTH_REQUIRED_TEXT;
use crate::types::{ProjectConfig, Settings};

fn account(id: &str, login_expired: bool) -> Account {
    Account {
        harness: Some(crate::accounts::model::HarnessConfig { login_expired, ..Default::default() }),
        id: id.into(),
        label: "Google".into(),
        colour: "#fff".into(),
        icon: "google".into(),
        config_dir: PathBuf::from("C:/cfg"),
        chrome_profile_dir: PathBuf::new(),
        email: String::new(),
        org_uuid: String::new(),
        subscription_tier: String::new(),
        created_at: "2026-12-23T00:00:00Z".into(),
        fleet_eligible: false,
        kind: AccountKind::Harness,
        endpoint: None,
    }
}

fn save(account: &Account) {
    crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), std::slice::from_ref(account)).unwrap();
}

fn stored(id: &str) -> crate::accounts::model::HarnessConfig {
    let all = crate::accounts::store::load(&crate::settings::paths::accounts_file().unwrap());
    all.into_iter().find(|a| a.id == id).and_then(|a| a.harness).expect("the stored harness account")
}

fn project(path: &str, group: Option<&str>) -> ProjectConfig {
    let mut p: ProjectConfig = serde_json::from_value(json!({
        "id": format!("p-{path}"), "path": path, "name": "proj", "created_at": "2026-12-23T00:00:00Z"
    }))
    .unwrap();
    p.payment_group = group.map(Into::into);
    p
}

struct Fx {
    st: Arc<DaemonState>,
    _data: TempDataDir,
}

/// A daemon with one project at `cwd` in `group`, and the chats named in `chats` live in it.
fn fx(cwd: &Path, group: Option<&str>, chats: &[&str]) -> Fx {
    let data = TempDataDir::new();
    let mut settings = Settings::default();
    settings.projects.push(project(&cwd.to_string_lossy(), group));
    let st = DaemonState::new(new_session_map(), SettingsCache::new(settings));
    for chat in chats {
        st.registry.upsert_interactive(chat, cwd, "proj", "2026-12-23T00:00:00Z");
    }
    Fx { st, _data: data }
}

async fn cards(st: &Arc<DaemonState>, kind: &str) -> Vec<Value> {
    st.list_prompts().await.into_iter().filter(|p| p["payload"]["card_kind"] == kind).collect()
}

/// The CCP end the pump hands the cards for one `result` line of the shim.
fn end_of(line: Value) -> crate::chat_core::ext::TurnEnd {
    use crate::chat_core::{drivers::claude::decode::ClaudeDecoder, event::CcpEvent};
    ClaudeDecoder::new_live()
        .decode_line(&line.to_string())
        .into_iter()
        .find_map(|e| if let CcpEvent::TurnEnd(end) = e { Some(end) } else { None })
        .expect("a result line decodes to a turn end")
}

fn expired_line() -> crate::chat_core::ext::TurnEnd {
    end_of(json!({"type": "result", "is_error": true, "result": AUTH_REQUIRED_TEXT}))
}

fn ok_line() -> crate::chat_core::ext::TurnEnd {
    end_of(json!({"type": "result", "is_error": false, "result": "hi"}))
}

// ---- the client-code notice ---------------------------------------------------

#[tokio::test]
async fn the_first_chat_in_a_client_project_raises_the_notice_once_and_a_second_raises_none() {
    let cwd = PathBuf::from("C:/clients/acme-g3a");
    let f = fx(&cwd, Some("client"), &["c-1", "c-2"]);
    let acc = account("g3a-once", false);
    save(&acc);

    warn_client_code_once(&f.st, &acc, &cwd, "c-1", None).await;
    let first = cards(&f.st, CLIENT_WARNING_KIND).await;
    assert_eq!(first.len(), 1, "{first:?}");
    assert_eq!(first[0]["payload"]["display_session_id"], "c-1");
    assert!(first[0].to_string().contains("client project"), "plain words, no setting key: {first:?}");
    assert_eq!(stored("g3a-once").client_warned.len(), 1);

    // The next spawn reads the account afresh, as `resolve_account` does.
    let again = crate::accounts::store::load(&crate::settings::paths::accounts_file().unwrap()).remove(0);
    warn_client_code_once(&f.st, &again, &cwd, "c-2", None).await;
    assert_eq!(cards(&f.st, CLIENT_WARNING_KIND).await.len(), 1, "the project is acknowledged: no second card");
}

#[tokio::test]
async fn a_personal_project_and_an_unknown_folder_raise_no_notice() {
    let cwd = PathBuf::from("C:/clients/personal-g3a");
    let f = fx(&cwd, None, &["p-1"]);
    let acc = account("g3a-personal", false);
    save(&acc);

    warn_client_code_once(&f.st, &acc, &cwd, "p-1", None).await;
    warn_client_code_once(&f.st, &acc, Path::new("C:/somewhere/else-g3a"), "p-1", None).await;
    assert!(cards(&f.st, CLIENT_WARNING_KIND).await.is_empty());
    assert!(stored("g3a-personal").client_warned.is_empty(), "nothing is recorded for a project that needed no warning");
}

#[tokio::test]
async fn two_client_projects_are_warned_separately() {
    let (a, b) = (PathBuf::from("C:/clients/one-g3a"), PathBuf::from("C:/clients/two-g3a"));
    let f = fx(&a, Some("client"), &["c-a", "c-b"]);
    let mut both = f.st.settings.snapshot();
    both.projects.push(project(&b.to_string_lossy(), Some("client")));
    f.st.settings.replace(both);
    let acc = account("g3a-two", false);
    save(&acc);

    warn_client_code_once(&f.st, &acc, &a, "c-a", None).await;
    let reread = crate::accounts::store::load(&crate::settings::paths::accounts_file().unwrap()).remove(0);
    warn_client_code_once(&f.st, &reread, &b, "c-b", None).await;
    assert_eq!(cards(&f.st, CLIENT_WARNING_KIND).await.len(), 2);
    assert_eq!(stored("g3a-two").client_warned.len(), 2);
}

/// A sub's notice is drawn in its main chat's window, as every daemon card about a sub is.
#[tokio::test]
async fn a_subs_notice_shows_in_its_main_chats_window() {
    let cwd = PathBuf::from("C:/clients/sub-g3a");
    let f = fx(&cwd, Some("client"), &["m-1", "s-1"]);
    f.st.registry.set_subchat_of("s-1", Some("m-1".into()));
    let acc = account("g3a-sub", false);
    save(&acc);

    warn_client_code_once(&f.st, &acc, &cwd, "s-1", Some("m-1")).await;
    let listed = cards(&f.st, CLIENT_WARNING_KIND).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0]["payload"]["display_session_id"], "m-1");
}

/// No window to show it in: the acknowledgement is taken back, so the next spawn raises it.
#[tokio::test]
async fn a_notice_that_could_not_be_raised_is_owed_again() {
    let cwd = PathBuf::from("C:/clients/nowindow-g3a");
    let f = fx(&cwd, Some("client"), &[]);
    let acc = account("g3a-owed", false);
    save(&acc);

    warn_client_code_once(&f.st, &acc, &cwd, "ghost", None).await;
    assert!(cards(&f.st, CLIENT_WARNING_KIND).await.is_empty());
    assert!(stored("g3a-owed").client_warned.is_empty(), "not acknowledged: no card was drawn");

    f.st.registry.upsert_interactive("ghost", &cwd, "proj", "2026-12-23T00:00:00Z");
    warn_client_code_once(&f.st, &acc, &cwd, "ghost", None).await;
    assert_eq!(cards(&f.st, CLIENT_WARNING_KIND).await.len(), 1);
}

// ---- the expired login --------------------------------------------------------

#[tokio::test]
async fn an_expired_login_flags_the_account_and_raises_one_card_however_often_it_fails() {
    let cwd = PathBuf::from("C:/proj/exp-g3a");
    let f = fx(&cwd, None, &["e-1", "e-2"]);
    save(&account("g3a-exp", false));

    on_turn_end(&f.st, "g3a-exp", "e-1", &expired_line(), true).await;
    on_turn_end(&f.st, "g3a-exp", "e-2", &expired_line(), true).await;
    let listed = cards(&f.st, LOGIN_EXPIRED_KIND).await;
    assert_eq!(listed.len(), 1, "one card per outage: {listed:?}");
    assert_eq!(listed[0]["payload"]["display_session_id"], "e-1");
    assert!(listed[0].to_string().contains("agy"), "{listed:?}");
    assert!(stored("g3a-exp").login_expired, "the flag survives a restart");
}

#[tokio::test]
async fn a_subs_expired_login_card_shows_in_its_main_chats_window() {
    let cwd = PathBuf::from("C:/proj/expsub-g3a");
    let f = fx(&cwd, None, &["xm-1", "xs-1"]);
    f.st.registry.set_subchat_of("xs-1", Some("xm-1".into()));
    save(&account("g3a-expsub", false));

    on_turn_end(&f.st, "g3a-expsub", "xs-1", &expired_line(), true).await;
    let listed = cards(&f.st, LOGIN_EXPIRED_KIND).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0]["payload"]["display_session_id"], "xm-1");
}

#[tokio::test]
async fn a_good_turn_clears_the_flag_and_takes_the_card_away_and_a_later_outage_asks_again() {
    let cwd = PathBuf::from("C:/proj/clear-g3a");
    let f = fx(&cwd, None, &["k-1"]);
    save(&account("g3a-clear", false));

    on_turn_end(&f.st, "g3a-clear", "k-1", &expired_line(), true).await;
    assert_eq!(cards(&f.st, LOGIN_EXPIRED_KIND).await.len(), 1);

    // A turn that was interrupted, refused or not live proves nothing about the login.
    on_turn_end(&f.st, "g3a-clear", "k-1", &ok_line(), false).await;
    assert_eq!(cards(&f.st, LOGIN_EXPIRED_KIND).await.len(), 1);
    assert!(stored("g3a-clear").login_expired);
    // Neither does a failure that is not the expired login.
    let other = end_of(json!({"type": "result", "is_error": true, "result": "Usage limit reached"}));
    on_turn_end(&f.st, "g3a-clear", "k-1", &other, true).await;
    assert_eq!(cards(&f.st, LOGIN_EXPIRED_KIND).await.len(), 1);

    on_turn_end(&f.st, "g3a-clear", "k-1", &ok_line(), true).await;
    assert!(cards(&f.st, LOGIN_EXPIRED_KIND).await.is_empty(), "the card goes with the first good turn");
    assert!(!stored("g3a-clear").login_expired);

    on_turn_end(&f.st, "g3a-clear", "k-1", &expired_line(), true).await;
    assert_eq!(cards(&f.st, LOGIN_EXPIRED_KIND).await.len(), 1, "a new outage asks again");
}

/// The daemon restarted while signed out: the first spawn takes the flag back, and the first
/// good turn clears it on disk even though no card was raised in this run.
#[tokio::test]
async fn a_flag_set_before_a_restart_is_cleared_by_the_next_good_turn() {
    let cwd = PathBuf::from("C:/proj/restart-g3a");
    let f = fx(&cwd, None, &["r-1"]);
    let flagged = account("g3a-restart", true);
    save(&flagged);
    assert!(!interested("g3a-restart", &ok_line()), "nothing remembered yet");

    remember_if_expired(&flagged);
    assert!(interested("g3a-restart", &ok_line()));
    on_turn_end(&f.st, "g3a-restart", "r-1", &ok_line(), true).await;
    assert!(!stored("g3a-restart").login_expired);
    assert!(cards(&f.st, LOGIN_EXPIRED_KIND).await.is_empty());
    assert!(!interested("g3a-restart", &ok_line()), "forgotten once cleared");
}

/// `QUEUE` and `READING` are process statics and a task reads the oldest job of any test, so the
/// tests that use the queue run one at a time (each test's runtime ends with its test).
static QUEUE_TESTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The pump hands lines over synchronously and each is read by a task that runs later, in any
/// order: lines of two chats of one account (a failure, then another chat's good turn) must be
/// read in the order they were handed over, so the later good turn ends the outage.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lines_are_read_in_the_order_they_were_handed_over() {
    let _one_at_a_time = QUEUE_TESTS.lock().await;
    let cwd = PathBuf::from("C:/proj/order-g3a");
    let f = fx(&cwd, None, &["o-1", "o-2"]);
    save(&account("g3a-order", false));

    for round in 0..5 {
        // The pump's own check runs first, on each line.
        assert!(interested("g3a-order", &expired_line()));
        enqueue(&f.st, "g3a-order", "o-1", &expired_line(), true);
        assert!(interested("g3a-order", &ok_line()), "a good turn seen before the failure is read is not skipped");
        enqueue(&f.st, "g3a-order", "o-2", &ok_line(), true);
        // Wait for the end state itself: the set entry goes first, the card and the flag after it.
        for _ in 0..300 {
            if !interested("g3a-order", &ok_line()) && cards(&f.st, LOGIN_EXPIRED_KIND).await.is_empty() && !stored("g3a-order").login_expired {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(cards(&f.st, LOGIN_EXPIRED_KIND).await.is_empty(), "round {round}: the later good turn ended the outage");
        assert!(!stored("g3a-order").login_expired, "round {round}");
    }
}

/// A good turn read while a failure of the same account is queued behind it leaves the set entry
/// alone: the failure is newer, and the pump must not skip the good turns that follow it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_good_turn_read_before_a_queued_failure_keeps_the_account_in_the_set() {
    let _one_at_a_time = QUEUE_TESTS.lock().await;
    let cwd = PathBuf::from("C:/proj/queued-g3a");
    let f = fx(&cwd, None, &["q-1", "q-2"]);
    save(&account("g3a-queued", false));

    let hold = READING.lock().await; // nothing is read until it is released
    assert!(interested("g3a-queued", &expired_line()));
    enqueue(&f.st, "g3a-queued", "q-1", &expired_line(), true);
    on_turn_end(&f.st, "g3a-queued", "q-2", &ok_line(), true).await;
    assert!(interested("g3a-queued", &ok_line()), "the entry the failure made is still there");
    drop(hold);

    // The card shows in the list before its id is stored: wait for the stored id.
    for _ in 0..300 {
        if with_expired(|m| m.get("g3a-queued").is_some_and(|c| c.is_some())) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(cards(&f.st, LOGIN_EXPIRED_KIND).await.len(), 1, "the queued failure was read afterwards and raised its card");
    on_turn_end(&f.st, "g3a-queued", "q-2", &ok_line(), true).await;
    assert!(cards(&f.st, LOGIN_EXPIRED_KIND).await.is_empty());
}

/// A notice whose acknowledgement could not be saved is still raised, once per run of the daemon,
/// and is raised again when its card could not be drawn.
#[test]
fn an_unsaved_acknowledgement_is_still_warned_once_per_run() {
    assert!(first_unrecorded_this_run("g3a-unsaved", "c:/clients/x"));
    assert!(!first_unrecorded_this_run("g3a-unsaved", "c:/clients/x"));
    assert!(first_unrecorded_this_run("g3a-unsaved", "c:/clients/y"), "another project is warned separately");
    forget_unrecorded("g3a-unsaved", "c:/clients/x");
    assert!(first_unrecorded_this_run("g3a-unsaved", "c:/clients/x"), "a notice that drew no card is owed again");
}

#[test]
fn a_healthy_accounts_result_lines_are_of_no_interest() {
    assert!(!interested("g3a-healthy", &ok_line()));
    assert!(interested("g3a-healthy", &expired_line()));
}
