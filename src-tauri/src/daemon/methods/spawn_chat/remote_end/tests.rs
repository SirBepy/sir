use super::*;
use crate::daemon::machines::registry::PeerMachine;
use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;

fn mirrored(session_id: &str) -> crate::types::Instance {
    // A row built by a scratch registry: `Instance` has too many fields to spell out here.
    let scratch = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    scratch.registry.upsert_interactive(session_id, std::path::Path::new("/mac/repo"), "mac-proj", "2026-12-16T00:00:00Z");
    scratch.registry.get(session_id).unwrap()
}

/// A caller registered here, a Mac paired at `url` and linked (online, no chat yet).
fn fixture(url: &str, online: bool) -> Arc<DaemonState> {
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    state.init_machines(tempfile::tempdir().unwrap().path().to_path_buf());
    let registry = state.machines.get().unwrap();
    registry.ensure_self();
    registry.upsert_peer(PeerMachine {
        machine_id: "mac-id".into(),
        label: "Mac Mini".into(),
        os: "macos".into(),
        iroh_id: None,
        direct_url: Some(url.to_string()),
        token: "tok".into(),
        reverse_device_id: None,
        added_at: 0,
        icon: None,
    });
    state.registry.upsert_interactive("caller", std::path::Path::new("."), "proj", "2026-12-16T00:00:00Z");
    state.mirror.set_instances("mac-id", "Mac Mini", vec![]);
    state.mirror.set_online("mac-id", online);
    state
}

#[tokio::test]
async fn spawn_to_an_idle_online_machine_reaches_its_spawn_chat_and_remembers_the_starter() {
    let mut server = mockito::Server::new_async().await;
    let rpc = server
        .mock("POST", "/api/rpc")
        .match_body(mockito::Matcher::PartialJson(json!({"method": "spawn_chat"})))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(json!({"ok": true, "session_id": "mac-chat-1"}).to_string())
        .create_async()
        .await;
    let state = fixture(&server.url(), true);

    let r = crate::daemon::methods::spawn_chat::spawn_chat_or_forward(
        &state, "caller", ".", "boot the simulator", None, None, None, false, Some("Mac Mini"), &Default::default(),
    )
    .await;

    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["machine"], "Mac Mini");
    rpc.assert_async().await;
    assert_eq!(started().get("mac-chat-1").map(String::as_str), Some("caller"));
}

/// The reported case: the Mac is paired but its link is down. The caller is told the machine
/// is offline by name, not "unreachable" or "not found", and no starter is recorded.
#[tokio::test]
async fn spawn_to_an_offline_machine_says_which_machine_is_offline() {
    // Nothing listens on this port, so the probe that runs before the refusal fails.
    let state = fixture("http://127.0.0.1:1", false);
    let r = crate::daemon::methods::spawn_chat::spawn_chat_or_forward(
        &state, "caller", ".", "boot the simulator", None, None, None, false, Some("Mac Mini"), &Default::default(),
    )
    .await;
    assert_eq!(r["ok"], false);
    assert_eq!(r["error"], "Mac Mini is offline", "{r}");
    assert_eq!(r["code"], json!(crate::daemon::machines::forward::ERR_MACHINE_OFFLINE));
}

#[tokio::test]
async fn ending_a_chat_you_started_there_calls_end_session_on_the_machine() {
    let mut server = mockito::Server::new_async().await;
    let rpc = server
        .mock("POST", "/api/rpc")
        .match_body(mockito::Matcher::PartialJson(json!({"method": "end_session", "params": {"session_id": "mac-chat-2"}})))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(json!({"ok": true}).to_string())
        .create_async()
        .await;
    let state = fixture(&server.url(), true);
    state.mirror.set_instances("mac-id", "Mac Mini", vec![mirrored("mac-chat-2")]);
    note_started(&json!({"ok": true, "session_id": "mac-chat-2"}), "caller");

    let r = end_remote_chat(&state, "caller", "mac-chat-2").await;

    assert_eq!(r["ok"], true, "{r}");
    rpc.assert_async().await;
    assert!(started().get("mac-chat-2").is_none(), "an ended chat is forgotten");
}

#[tokio::test]
async fn a_chat_another_session_started_or_nobody_did_is_not_yours_to_end() {
    let state = fixture("http://127.0.0.1:1", true);
    state.mirror.set_instances("mac-id", "Mac Mini", vec![mirrored("mac-chat-3"), mirrored("joes-mac-chat")]);
    note_started(&json!({"ok": true, "session_id": "mac-chat-3"}), "someone-else");

    let theirs = end_remote_chat(&state, "caller", "mac-chat-3").await;
    assert_eq!(theirs["ok"], false);
    assert!(theirs["error"].as_str().unwrap().contains("not started by this chat"), "{theirs}");
    let joes = end_remote_chat(&state, "caller", "joes-mac-chat").await;
    assert!(joes["error"].as_str().unwrap().contains("not started by this chat"), "Joe's own chat on the Mac: {joes}");
    state.registry.upsert_interactive("local-chat", std::path::Path::new("."), "proj", "2026-12-16T00:00:00Z");
    let local = end_remote_chat(&state, "caller", "local-chat").await;
    assert!(local["error"].as_str().unwrap().contains("on a paired machine"), "a chat of this machine: {local}");
}

#[tokio::test]
async fn ending_a_chat_on_an_offline_machine_says_it_is_offline() {
    let state = fixture("http://127.0.0.1:1", false);
    state.mirror.set_instances("mac-id", "Mac Mini", vec![mirrored("mac-chat-4")]);
    state.mirror.set_online("mac-id", false);
    note_started(&json!({"ok": true, "session_id": "mac-chat-4"}), "caller");
    let r = end_remote_chat(&state, "caller", "mac-chat-4").await;
    assert_eq!(r["error"], "Mac Mini is offline", "{r}");
    assert!(started().get("mac-chat-4").is_some(), "still the caller's to end later");
}

/// The host's own `end_session` holds or puts away a main chat instead of ending it; the
/// caller is told it did not close, never that it did.
#[tokio::test]
async fn a_chat_the_machine_holds_for_joe_is_reported_as_not_closed() {
    let peer_dir = tempfile::tempdir().unwrap();
    let mut router = Router::new();
    router.register("end_session", |_params, _ctx| async move { Ok::<Value, RpcError>(json!({"ok": true, "held": true, "put_away": true})) });
    let b_state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    let (_stt, port, serve) = crate::daemon::remote_server::spawn_on(b_state, peer_dir.path().to_path_buf(), router, 0);
    let state = fixture(&format!("http://127.0.0.1:{port}"), true);
    let (token, _id) = crate::daemon::device_registry::DeviceRegistry::add_machine_device("Mac Mini", "mac-id", peer_dir.path()).unwrap();
    let mut peer = state.machines.get().unwrap().peer("mac-id").unwrap();
    peer.token = token;
    state.machines.get().unwrap().upsert_peer(peer);
    state.mirror.set_instances("mac-id", "Mac Mini", vec![mirrored("mac-chat-5")]);
    note_started(&json!({"ok": true, "session_id": "mac-chat-5"}), "caller");

    let r = end_remote_chat(&state, "caller", "mac-chat-5").await;

    assert_eq!(r["ok"], false, "{r}");
    assert!(r["error"].as_str().unwrap().contains("never deleted"), "{r}");
    assert!(started().get("mac-chat-5").is_some());
    serve.kill();
}
