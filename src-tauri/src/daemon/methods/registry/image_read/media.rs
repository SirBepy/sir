//! `open_media` RPC: checks one local video and hands back the id its page streams it by
//! (`daemon/media_serve.rs`). The same guard as `read_image_file`, with video containers instead of
//! pictures: the desktop's own pipe may open any local video its user's chat surfaced, while a phone
//! may open only one under a project root, a session's cwd or the chat-attachments dir, or the exact
//! file the named chat's open card or page shows (`named.rs`).

use super::{allowed_roots, is_plain_local_path, names_exactly, named, OUTSIDE};
use crate::daemon::media_serve;
use crate::daemon::rpc::{Router, RpcError, Transport};
use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

const NOT_VIDEO: &str = "not a video (mp4, m4v, webm, mov)";

/// The canonical path and MIME of the video at `path`. `confined` is a remote caller: it must also
/// stay under `roots` or be exactly a file in `named`.
pub(super) fn resolve_video(roots: &[PathBuf], named: &[PathBuf], path: &str, confined: bool) -> Result<(PathBuf, &'static str), String> {
    let requested = PathBuf::from(path);
    if !media_serve::is_video_path(&requested) {
        return Err(NOT_VIDEO.to_string());
    }
    // Before any filesystem call: a UNC name would make `canonicalize` open an SMB session.
    if !is_plain_local_path(&requested) {
        return Err("not a local file path".to_string());
    }
    let target = requested.canonicalize().map_err(|e| format!("file not found: {e}"))?;
    // A link named `x.mp4` can point anywhere: the real target is what gets judged.
    let Some(mime) = media_serve::video_mime(&target) else { return Err(NOT_VIDEO.to_string()) };
    if confined {
        let under_a_root = roots.iter().any(|r| crate::util::path::confine_absolute(r, &target).is_ok());
        if !under_a_root && !named.iter().any(|n| names_exactly(n, &target)) {
            return Err(OUTSIDE.to_string());
        }
    }
    if !std::fs::metadata(&target).map_err(|e| e.to_string())?.is_file() {
        return Err("not a file".to_string());
    }
    Ok((target, mime))
}

