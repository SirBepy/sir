//! Streams a local video to a webview or phone page with HTTP range requests.
//!
//! A picture is inlined as base64; a 35 MB video cannot be, and a `<video>` seeks
//! only through `Range` requests. `open_media` (registry/image_read/media.rs) checks
//! a path once and registers it here under a random id; the page then loads
//! `GET /hooks/media/:id` (desktop, hook server) or `GET /api/media/:id?token=`
//! (phone, remote server). The id is the capability: nothing here takes a path from
//! a URL, so no request can name a file the check did not see. The store is bounded
//! and in memory, so ids die with the daemon and only the newest few survive.

use axum::{
    body::{Body, Bytes},
    extract::{Path as AxPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

/// Containers a webview plays natively. Anything else is refused at `open_media`.
pub(crate) fn video_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        _ => None,
    }
}

/// Whether `path` names a video container a webview plays.
pub(crate) fn is_video_path(path: &Path) -> bool {
    video_mime(path).is_some()
}

const MAX_ENTRIES: usize = 64;

struct Entry {
    id: String,
    path: PathBuf,
    mime: &'static str,
}

static STORE: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());

/// The id the page loads `path` by. The same file keeps one id, so reopening a video does not
/// churn the store, and the entry used longest ago goes when the store is full. A register or a
/// request moves its entry to the back, so a video still playing is never the one evicted.
pub(crate) fn register(path: PathBuf, mime: &'static str) -> String {
    let mut store = STORE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(i) = store.iter().position(|e| e.path == path) {
        let e = store.remove(i).expect("position is in range");
        let id = e.id.clone();
        store.push_back(e);
        return id;
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    store.push_back(Entry { id: id.clone(), path, mime });
    while store.len() > MAX_ENTRIES {
        store.pop_front();
    }
    id
}

fn lookup(id: &str) -> Option<(PathBuf, &'static str)> {
    let mut store = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let i = store.iter().position(|e| e.id == id)?;
    let e = store.remove(i)?;
    let out = (e.path.clone(), e.mime);
    store.push_back(e);
    Some(out)
}

/// What a `Range` header asks for, against a file of `len` bytes.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RangeAsk {
    /// No usable header: the whole file.
    Whole,
    /// Inclusive byte positions, already clamped to the file.
    Bytes(u64, u64),
    /// A range that starts past the end.
    Unsatisfiable,
}

/// A single `bytes=a-b`, `bytes=a-` or `bytes=-n` range. A header this does not understand
/// (another unit, several ranges) is ignored, which RFC 9110 allows: the whole file is sent.
pub(crate) fn parse_range(header_value: Option<&str>, len: u64) -> RangeAsk {
    let Some(spec) = header_value.and_then(|v| v.trim().strip_prefix("bytes=")) else {
        return RangeAsk::Whole;
    };
    if spec.contains(',') {
        return RangeAsk::Whole;
    }
    let Some((from, to)) = spec.trim().split_once('-') else {
        return RangeAsk::Whole;
    };
    let (from, to) = (from.trim(), to.trim());
    if len == 0 {
        return RangeAsk::Unsatisfiable;
    }
    if from.is_empty() {
        // `-n`: the last n bytes.
        let Ok(n) = to.parse::<u64>() else { return RangeAsk::Whole };
        if n == 0 {
            return RangeAsk::Unsatisfiable;
        }
        return RangeAsk::Bytes(len.saturating_sub(n), len - 1);
    }
    let Ok(start) = from.parse::<u64>() else { return RangeAsk::Whole };
    let end = if to.is_empty() {
        len - 1
    } else {
        match to.parse::<u64>() {
            Ok(e) => e.min(len - 1),
            Err(_) => return RangeAsk::Whole,
        }
    };
    if start >= len {
        return RangeAsk::Unsatisfiable;
    }
    // RFC 9110: a range whose first position is past its last is invalid, so it is ignored.
    if start > end {
        return RangeAsk::Whole;
    }
    RangeAsk::Bytes(start, end)
}

const CHUNK: usize = 256 * 1024;

fn plain(status: StatusCode) -> Response {
    status.into_response()
}

