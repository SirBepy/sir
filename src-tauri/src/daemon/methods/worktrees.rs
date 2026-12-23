//! Worktree/branch RPC methods (ai_todo 434): mirror the desktop
//! `ipc::worktrees` Tauri commands plus `ipc::git::get_recent_branches`, so
//! the phone's worktree picker has a daemon RPC to call - previously neither
//! `remote_handlers.rs` nor `http-transport.ts` knew these existed.
//!
//! Every path param is gated by `is_known_cwd`: these are in SAFE_METHODS, so
//! without it a paired remote client could `remove_worktree` any repo on disk.

use super::pr_review::{reject_unknown, resolve_cwd_for};
use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde_json::json;
use std::sync::Arc;

pub fn register_worktrees(router: &mut Router, state: Arc<DaemonState>) {
    {
        let state = state.clone();
        router.register("list_worktree_details", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    repo_path: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(serde_json::Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                reject_unknown(&state, &p.repo_path)?;
                let result = crate::ipc::worktrees::list_worktree_details(p.repo_path)
                    .await
                    .map_err(RpcError::internal)?;
                Ok(json!(result))
            }
        });
    }

    {
        let state = state.clone();
        router.register("create_worktree", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    repo_path: String,
                    branch_name: String,
                    worktree_name: Option<String>,
                    base_branch: Option<String>,
                }
                let p: P = serde_json::from_value(params.unwrap_or(serde_json::Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                reject_unknown(&state, &p.repo_path)?;
                let result = crate::ipc::worktrees::create_worktree(
                    p.repo_path,
                    p.branch_name,
                    p.worktree_name,
                    p.base_branch,
                )
                .await
                .map_err(RpcError::internal)?;
                Ok(json!(result))
            }
        });
    }

    {
        let state = state.clone();
        router.register("remove_worktree", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    repo_path: String,
                    worktree_path: String,
                    force: bool,
                }
                let p: P = serde_json::from_value(params.unwrap_or(serde_json::Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                // Both paths: the parent repo AND the worktree being deleted.
                reject_unknown(&state, &p.repo_path)?;
                reject_unknown(&state, &p.worktree_path)?;
                crate::ipc::worktrees::remove_worktree(p.repo_path, p.worktree_path, p.force)
                    .await
                    .map_err(RpcError::internal)?;
                Ok(json!({"ok": true}))
            }
        });
    }

    // "Clean up now" in a project's settings: removes the repo's idle merged sub trees and
    // frees their build folders, then answers the bytes that gave back. Desktop pipe only
    // (absent from `remote_transport_table` on purpose): a rare, disk-deleting action that
    // belongs at the desk, not on the phone.
    {
        let state = state.clone();
        router.register("clean_up_worktrees", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    cwd: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(serde_json::Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                reject_unknown(&state, &p.cwd)?;
                // The repo the project's trees hang off, whichever of its folders the caller named.
                let repo = crate::settings::identity::project_root(std::path::Path::new(&p.cwd)).to_string_lossy().into_owned();
                reject_unknown(&state, &repo)?;
                let report = tokio::task::spawn_blocking(move || {
                    crate::daemon::subchats::worktree::clean_up_now(&state, &repo, std::time::SystemTime::now())
                })
                .await
                .map_err(|e| RpcError::internal(format!("clean up join error: {e}")))?
                .map_err(RpcError::internal)?;
                Ok(json!(report))
            }
        });
    }

    // Needed by the picker's "New worktree" base-branch field; not part of
    // `ipc::worktrees` itself but has no other remote path either.
    router.register("get_recent_branches", move |params, ctx| {
        let state = state.clone();
        let transport = ctx.transport.clone();
        async move {
            #[derive(serde::Deserialize)]
            struct P {
                cwd: String,
                #[serde(default)]
                session_id: Option<String>,
            }
            let p: P = serde_json::from_value(params.unwrap_or(serde_json::Value::Null))
                .map_err(|e| RpcError::invalid_params(e.to_string()))?;
            let cwd = resolve_cwd_for(&state, &transport, p.cwd, p.session_id.as_deref())?;
            Ok(json!(crate::ipc::git::get_recent_branches_local(cwd).await))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::rpc::{ConnectionContext, Request};
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    use serde_json::json;

    fn dummy_ctx() -> ConnectionContext {
        let (tx, _rx) = tokio::sync::mpsc::channel(16);
        ConnectionContext::new(tx)
    }

    fn state() -> Arc<DaemonState> {
        DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
    }

    async fn call(state: Arc<DaemonState>, method: &str, params: serde_json::Value) -> crate::daemon::rpc::Response {
        let mut r = Router::new();
        register_worktrees(&mut r, state);
        r.dispatch(
            Request { jsonrpc: "2.0".into(), id: json!(1), method: method.into(), params: Some(params) },
            dummy_ctx(),
        )
        .await
    }

    #[tokio::test]
    async fn list_worktree_details_dispatches_to_registered_handler() {
        // Guards ai_todo 434: without this route, dispatch returns -32601 and
        // the phone worktree picker silently shows nothing forever.
        let st = state();
        let cwd = std::env::current_dir().unwrap();
        st.settings.upsert_project_for_cwd(&cwd, "2026-01-01T00:00:00Z");
        let resp = call(st, "list_worktree_details", json!({"repo_path": cwd.to_string_lossy()})).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);
        assert!(resp.result.as_ref().map(serde_json::Value::is_array).unwrap_or(false));
    }

    #[tokio::test]
    async fn get_recent_branches_dispatches_to_registered_handler() {
        let st = state();
        let cwd = std::env::current_dir().unwrap();
        st.settings.upsert_project_for_cwd(&cwd, "2026-01-01T00:00:00Z");
        let resp = call(st, "get_recent_branches", json!({"cwd": cwd.to_string_lossy()})).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);
        assert!(resp.result.as_ref().map(serde_json::Value::is_array).unwrap_or(false));
    }

    /// Same session_id-resolves-cwd guard as statusbar.rs/
    /// pr_review.rs - the branch switcher's "recent branches" call for a
    /// session mirrored from a paired peer carries no cwd this daemon would
    /// recognize as a registered project, only a session_id it owns.
    #[tokio::test]
    async fn get_recent_branches_dispatches_via_session_id_with_an_unknown_cwd() {
        use crate::sessions::kinds::InstanceKind;
        use crate::sessions::registry::RegisterInput;

        let st = state();
        let settings = std::sync::Mutex::new(Settings::default());
        let real_cwd = std::env::current_dir().unwrap();
        st.registry.register(
            RegisterInput {
                session_id: "s1".into(),
                cwd: real_cwd,
                pid: 1,
                kind: InstanceKind::Interactive,
                is_remote: false,
                transcript_path: None,
                started_at: "2026-01-01T00:00:00Z".into(),
            },
            &settings,
            "2026-01-01T00:00:00Z",
        );
        let resp = call(st, "get_recent_branches", json!({"cwd": "C:\\nope\\not\\registered", "session_id": "s1"})).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);
    }

    /// These four are in `remote_handlers.rs`'s SAFE_METHODS, so an unknown
    /// path must be refused before it reaches git.
    #[tokio::test]
    async fn every_worktree_method_rejects_an_unknown_path() {
        let cases = [
            ("list_worktree_details", json!({"repo_path": "C:\\nope\\not\\registered"})),
            ("create_worktree", json!({"repo_path": "C:\\nope", "branch_name": "x", "worktree_name": null, "base_branch": null})),
            ("remove_worktree", json!({"repo_path": "C:\\nope", "worktree_path": "C:\\nope\\wt", "force": true})),
            ("get_recent_branches", json!({"cwd": "C:\\nope\\not\\registered"})),
            ("clean_up_worktrees", json!({"cwd": "C:\\nope\\not\\registered"})),
        ];
        for (method, params) in cases {
            let resp = call(state(), method, params).await;
            assert!(resp.error.is_some(), "{method} must reject an unknown path");
        }
    }

    #[tokio::test]
    async fn remove_worktree_rejects_a_known_repo_with_a_foreign_worktree_path() {
        let st = state();
        let cwd = std::env::current_dir().unwrap();
        st.settings.upsert_project_for_cwd(&cwd, "2026-01-01T00:00:00Z");
        let resp = call(
            st,
            "remove_worktree",
            json!({"repo_path": cwd.to_string_lossy(), "worktree_path": "C:\\nope\\wt", "force": true}),
        )
        .await;
        assert!(resp.error.is_some(), "a known repo must not authorise deleting an unknown path");
    }

    /// The Clean up now button's method answers a report for a known project, and the phone
    /// cannot reach it (it deletes folders: desktop pipe only).
    #[tokio::test]
    async fn clean_up_worktrees_answers_a_report_for_a_known_project_and_is_desktop_only() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        // A scratch repo, never the checkout the tests run in: its `.claude/worktrees` holds
        // other chats' real trees, which the pass would measure and sweep.
        let (_dir, repo) = crate::daemon::subchats::git::test_repo::init();
        let project = json!({"id": "p1", "path": repo, "name": "p", "created_at": "2026-01-01T00:00:00Z"});
        let settings = Settings { projects: vec![serde_json::from_value(project).unwrap()], ..Settings::default() };
        let st = DaemonState::new(new_session_map(), SettingsCache::new(settings));
        let cwd = repo;
        let resp = call(st, "clean_up_worktrees", json!({"cwd": cwd.to_string_lossy()})).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);
        let report = resp.result.unwrap();
        assert_eq!(report["removed_trees"], 0);
        assert_eq!(report["freed_bytes"], 0);
        assert_eq!(report["cap"], 4, "the default cap is reported");
        assert!(
            !crate::daemon::remote_transport_table::TRANSPORT_TABLE.iter().any(|(m, _)| *m == "clean_up_worktrees"),
            "a phone or peer must never be able to start a deletion"
        );
    }
}
