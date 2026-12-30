//! `read_image_file` RPC: the remote-callable counterpart of the desktop's
//! `read_image_file` Tauri command, so a chat mirrored from a paired machine
//! can show an image that lives on the HOST's disk (an `ask_user_question`
//! option preview, an agent-surfaced image in the status bar).
//!
//! The desktop command reads any absolute path the local user's own agent
//! surfaced. A remote caller (phone or paired peer) must not inherit that: a
//! token holder could otherwise pull `~/.ssh/...`-style files by naming them.
//! So this handler refuses everything except a small raster image that sits
//! under a place the host already treats as the chat's own: a registered
//! project root, a session's cwd, or its chat-attachments dir. One more file
//! is served: a picture the named chat's own open question card or page shows
//! (`named.rs`), exactly that file and nothing beside it, so a card whose
//! pictures sit in a scratch folder still draws on the paired machine.

mod media;
mod named;

use crate::daemon::machines::is_local_session;
use crate::daemon::rpc::{Router, RpcError, Transport};
use crate::daemon::state::DaemonState;
use crate::ipc::chat::attachments::{is_raster_ext, mime_for_ext, AttachmentData};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Largest image served. A screenshot or generated mock is well under this;
/// the cap keeps one call from base64-ing a multi-hundred-MB file over the wire.
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

/// The short sounds a question card's option can play (`sound`), served by the same guarded read
/// as a picture: the card's play chip asks for them through `read_image_file`.
const SOUND_EXTS: [&str; 3] = ["wav", "mp3", "ogg"];

/// A picture or a card sound: the only two kinds this read serves.
fn raster_ext(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    (is_raster_ext(&ext) || SOUND_EXTS.contains(&ext.as_str())).then_some(ext)
}

const OUTSIDE: &str = "path is outside every project root and chat attachments dir";

/// Pure guarded read of a picture under `roots`. `roots` need not be canonical;
/// each is canonicalized by the confinement check, and a root that no longer
/// exists is skipped.
pub(crate) fn read_raster_under(roots: &[PathBuf], path: &str) -> Result<AttachmentData, String> {
    read_raster(roots, &[], path)
}

/// A path on a local drive (`C:\..`, `\\?\C:\..`) or, off Windows, under `/`.
/// Checked BEFORE any filesystem call: `symlink_metadata` or `canonicalize` on
/// a UNC name (`\\host\share\a.png`) opens an SMB session and sends the user's
/// NTLM hash to that host, and a device name (`\\.\pipe\..`) connects to a pipe.
fn is_plain_local_path(p: &Path) -> bool {
    use std::path::{Component, Prefix};
    // `is_absolute` also rejects a drive-relative `C:foo.png`, which would resolve
    // against the daemon's own current directory on that drive.
    if !p.is_absolute() {
        return false;
    }
    match p.components().next() {
        Some(Component::Prefix(pre)) => matches!(pre.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)),
        Some(Component::RootDir) => cfg!(unix),
        _ => false,
    }
}

/// True when `named` (a path a card or page wrote) is the very file `target`
/// (already canonical). A named path whose last component is a symlink never
/// counts. This is link-name hygiene, not confinement: a card can name the
/// real target directly, and that is served too, because the host shares
/// whatever its own chat chose to show.
/// A link in a directory component above it is followed, and the file could be
/// swapped between this check and the open; the scratch folders this serves
/// are the chat's own, so that window is accepted.
fn names_exactly(named: &Path, target: &Path) -> bool {
    // Same file name first, so a card listing many paths costs no syscall for
    // the ones that cannot be the target.
    let same_name = match (named.file_name(), target.file_name()) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => false,
    };
    same_name
        && is_plain_local_path(named)
        && std::fs::symlink_metadata(named).is_ok_and(|m| !m.file_type().is_symlink())
        && named.canonicalize().is_ok_and(|c| c == target)
}

