//! Times every request on the remote server (`remote_server.rs` layers [`time_request`]
//! over its whole router) and feeds [`ReqCounters`]. What a request was is learnt while
//! it runs, from a task-local the middleware scopes: the token check names the device
//! ([`tag_device`]) and `/api/rpc` names its RPC once the allowlist passed it
//! ([`tag_method`]). Per request this costs two short locks and no disk write; a request
//! that waited [`SLOW_MS`] or more is also one `[remote-req]` line in `daemon.log`.

use super::counters::{Done, Outcome, ReqCounters, SLOW_MS};
use axum::body::HttpBody as _;
use axum::extract::{MatchedPath, Request, State};
use axum::http::header::{CONTENT_ENCODING, CONTENT_LENGTH};
use axum::middleware::Next;
use axum::response::Response;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Instant;

/// The paired machines probe it every few seconds; it says nothing about the phone.
const HEALTH_PATH: &str = "/api/health";

pub struct ReqTimer {
    /// Off until the watch starts, so a server without one (tests) keeps no counters.
    enabled: AtomicBool,
    next_id: AtomicU64,
    counters: Mutex<ReqCounters>,
}

impl ReqTimer {
    pub fn new(enabled: bool) -> Self {
        Self { enabled: AtomicBool::new(enabled), next_id: AtomicU64::new(0), counters: Mutex::default() }
    }

    pub fn enable(&self) {
        self.enabled.store(true, Ordering::SeqCst);
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, ReqCounters> {
        self.counters.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn in_flight(&self) -> (u32, Option<u64>) {
        self.lock().in_flight(Instant::now())
    }

    pub fn note_incidents(&self, ids: &[String]) {
        self.lock().note_incidents(ids);
    }

    pub fn due_in(&self, now: u64) -> Option<u64> {
        self.lock().due_in(now)
    }

    pub fn roll(&self, now: u64, force: bool) -> Option<Value> {
        self.lock().roll(now, force)
    }
}

static TIMER: OnceLock<Arc<ReqTimer>> = OnceLock::new();

/// The process's timer, shared by the remote server and the watch.
pub fn timer() -> Arc<ReqTimer> {
    TIMER.get_or_init(|| Arc::new(ReqTimer::new(false))).clone()
}

#[derive(Default)]
struct Tag {
    kind: Option<&'static str>,
    dev: Option<String>,
    method: Option<String>,
}

tokio::task_local! {
    static TAG: Arc<Mutex<Tag>>;
}

fn with_tag(f: impl FnOnce(&mut Tag)) {
    let _ = TAG.try_with(|t| f(&mut t.lock().unwrap_or_else(|e| e.into_inner())));
}

/// The token check passed: `phone` or `peer` (a paired machine, left out of the counters).
pub fn tag_device(kind: &'static str, device: &str) {
    with_tag(|t| {
        t.kind = Some(kind);
        t.dev = Some(device.to_string());
    });
}

/// `/api/rpc` dispatches `method` (only an allowlisted one, so the labels stay bounded).
pub fn tag_method(method: &str) {
    with_tag(|t| t.method = Some(method.to_string()));
}

/// The route pattern (`/api/sessions/:id/send`), or for the SPA fallback a class of the
/// path, never the raw path: the labels must stay a small set.
fn route_label(req: &Request) -> String {
    if let Some(p) = req.extensions().get::<MatchedPath>() {
        return p.as_str().to_string();
    }
    let path = req.uri().path();
    if path.starts_with("/assets/") {
        "static:assets".into()
    } else if path.rsplit('/').next().is_some_and(|last| last.contains('.')) {
        "static:file".into()
    } else {
        "page".into()
    }
}

/// One request between its arrival and its answer; dropped unanswered, it counts as
/// `dropped` (hyper cancels the handler when the client or the tunnel gives up).
struct Pending {
    timer: Arc<ReqTimer>,
    id: u64,
    start: Instant,
    tag: Arc<Mutex<Tag>>,
    route: String,
    up_bytes: Option<u64>,
    done: bool,
}

impl Pending {
    fn finish(&mut self, outcome: Outcome, bytes: Option<u64>, gzip: bool) {
        self.done = true;
        let ms = self.start.elapsed().as_millis().min(u32::MAX as u128) as u32;
        let (kind, dev, method) = {
            let t = self.tag.lock().unwrap_or_else(|e| e.into_inner());
            (t.kind, t.dev.clone(), t.method.clone())
        };
        let kind = kind.unwrap_or("anon");
        // A paired machine and the desktop's own dictation are not the phone.
        let counted = kind != "peer" && kind != "desktop" && self.route != HEALTH_PATH;
        let done = counted.then(|| Done { kind, method: method.unwrap_or_else(|| self.route.clone()), outcome, ms, up_bytes: self.up_bytes, bytes, gzip });
        self.timer.lock().finish(self.id, done.as_ref());
        if let Some(d) = done.filter(|d| d.ms >= SLOW_MS) {
            let status = match d.outcome {
                Outcome::Status(s) => s.to_string(),
                Outcome::Dropped => "dropped".into(),
            };
            log::info!(
                "[remote-req] dev={} kind={} method={} status={status} ms={} up={} bytes={} gzip={}",
                dev.as_deref().map(|d| d.chars().take(8).collect::<String>()).unwrap_or_else(|| "-".into()),
                d.kind,
                d.method,
                d.ms,
                d.up_bytes.map(|b| b.to_string()).unwrap_or_else(|| "-".into()),
                d.bytes.map(|b| b.to_string()).unwrap_or_else(|| "-".into()),
                d.gzip,
            );
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if !self.done {
            self.finish(Outcome::Dropped, None, false);
        }
    }
}

/// The middleware: times the request to its answer's head (the handler's whole work for
/// an RPC, reading its body included; a WebSocket's upgrade only), with the answer's
/// status, body size and gzip.
pub async fn time_request(State(timer): State<Arc<ReqTimer>>, req: Request, next: Next) -> Response {
    if !timer.enabled.load(Ordering::Relaxed) {
        return next.run(req).await;
    }
    let id = timer.next_id.fetch_add(1, Ordering::Relaxed);
    let start = Instant::now();
    timer.lock().start(id, start);
    let tag = Arc::new(Mutex::new(Tag::default()));
    let up_bytes = req.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok());
    let mut pending = Pending { timer: timer.clone(), id, start, tag: tag.clone(), route: route_label(&req), up_bytes, done: false };
    let resp = TAG.scope(tag, next.run(req)).await;
    let bytes = resp.body().size_hint().exact();
    let gzip = resp.headers().get(CONTENT_ENCODING).is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"gzip"));
    pending.finish(Outcome::Status(resp.status().as_u16()), bytes, gzip);
    resp
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;
    use axum::routing::{get, post};
    use axum::Router;