/// The video behind `id`, whole or the asked byte range.
pub(crate) async fn serve(id: &str, headers: &HeaderMap) -> Response {
    let Some((path, mime)) = lookup(id) else { return plain(StatusCode::NOT_FOUND) };
    // The path was canonical when `open_media` checked it. A file swapped for a link since then
    // would reach another file than the one confined, so a link is never followed.
    if tokio::fs::symlink_metadata(&path).await.map_or(true, |m| m.file_type().is_symlink()) {
        return plain(StatusCode::NOT_FOUND);
    }
    let Ok(mut file) = tokio::fs::File::open(&path).await else { return plain(StatusCode::NOT_FOUND) };
    let Ok(meta) = file.metadata().await else { return plain(StatusCode::NOT_FOUND) };
    if !meta.is_file() {
        return plain(StatusCode::NOT_FOUND);
    }
    let len = meta.len();
    let ask = parse_range(headers.get(header::RANGE).and_then(|v| v.to_str().ok()), len);
    let (status, start, end) = match ask {
        RangeAsk::Whole => (StatusCode::OK, 0, len.saturating_sub(1)),
        RangeAsk::Bytes(s, e) => (StatusCode::PARTIAL_CONTENT, s, e),
        RangeAsk::Unsatisfiable => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Body::empty())
                .unwrap_or_else(|_| plain(StatusCode::INTERNAL_SERVER_ERROR));
        }
    };
    let count = if len == 0 { 0 } else { end - start + 1 };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return plain(StatusCode::INTERNAL_SERVER_ERROR);
    }
    // Reads one chunk at a time, so a 3 GB file never sits in memory and a page that stops
    // watching drops the stream (the body future is dropped with the connection).
    let stream = futures_util::stream::unfold((file, count), |(mut file, left)| async move {
        if left == 0 {
            return None;
        }
        let mut buf = vec![0u8; (left.min(CHUNK as u64)) as usize];
        match file.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok::<Bytes, std::io::Error>(Bytes::from(buf)), (file, left - n as u64)))
            }
            Err(e) => Some((Err(e), (file, 0))),
        }
    });
    let mut out = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, count.to_string())
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if status == StatusCode::PARTIAL_CONTENT {
        out = out.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    }
    out.body(Body::from_stream(stream)).unwrap_or_else(|_| plain(StatusCode::INTERNAL_SERVER_ERROR))
}

/// The hook server's route: loopback only, guarded by `origin_guard` like the rendered pages.
pub(crate) async fn on_media_get(AxPath(id): AxPath<String>, headers: HeaderMap) -> Response {
    serve(&id, &headers).await
}

#[derive(serde::Deserialize)]
pub(super) struct TokenQuery {
    token: String,
}