/// [`read_raster_under`] plus `named`: files outside every root that are served
/// anyway because the chat's own card or page names them.
pub(crate) fn read_raster(roots: &[PathBuf], named: &[PathBuf], path: &str) -> Result<AttachmentData, String> {
    use base64::Engine;
    use std::io::Read;
    let requested = PathBuf::from(path);
    if raster_ext(&requested).is_none() {
        return Err("not a raster image (png, jpg, gif, webp, bmp)".to_string());
    }
    if !is_plain_local_path(&requested) {
        return Err("not a local file path".to_string());
    }
    // `canonicalize` resolves `..` and symlinks, so the prefix check below
    // runs on where the bytes really live.
    let target = requested.canonicalize().map_err(|e| format!("file not found: {e}"))?;
    // A symlink named `x.png` can point at any file: judge the real target.
    let Some(ext) = raster_ext(&target) else {
        return Err("not a raster image (png, jpg, gif, webp, bmp)".to_string());
    };
    let under_a_root = roots.iter().any(|r| crate::util::path::confine_absolute(r, &target).is_ok());
    if !under_a_root && !named.iter().any(|n| names_exactly(n, &target)) {
        return Err(OUTSIDE.to_string());
    }
    // One handle for the size check and the read, so the file cannot be swapped
    // for a bigger one between them; `take` bounds the read even if it grows.
    let file = std::fs::File::open(&target).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("not a file".to_string());
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(format!("image too large: {} bytes (max {MAX_IMAGE_BYTES})", meta.len()));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(format!("image too large: over {MAX_IMAGE_BYTES} bytes"));
    }
    let mime = mime_for_ext(&ext).unwrap_or("application/octet-stream").to_string();
    Ok(AttachmentData { mime, base64: base64::engine::general_purpose::STANDARD.encode(bytes) })
}

/// Registered project folders, every session's cwd, and the host's own
/// chat-attachments dir.
fn allowed_roots(state: &DaemonState) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = state.settings.snapshot().projects.into_iter().map(|p| p.path).collect();
    roots.extend(state.registry.list().into_iter().map(|i| i.cwd));
    if let Ok(dir) = crate::settings::paths::data_dir() {
        roots.push(dir.join("chat-attachments"));
    }
    roots
}