    async fn serve(router: Router) -> String {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        base
    }

    fn row<'a>(rec: &'a Value, kind: &str, method: &str) -> Option<&'a Value> {
        rec["methods"].as_array().unwrap().iter().find(|r| r["kind"] == kind && r["method"] == method)
    }

    /// Over real HTTP: an RPC is counted under its own name with its status, body bytes
    /// and gzip, a route under its pattern, the SPA fallback under a class of path, a
    /// refused request under `anon`; the health probe, a peer machine and the desktop's
/// dictation are left out.
    #[tokio::test]
    async fn the_middleware_counts_each_request_under_its_method_with_status_bytes_and_gzip() {
        let timer = Arc::new(ReqTimer::new(true));
        let app = Router::new()
            .route(
                "/api/rpc",
                post(|| async {
                    tag_device("phone", "5119c3c7ffff");
                    tag_method("list_instances");
                    ([(CONTENT_ENCODING, "gzip")], vec![1u8; 300]).into_response()
                }),
            )
            .route("/api/sessions/:id/send", post(|| async { axum::http::StatusCode::NOT_FOUND }))
            .route(
                "/api/peer",
                get(|| async {
                    tag_device("peer", "mac");
                    "x"
                }),
            )
            .route(
                "/ws/transcribe",
                get(|| async {
                    tag_device("desktop", "desktop");
                    "x"
                }),
            )
            .route(HEALTH_PATH, get(|| async { "ok" }))
            .fallback(|| async { "page" })
            .layer(axum::middleware::from_fn_with_state(timer.clone(), time_request));
        let base = serve(app).await;
        let http = reqwest::Client::builder().no_gzip().build().unwrap();
        http.post(format!("{base}/api/rpc")).body(vec![0u8; 42]).send().await.unwrap();
        http.get(format!("{base}/ws/transcribe")).send().await.unwrap();
        http.post(format!("{base}/api/sessions/abc/send")).send().await.unwrap();
        http.get(format!("{base}/api/peer")).send().await.unwrap();
        http.get(format!("{base}{HEALTH_PATH}")).send().await.unwrap();
        http.get(format!("{base}/assets/main-abc.js")).send().await.unwrap();
        http.get(format!("{base}/icons/icon-192.png")).send().await.unwrap();
        http.get(format!("{base}/some/route")).send().await.unwrap();

        assert_eq!(timer.in_flight().0, 0, "every answered request left the in-flight set");
        timer.roll(0, false);
        let rec = timer.roll(1, true).expect("a window with requests");
        let rpc = row(&rec, "phone", "list_instances").expect("the RPC by its own name");
        assert_eq!((rpc["n"].clone(), rpc["ok"].clone(), rpc["bytes"].clone(), rpc["gzip"].clone()), (1.into(), 1.into(), 300.into(), 1.into()));
        assert_eq!(rpc["up_bytes"], 42);
        assert_eq!(row(&rec, "anon", "/api/sessions/:id/send").expect("the route pattern")["err4"], 1);
        assert!(row(&rec, "anon", "static:assets").is_some());
        assert!(row(&rec, "anon", "static:file").is_some());
        assert!(row(&rec, "anon", "page").is_some());
        assert_eq!(rec["methods"].as_array().unwrap().len(), 5, "the health probe, the peer and the desktop are not counted: {rec}");
    }

    /// A request whose handler never answered, dropped by hyper, counts as `dropped`.
    #[test]
    fn a_request_dropped_before_its_answer_counts_as_dropped() {
        let timer = Arc::new(ReqTimer::new(true));
        let start = Instant::now();
        timer.lock().start(7, start);
        let tag = Arc::new(Mutex::new(Tag { kind: Some("phone"), dev: Some("d".into()), method: Some("load_history_page".into()) }));
        assert_eq!(timer.in_flight().0, 1);
        drop(Pending { timer: timer.clone(), id: 7, start, tag, route: "/api/rpc".into(), up_bytes: None, done: false });
        assert_eq!(timer.in_flight().0, 0);
        timer.roll(0, false);
        let rec = timer.roll(1, true).unwrap();
        assert_eq!(row(&rec, "phone", "load_history_page").unwrap()["dropped"], 1);
    }

    /// A timer that was never enabled (no watch running) keeps nothing.
    #[tokio::test]
    async fn a_disabled_timer_counts_nothing() {
        let timer = Arc::new(ReqTimer::new(false));
        let app = Router::new()
            .route("/x", get(|| async { "x" }))
            .layer(axum::middleware::from_fn_with_state(timer.clone(), time_request));
        let base = serve(app).await;
        reqwest::get(format!("{base}/x")).await.unwrap();
        timer.roll(0, false);
        assert!(timer.roll(1, true).is_none());
    }
}