/// The remote server's route. A `<video src>` cannot set an Authorization header, so it
/// self-authenticates with `?token=` like `/api/preview-render/:id`.
pub(super) async fn on_remote_media_get(
    State(ctx): State<std::sync::Arc<super::remote_server::RemoteCtx>>,
    AxPath(id): AxPath<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = super::remote_server::authenticate_token(&ctx, q.token).await {
        return resp;
    }
    serve(&id, &headers).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    // The store is process-wide: a test that fills it must not run beside one that serves from it.
    static STORE_GUARD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn temp_video(bytes: &[u8]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("demo.mp4");
        std::fs::write(&p, bytes).unwrap();
        (dir, p)
    }

    #[test]
    fn range_headers_parse_to_clamped_inclusive_positions() {
        assert_eq!(parse_range(None, 100), RangeAsk::Whole);
        assert_eq!(parse_range(Some("bytes=0-"), 100), RangeAsk::Bytes(0, 99));
        assert_eq!(parse_range(Some("bytes=10-19"), 100), RangeAsk::Bytes(10, 19));
        assert_eq!(parse_range(Some("bytes=90-5000"), 100), RangeAsk::Bytes(90, 99));
        assert_eq!(parse_range(Some("bytes=-10"), 100), RangeAsk::Bytes(90, 99));
        assert_eq!(parse_range(Some("bytes=-500"), 100), RangeAsk::Bytes(0, 99));
        assert_eq!(parse_range(Some("bytes=100-"), 100), RangeAsk::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=20-10"), 100), RangeAsk::Whole);
        // Not understood: ignored, so the whole file goes out.
        assert_eq!(parse_range(Some("items=0-5"), 100), RangeAsk::Whole);
        assert_eq!(parse_range(Some("bytes=0-5,10-20"), 100), RangeAsk::Whole);
        assert_eq!(parse_range(Some("bytes=a-b"), 100), RangeAsk::Whole);
    }

    #[test]
    fn only_native_video_containers_have_a_mime() {
        for (name, mime) in [("a.MP4", "video/mp4"), ("b.m4v", "video/mp4"), ("c.webm", "video/webm"), ("d.mov", "video/quicktime")] {
            assert_eq!(video_mime(Path::new(name)), Some(mime), "{name}");
        }
        for name in ["a.mkv", "a.avi", "a.png", "a.txt", "mp4", "a.mp4.exe"] {
            assert_eq!(video_mime(Path::new(name)), None, "{name}");
        }
    }

    #[test]
    fn one_file_keeps_one_id_and_a_full_store_drops_the_oldest() {
        let _g = STORE_GUARD.blocking_lock();
        let a = register(PathBuf::from("C:/media-test/a.mp4"), "video/mp4");
        assert_eq!(register(PathBuf::from("C:/media-test/a.mp4"), "video/mp4"), a);
        for i in 0..MAX_ENTRIES {
            register(PathBuf::from(format!("C:/media-test/fill{i}.mp4")), "video/mp4");
        }
        assert!(lookup(&a).is_none(), "the oldest id is gone once the store is full");
    }

    #[test]
    fn a_registered_or_requested_video_is_the_last_to_be_evicted() {
        let _g = STORE_GUARD.blocking_lock();
        let a = register(PathBuf::from("C:/media-lru/a.mp4"), "video/mp4");
        for i in 0..MAX_ENTRIES - 1 {
            register(PathBuf::from(format!("C:/media-lru/fill{i}.mp4")), "video/mp4");
        }
        // Still on screen: a seek asks for it, which keeps it.
        assert!(lookup(&a).is_some());
        for i in 0..MAX_ENTRIES - 1 {
            register(PathBuf::from(format!("C:/media-lru/more{i}.mp4")), "video/mp4");
        }
        assert!(lookup(&a).is_some(), "a video asked for lately survives newer registrations");
        assert_eq!(register(PathBuf::from("C:/media-lru/a.mp4"), "video/mp4"), a);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_file_swapped_for_a_link_after_registering_is_404() {
        let _g = STORE_GUARD.lock().await;
        let (dir, path) = temp_video(b"abc");
        let id = register(path.clone(), "video/mp4");
        let other = dir.path().join("other.mp4");
        std::fs::write(&other, b"secret").unwrap();
        std::fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert_eq!(serve(&id, &HeaderMap::new()).await.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_range_request_answers_206_with_only_those_bytes_and_seeking_works() {
        let _g = STORE_GUARD.lock().await;
        let data: Vec<u8> = (0..=255u8).cycle().take(1000).collect();
        let (_dir, path) = temp_video(&data);
        let id = register(path, "video/mp4");
        let mut h = HeaderMap::new();
        h.insert(header::RANGE, "bytes=100-199".parse().unwrap());
        let res = serve(&id, &h).await;
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(res.headers()[header::CONTENT_RANGE], "bytes 100-199/1000");
        assert_eq!(res.headers()[header::CONTENT_LENGTH], "100");
        assert_eq!(res.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(res.headers()[header::CONTENT_TYPE], "video/mp4");
        assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap().as_ref(), &data[100..200]);

        // Open-ended from the middle, then the tail: how a player seeks.
        h.insert(header::RANGE, "bytes=900-".parse().unwrap());
        let res = serve(&id, &h).await;
        assert_eq!(res.headers()[header::CONTENT_RANGE], "bytes 900-999/1000");
        assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap().as_ref(), &data[900..]);
    }

    #[tokio::test]
    async fn no_range_header_sends_the_whole_file_with_200() {
        let _g = STORE_GUARD.lock().await;
        let data = vec![7u8; CHUNK * 2 + 5];
        let (_dir, path) = temp_video(&data);
        let id = register(path, "video/mp4");
        let res = serve(&id, &HeaderMap::new()).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_LENGTH], (CHUNK * 2 + 5).to_string());
        assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap().len(), CHUNK * 2 + 5);
    }

    #[tokio::test]
    async fn a_range_past_the_end_is_416_and_an_unknown_id_is_404() {
        let _g = STORE_GUARD.lock().await;
        let (_dir, path) = temp_video(b"0123456789");
        let id = register(path, "video/mp4");
        let mut h = HeaderMap::new();
        h.insert(header::RANGE, "bytes=50-".parse().unwrap());
        let res = serve(&id, &h).await;
        assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(res.headers()[header::CONTENT_RANGE], "bytes */10");
        assert_eq!(serve("no-such-id", &HeaderMap::new()).await.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_file_deleted_after_registering_is_404_not_a_panic() {
        let _g = STORE_GUARD.lock().await;
        let (dir, path) = temp_video(b"abc");
        let id = register(path, "video/mp4");
        drop(dir);
        assert_eq!(serve(&id, &HeaderMap::new()).await.status(), StatusCode::NOT_FOUND);
    }
}