pub fn register_image_read(router: &mut Router, state: Arc<DaemonState>) {
    media::register_open_media(router, state.clone());
    // `session_id` is optional for a phone, which names no chat. For a peer
    // machine it is required and must be a chat hosted here: the peer reads
    // images for the chat it mirrors, nothing else. It also lets
    // `machines/forward.rs::extract_session_id` route a mirrored chat's call
    // to the host before this handler runs.
    router.register("read_image_file", move |params, ctx| {
        let state = state.clone();
        async move {
            #[derive(serde::Deserialize)]
            struct P {
                path: String,
                #[serde(default)]
                session_id: Option<String>,
            }
            let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|e| RpcError::invalid_params(e.to_string()))?;
            if matches!(ctx.transport, Transport::PeerMachine(_)) {
                let sid = p
                    .session_id
                    .as_deref()
                    .ok_or_else(|| RpcError::invalid_params("session_id is required"))?;
                if !is_local_session(&state, sid) {
                    return Err(RpcError::invalid_params("unknown session_id"));
                }
            }
            let roots = allowed_roots(&state);
            let (r, path) = (roots.clone(), p.path.clone());
            let mut read = tokio::task::spawn_blocking(move || read_raster_under(&r, &path))
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?;
            // Only a read the roots refused looks at the chat's own cards and pages:
            // the common in-root read never scans a preview store.
            if matches!(&read, Err(e) if e == OUTSIDE) {
                if let Some(sid) = p.session_id.as_deref() {
                    let named = named::named_by_session(&state, sid).await;
                    if !named.is_empty() {
                        let path = p.path.clone();
                        read = tokio::task::spawn_blocking(move || read_raster(&roots, &named, &path))
                            .await
                            .map_err(|e| RpcError::internal(e.to_string()))?;
                    }
                }
            }
            Ok(json!(read.map_err(RpcError::invalid_params)?))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const PNG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    fn project_with_png() -> (tempfile::TempDir, PathBuf) {
        let dir = tempdir().unwrap();
        let png = dir.path().join("shot.png");
        std::fs::write(&png, PNG).unwrap();
        (dir, png)
    }

    #[test]
    fn serves_a_png_under_a_project_root() {
        let (dir, png) = project_with_png();
        let data = read_raster_under(&[dir.path().to_path_buf()], png.to_str().unwrap()).unwrap();
        assert_eq!(data.mime, "image/png");
        assert!(!data.base64.is_empty());
    }

    #[test]
    fn refuses_a_path_outside_every_root() {
        let (_dir, png) = project_with_png();
        let other = tempdir().unwrap();
        let err = read_raster_under(&[other.path().to_path_buf()], png.to_str().unwrap()).err().expect("must be refused");
        assert!(err.contains("outside"), "{err}");
    }

    #[test]
    fn refuses_a_non_raster_extension_even_inside_a_root() {
        let dir = tempdir().unwrap();
        for name in ["secrets.txt", "icon.svg", "key", "a.png.exe"] {
            let f = dir.path().join(name);
            std::fs::write(&f, b"x").unwrap();
            let err = read_raster_under(&[dir.path().to_path_buf()], f.to_str().unwrap()).err().expect("must be refused");
            assert!(err.contains("not a raster"), "{name}: {err}");
        }
    }

    /// `<root>/sub/../../outside/x.png` names a file beside the root; the
    /// canonical form is outside, so the textual prefix must not be trusted.
    #[test]
    fn refuses_a_dotdot_escape() {
        let parent = tempdir().unwrap();
        let root = parent.path().join("proj");
        let outside = parent.path().join("outside");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("x.png"), PNG).unwrap();
        let sneaky = root.join("sub").join("..").join("..").join("outside").join("x.png");
        let err = read_raster_under(&[root], sneaky.to_str().unwrap()).err().expect("must be refused");
        assert!(err.contains("outside"), "{err}");
    }

    #[test]
    fn serves_a_card_sound_under_a_root_with_an_audio_mime_and_refuses_one_outside() {
        let dir = tempdir().unwrap();
        for (name, mime) in [("a.wav", "audio/wav"), ("b.MP3", "audio/mpeg"), ("c.ogg", "audio/ogg")] {
            let f = dir.path().join(name);
            std::fs::write(&f, b"RIFF").unwrap();
            let data = read_raster_under(&[dir.path().to_path_buf()], f.to_str().unwrap()).unwrap();
            assert_eq!(data.mime, mime, "{name}");
        }
        let other = tempdir().unwrap();
        let err = read_raster_under(&[other.path().to_path_buf()], dir.path().join("a.wav").to_str().unwrap()).err().expect("must be refused");
        assert!(err.contains("outside"), "{err}");
        // Other audio containers are not served: only what the card validator lets through.
        let flac = dir.path().join("d.flac");
        std::fs::write(&flac, b"x").unwrap();
        assert!(read_raster_under(&[dir.path().to_path_buf()], flac.to_str().unwrap()).is_err());
    }

    #[test]
    fn refuses_a_file_over_the_size_cap() {
        let dir = tempdir().unwrap();
        let big = dir.path().join("big.png");
        let f = std::fs::File::create(&big).unwrap();
        f.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        let err = read_raster_under(&[dir.path().to_path_buf()], big.to_str().unwrap()).err().expect("must be refused");
        assert!(err.contains("too large"), "{err}");
    }

    #[test]
    fn a_missing_file_is_not_found_not_a_panic() {
        let dir = tempdir().unwrap();
        let gone = dir.path().join("gone.png");
        assert!(read_raster_under(&[dir.path().to_path_buf()], gone.to_str().unwrap()).is_err());
    }

    async fn call_as(state: Arc<DaemonState>, transport: Transport, params: Value) -> crate::daemon::rpc::Response {
        use crate::daemon::rpc::{ConnectionContext, Request, TRANSPORT};
        let mut router = Router::new();
        register_image_read(&mut router, state);
        TRANSPORT
            .scope(transport, async {
                let (tx, _rx) = tokio::sync::mpsc::channel(16);
                router
                    .dispatch(
                        Request { jsonrpc: "2.0".into(), id: json!(1), method: "read_image_file".into(), params: Some(params) },
                        ConnectionContext::new(tx),
                    )
                    .await
            })
            .await
    }

    fn state() -> Arc<DaemonState> {
        use crate::daemon::session::new_session_map;
        use crate::daemon::settings_cache::SettingsCache;
        DaemonState::new(new_session_map(), SettingsCache::new(crate::types::Settings::default()))
    }

    /// The handler is what a peer actually reaches: it must name a chat this
    /// machine hosts, and the image must sit under that chat's (or another
    /// registered) folder.
    #[tokio::test]
    async fn a_peer_must_name_a_chat_hosted_here_and_stay_inside_its_roots() {
        let (dir, png) = project_with_png();
        let st = state();
        st.registry.upsert_interactive("s1", dir.path(), "proj", "2026-10-23T00:00:00Z");
        let peer = Transport::PeerMachine("mach-b".into());
        let path = png.to_str().unwrap();

        let no_session = call_as(st.clone(), peer.clone(), json!({"path": path})).await;
        assert!(no_session.error.is_some(), "a peer without a session_id must be refused");

        let unknown = call_as(st.clone(), peer.clone(), json!({"path": path, "session_id": "not-hosted-here"})).await;
        assert!(unknown.error.is_some(), "a session this machine does not host must be refused");

        let ok = call_as(st.clone(), peer.clone(), json!({"path": path, "session_id": "s1"})).await;
        assert_eq!(ok.result.expect("served")["mime"], "image/png");

        let elsewhere = tempdir().unwrap();
        let stray = elsewhere.path().join("stray.png");
        std::fs::write(&stray, PNG).unwrap();
        let outside = call_as(st, peer, json!({"path": stray.to_str().unwrap(), "session_id": "s1"})).await;
        assert!(outside.error.is_some(), "an image outside every root must be refused for a peer");
    }

    /// A UNC or device name would make the daemon's own `canonicalize` reach out to another
    /// host (an NTLM hash leak); it is refused before any filesystem call, as the requested
    /// path and as a named one.
    #[test]
    fn a_network_or_device_path_is_never_touched() {
        for p in [r"\\evil.example\share\a.png", r"\\.\pipe\x.png", r"\\?\UNC\evil\share\a.png", "//evil.example/share/a.png", "rel/a.png", "C:foo.png"] {
            let on_unix_root = cfg!(unix) && p.starts_with("//");
            if !on_unix_root {
                assert!(!is_plain_local_path(Path::new(p)), "{p}");
            }
        }
        #[cfg(windows)]
        {
            let err = read_raster_under(&[PathBuf::from(r"C:\")], r"\\evil.example\share\a.png").err().unwrap();
            assert!(err.contains("not a local file path"), "{err}");
        }
        assert!(is_plain_local_path(&std::env::temp_dir()));
    }

    fn symlink_file(from: &Path, to: &Path) -> bool {
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(from, to);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(from, to);
        made.is_ok()
    }

    fn card_naming(id: &str, session: &str, png: &Path) -> Value {
        let src = format!("file:///{}", png.to_str().unwrap().replace('\\', "/"));
        json!({"id": id, "session_id": session, "seq": 1,
            "questions": [{"question": "Which?", "options": [{"label": "A", "preview": format!("<img src=\"{src}\">")}]}]})
    }

    /// Joe's Mac showed white because the Memory look card's pictures sat in a scratch folder
    /// outside every root. The host serves exactly what its own open card names, and no more.
    #[tokio::test]
    async fn a_peer_reads_a_picture_its_hosts_card_names_outside_every_root() {
        let scratch = tempdir().unwrap();
        let named = scratch.path().join("named.png");
        let sibling = scratch.path().join("sibling.png");
        let secret = scratch.path().join("secret.png");
        let text = scratch.path().join("notes.txt");
        for f in [&named, &sibling, &secret] {
            std::fs::write(f, PNG).unwrap();
        }
        std::fs::write(&text, b"x").unwrap();
        let st = state();
        let proj = tempdir().unwrap();
        st.registry.upsert_interactive("s1", proj.path(), "proj", "2026-10-23T00:00:00Z");
        st.registry.upsert_interactive("s2", proj.path(), "proj", "2026-10-23T00:00:00Z");
        st.add_prompt("q1", "question-requested", card_naming("q1", "s1", &named), true).await;
        let peer = Transport::PeerMachine("mach-b".into());
        let read = |path: &Path, sid: &'static str| {
            let (st, peer) = (st.clone(), peer.clone());
            let params = json!({"path": path.to_str().unwrap(), "session_id": sid});
            async move { call_as(st, peer, params).await }
        };

        assert_eq!(read(&named, "s1").await.result.expect("the card's own picture is served")["mime"], "image/png");
        assert!(read(&named, "s2").await.error.is_some(), "another chat's card does not name it");
        assert!(read(&sibling, "s1").await.error.is_some(), "a file beside the named one stays refused");

        // A card naming a non-raster file never opens it.
        st.add_prompt("q2", "question-requested", card_naming("q2", "s1", &text), true).await;
        assert!(read(&text, "s1").await.error.is_some(), "a non-raster file is refused even when named");

        // A link the peer asks for that points at an unnamed file is judged by where it points.
        let link = scratch.path().join("link.png");
        if symlink_file(&secret, &link) {
            assert!(read(&link, "s1").await.error.is_some(), "an unnamed link's target stays refused");
            // And a card that names a link is not a way to the file behind it.
            st.add_prompt("q3", "question-requested", card_naming("q3", "s1", &link), true).await;
            assert!(read(&link, "s1").await.error.is_some(), "a named symlink is refused");
            assert!(read(&secret, "s1").await.error.is_some(), "the target behind a named symlink stays refused");
            // A link that carries its target's own file name passes the name prefilter, so only
            // the symlink check stops it.
            let sub = scratch.path().join("sub");
            std::fs::create_dir_all(&sub).unwrap();
            let same_name = sub.join("secret.png");
            assert!(symlink_file(&secret, &same_name));
            st.add_prompt("q4", "question-requested", card_naming("q4", "s1", &same_name), true).await;
            assert!(read(&same_name, "s1").await.error.is_some(), "a named link with its target's name is refused");
        } else {
            eprintln!("no symlink privilege here: the symlink half of this test did not run");
        }

        // The set dies with the card.
        st.remove_prompt("q1").await;
        assert!(read(&named, "s1").await.error.is_some(), "an answered card no longer names its picture");
    }

    /// A card's option sound outside every root plays on the paired machine too, but only that
    /// exact file, only while its card is open.
    #[tokio::test]
    async fn a_peer_reads_a_sound_its_hosts_card_names_outside_every_root() {
        let scratch = tempdir().unwrap();
        let named = scratch.path().join("chime.wav");
        let beside = scratch.path().join("other.wav");
        std::fs::write(&named, b"RIFF").unwrap();
        std::fs::write(&beside, b"RIFF").unwrap();
        let st = state();
        let proj = tempdir().unwrap();
        st.registry.upsert_interactive("s1", proj.path(), "proj", "2026-10-23T00:00:00Z");
        let card = json!({"id": "q1", "session_id": "s1", "seq": 1,
            "questions": [{"question": "Which?", "options": [{"label": "A", "sound": named.to_str().unwrap()}]}]});
        st.add_prompt("q1", "question-requested", card, true).await;
        let peer = Transport::PeerMachine("mach-b".into());
        let read = |path: &Path| call_as(st.clone(), peer.clone(), json!({"path": path.to_str().unwrap(), "session_id": "s1"}));

        assert_eq!(read(&named).await.result.expect("the card's own sound is served")["mime"], "audio/wav");
        assert!(read(&beside).await.error.is_some(), "a sound the card does not name stays refused");
        st.remove_prompt("q1").await;
        assert!(read(&named).await.error.is_some(), "an answered card no longer names its sound");
    }

    /// A preview page's pictures follow the same rule, and a replaced page stops naming the old one.
    #[tokio::test]
    async fn a_peer_reads_a_picture_its_hosts_preview_names_until_the_page_is_replaced() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let scratch = tempdir().unwrap();
        let (old, new) = (scratch.path().join("old.png"), scratch.path().join("new.png"));
        std::fs::write(&old, PNG).unwrap();
        std::fs::write(&new, PNG).unwrap();
        let page = |p: &Path| format!("<img src=\"file:///{}\">", p.to_str().unwrap().replace('\\', "/"));
        let st = state();
        let proj = tempdir().unwrap();
        st.registry.upsert_interactive("s1", proj.path(), "proj", "2026-10-23T00:00:00Z");
        let peer = Transport::PeerMachine("mach-b".into());
        let push = |html: String| crate::daemon::preview::push("T".into(), Some("pg".into()), html, "chat".into(), Some("s1".into())).unwrap();
        let get = |p: &Path| call_as(st.clone(), peer.clone(), json!({"path": p.to_str().unwrap(), "session_id": "s1"}));

        push(page(&old));
        assert!(get(&old).await.result.is_some(), "the page's picture is served");
        assert!(get(&new).await.error.is_some(), "a picture the page does not name is refused");
        push(page(&new));
        assert!(get(&new).await.result.is_some());
        assert!(get(&old).await.error.is_some(), "a replaced page stops naming its old picture");
    }
}
