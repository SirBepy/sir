//! End to end for a sub Jarvis starts in a project (Joe, 2026-12-28: "spawn them in the right
//! project"): Jarvis plans a sub into zng-app, the sub's row belongs to zng-app, and the sub's
//! broker token reaches zng-app's Shortcut. Jarvis itself keeps jarvis-home's own set.
//! The sidebar, Projects card and project dashboard listing of the same row is covered on the
//! client by `tests/jarvis-subs-list-under-their-project.test.mjs`.

use super::audit::AuditLog;
use super::engine::Engine;
use super::guards::Limits;
use super::policy::{Policy, PolicyDecision, PolicyRequest};
use super::services::{Service, ServiceTable};
use super::store::testing::MemSecrets;
use crate::daemon::lifecycle::broker_env::mint_for_launch;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::project::{check_mode, config_for};
use crate::daemon::subchats::spawn::plan;
use crate::daemon::subchats::SubchatArgs;
use crate::sessions::chat_config::ChatConfig;
use crate::settings::identity::project_key;
use crate::types::{ProjectConfig, Settings};
use std::path::Path;
use std::sync::Arc;

const SC: &str = "CANARY-SC-jarvis-sub-1";

struct AllowAll;

impl Policy for AllowAll {
    fn decide(&self, _: &PolicyRequest<'_>) -> PolicyDecision {
        PolicyDecision::Allow { require_owner: false }
    }
}

fn project(id: &str, path: &Path, broker: &[&str], check: Option<&str>) -> ProjectConfig {
    let mut raw = serde_json::json!({ "id": id, "path": path, "name": id, "created_at": "2026-12-28T00:00:00Z" });
    if let Some(check) = check {
        raw["subchat_check"] = serde_json::json!(check);
    }
    let mut p: ProjectConfig = serde_json::from_value(raw).unwrap();
    p.broker_services = Some(broker.iter().map(|s| s.to_string()).collect());
    p
}

#[tokio::test]
async fn a_sub_jarvis_starts_in_zng_app_belongs_to_zng_app_and_reaches_its_shortcut() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let (home, zng) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut settings = Settings::default();
    settings.projects = vec![
        project("jarvis-home", home.path(), &["figma"], None),
        // facts_only is not the default, so a read of the wrong project's checks shows.
        project("zng-app", zng.path(), &["figma", "shortcut"], Some("facts_only")),
    ];
    settings.jarvis_session_id = Some("jarvis".into());
    let state = DaemonState::new(new_session_map(), SettingsCache::new(settings));
    state.registry.upsert_interactive("jarvis", home.path(), "jarvis-home", "2026-12-28T00:00:00Z");
    state.registry.set_jarvis("jarvis", true);

    // spawn_chat from Jarvis: a sub of Jarvis, aimed at zng-app's folder.
    let inherited = ChatConfig { subchats_on: true, ..Default::default() };
    let args = SubchatArgs { task: Some("t".into()), goal: Some("g".into()), done_when: Some("d".into()), writes: Some(false), ..Default::default() };
    let planned = plan(&state, "jarvis", &inherited, &zng.path().to_string_lossy(), None, None, None, Some("fix-login"), &args, &[]);
    let planned = planned.unwrap().expect("a sub, not an ordinary chat");
    assert_eq!(planned.parent, "jarvis");

    // The sub runs in a worktree of zng-app, laid out the way the daemon lays one out.
    let gitdir = zng.path().join(".git").join("worktrees").join("sub-1");
    std::fs::create_dir_all(&gitdir).unwrap();
    let tree = zng.path().join(".claude").join("worktrees").join("sub-1").join("tree");
    std::fs::create_dir_all(&tree).unwrap();
    std::fs::write(tree.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
    state.registry.upsert_interactive("sub", &tree, "zng-app", "2026-12-28T00:00:00Z");
    state.registry.set_subchat_of("sub", Some(planned.parent.clone()));

    // Listed and checked as zng-app's: same project key, zng-app's config row and its checks.
    assert_eq!(project_key(&tree), project_key(zng.path()));
    assert_ne!(project_key(&tree), project_key(home.path()));
    assert_eq!(config_for(&state, &tree).expect("a config row").id, "zng-app");
    assert_eq!(check_mode(&state, &tree), crate::types::SubchatCheck::FactsOnly, "the sub's checks are zng-app's, not jarvis-home's");

    // Jarvis's claims are live and carry only figma; the sub must not copy them.
    let jarvis_token = mint_for_launch(&state, "jarvis", None, home.path(), None).await;
    let parent = crate::daemon::subchats::launch_parent(&state, "sub", Some("jarvis"));
    let sub_token = mint_for_launch(&state, "sub", parent.as_deref(), &tree, None).await;
    let jarvis_claims = state.broker_sessions.verify(jarvis_token.expose()).unwrap();
    let sub_claims = state.broker_sessions.verify(sub_token.expose()).unwrap();

    // api_read shortcut: allowed for the sub, refused for Jarvis.
    let mut server = mockito::Server::new_async().await;
    let mut table = ServiceTable::production();
    for s in Service::ALL {
        table = table.with_base_url(s, &server.url());
    }
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemSecrets::with(&[("FIGMA_TOKEN", "CANARY-FIG"), ("SHORTCUT_API_TOKEN", SC)]));
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().build().unwrap();
    let engine = Engine::with_client(table, secrets, Arc::new(AllowAll), AuditLog::new(dir.path().join("audit.jsonl")), Limits::default(), client);
    let hit = server.mock("GET", "/api/v3/member").match_header("shortcut-token", SC).with_status(200).with_body("{}").expect(1).create_async().await;

    let ok = engine.call(sub_claims.request("shortcut", "GET", "/api/v3/member", None)).await.expect("the sub reads zng-app's shortcut");
    assert_eq!(ok.status, 200);
    hit.assert_async().await;
    let err = engine.call(jarvis_claims.request("shortcut", "GET", "/api/v3/member", None)).await.unwrap_err();
    assert_eq!(err.code, "service_not_bound", "Jarvis itself keeps jarvis-home's figma-only set");
}