pub(super) fn register_open_media(router: &mut Router, state: Arc<DaemonState>) {
    router.register("open_media", move |params, ctx| {
        let state = state.clone();
        async move {
            #[derive(serde::Deserialize)]
            struct P {
                path: String,
                #[serde(default)]
                session_id: Option<String>,
            }
            let p: P = serde_json::from_value(params.unwrap_or(Value::Null)).map_err(|e| RpcError::invalid_params(e.to_string()))?;
            let confined = !matches!(ctx.transport, Transport::Local);
            let roots = allowed_roots(&state);
            let (r, path) = (roots.clone(), p.path.clone());
            let mut read = tokio::task::spawn_blocking(move || resolve_video(&r, &[], &path, confined))
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?;
            // Only a refusal by the roots looks at what the chat's own cards and pages show.
            if matches!(&read, Err(e) if e == OUTSIDE) {
                if let Some(sid) = p.session_id.as_deref() {
                    let named = named::named_by_session(&state, sid).await;
                    if !named.is_empty() {
                        let path = p.path.clone();
                        read = tokio::task::spawn_blocking(move || resolve_video(&roots, &named, &path, true))
                            .await
                            .map_err(|e| RpcError::internal(e.to_string()))?;
                    }
                }
            }
            let (target, mime) = read.map_err(RpcError::invalid_params)?;
            Ok(json!({ "id": media_serve::register(target, mime), "mime": mime }))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn project_with_video() -> (tempfile::TempDir, PathBuf) {
        let dir = tempdir().unwrap();
        let v = dir.path().join("demo.mp4");
        std::fs::write(&v, b"\0\0\0 ftypmp42").unwrap();
        (dir, v)
    }

    #[test]
    fn a_video_under_a_root_resolves_with_its_mime_for_a_remote_caller() {
        let (dir, v) = project_with_video();
        let (_, mime) = resolve_video(&[dir.path().to_path_buf()], &[], v.to_str().unwrap(), true).unwrap();
        assert_eq!(mime, "video/mp4");
    }

    #[test]
    fn a_remote_caller_is_refused_a_video_outside_every_root_but_the_desktop_is_not() {
        let (_dir, v) = project_with_video();
        let other = tempdir().unwrap();
        let err = resolve_video(&[other.path().to_path_buf()], &[], v.to_str().unwrap(), true).err().expect("refused");
        assert_eq!(err, OUTSIDE);
        assert!(resolve_video(&[other.path().to_path_buf()], &[], v.to_str().unwrap(), false).is_ok());
    }

    #[test]
    fn a_video_the_chats_own_card_names_is_served_to_a_remote_caller_and_only_that_one() {
        let scratch = tempdir().unwrap();
        let named = scratch.path().join("named.mp4");
        let beside = scratch.path().join("beside.mp4");
        std::fs::write(&named, b"x").unwrap();
        std::fs::write(&beside, b"x").unwrap();
        let elsewhere = tempdir().unwrap();
        let roots = [elsewhere.path().to_path_buf()];
        assert!(resolve_video(&roots, &[named.clone()], named.to_str().unwrap(), true).is_ok());
        assert_eq!(resolve_video(&roots, &[named], beside.to_str().unwrap(), true).err().unwrap(), OUTSIDE);
    }

    #[test]
    fn only_video_containers_open_even_inside_a_root_or_on_the_desktop() {
        let dir = tempdir().unwrap();
        for name in ["notes.txt", "secret.png", "clip.mkv", "a.mp4.exe", "key"] {
            let f = dir.path().join(name);
            std::fs::write(&f, b"x").unwrap();
            for confined in [true, false] {
                let err = resolve_video(&[dir.path().to_path_buf()], &[], f.to_str().unwrap(), confined).err().expect("refused");
                assert_eq!(err, NOT_VIDEO, "{name}");
            }
        }
    }

    #[test]
    fn a_dotdot_escape_and_a_missing_file_are_refused() {
        let parent = tempdir().unwrap();
        let root = parent.path().join("proj");
        let outside = parent.path().join("outside");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("x.mp4"), b"x").unwrap();
        let sneaky = root.join("sub").join("..").join("..").join("outside").join("x.mp4");
        assert_eq!(resolve_video(&[root.clone()], &[], sneaky.to_str().unwrap(), true).err().unwrap(), OUTSIDE);
        let gone = root.join("gone.mp4");
        assert!(resolve_video(&[root], &[], gone.to_str().unwrap(), true).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_network_share_is_never_touched() {
        let err = resolve_video(&[PathBuf::from(r"C:\")], &[], r"\\evil.example\share\a.mp4", true).err().unwrap();
        assert_eq!(err, "not a local file path");
    }

    async fn call_as(state: Arc<DaemonState>, transport: Transport, params: Value) -> crate::daemon::rpc::Response {
        use crate::daemon::rpc::{ConnectionContext, Request, TRANSPORT};
        let mut router = Router::new();
        register_open_media(&mut router, state);
        TRANSPORT
            .scope(transport, async {
                let (tx, _rx) = tokio::sync::mpsc::channel(16);
                router
                    .dispatch(Request { jsonrpc: "2.0".into(), id: json!(1), method: "open_media".into(), params: Some(params) }, ConnectionContext::new(tx))
                    .await
            })
            .await
    }

    fn state() -> Arc<DaemonState> {
        use crate::daemon::session::new_session_map;
        use crate::daemon::settings_cache::SettingsCache;
        DaemonState::new(new_session_map(), SettingsCache::new(crate::types::Settings::default()))
    }

    /// The handler a phone and the desktop pipe actually reach: the pipe opens a video anywhere, the
    /// phone only under a chat's folders, and both get an id the stream route serves.
    #[tokio::test]
    async fn the_desktop_pipe_opens_any_video_but_a_phone_stays_inside_the_chats_folders() {
        let (_dir, v) = project_with_video();
        let st = state();
        let params = json!({"path": v.to_str().unwrap()});

        let phone = call_as(st.clone(), Transport::Phone, params.clone()).await;
        assert!(phone.error.is_some(), "a phone may not open a video outside every root");

        let desktop = call_as(st.clone(), Transport::Local, params).await;
        let ok = desktop.result.expect("the desktop pipe opens it");
        assert_eq!(ok["mime"], "video/mp4");
        let id = ok["id"].as_str().unwrap().to_string();
        let res = media_serve::serve(&id, &axum::http::HeaderMap::new()).await;
        assert_eq!(res.status(), axum::http::StatusCode::OK);

        let proj = tempdir().unwrap();
        let inside = proj.path().join("in.mp4");
        std::fs::write(&inside, b"x").unwrap();
        st.registry.upsert_interactive("s1", proj.path(), "proj", "2026-10-23T00:00:00Z");
        let phone_ok = call_as(st, Transport::Phone, json!({"path": inside.to_str().unwrap(), "session_id": "s1"})).await;
        assert!(phone_ok.result.is_some(), "a phone opens a video under the chat's folder");
    }
}
