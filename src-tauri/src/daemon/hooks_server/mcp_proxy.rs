//! `/mcp-proxy/:id`: a project MCP server's requests, forwarded with a fresh
//! bearer. The work is in `daemon::project_mcp_proxy`.

use axum::{
    body::Bytes,
    extract::{FromRequest, Path, Request},
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
};

/// A tool call's arguments can be large (attached text), and the default 2 MB cap would
/// turn one into a silent 413 the model reads as a broken server.
pub(super) const BODY_LIMIT_BYTES: usize = 64 * 1024 * 1024;

pub(super) async fn on_mcp_proxy(Path(id): Path<String>, method: Method, headers: HeaderMap, req: Request) -> Response {
    // The id is checked before the body is read: this route has no per-run secret (see
    // `project_mcp_proxy`), so an unknown id must cost nothing, not a 64 MiB buffer.
    if !crate::daemon::project_mcp_proxy::is_known(&id) {
        return (StatusCode::NOT_FOUND, "unknown project MCP proxy id").into_response();
    }
    // `Bytes` still reads through the route's `DefaultBodyLimit`.
    let body = match Bytes::from_request(req, &()).await {
        Ok(body) => body,
        Err(rejection) => return rejection.into_response(),
    };
    let store = crate::daemon::mcp_oauth::store_path();
    crate::daemon::project_mcp_proxy::forward(store.as_deref(), &id, method, &headers, body).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::any;

    /// The route as `mod.rs` mounts it, so the `:id` capture, every method and the body cap
    /// are the ones a real child hits.
    #[tokio::test]
    async fn the_mounted_route_answers_any_method_and_hides_an_unknown_id() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = axum::Router::new().route(
            "/mcp-proxy/:id",
            any(on_mcp_proxy).layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT_BYTES)),
        );
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        let c = reqwest::Client::new();
        for m in [reqwest::Method::POST, reqwest::Method::GET, reqwest::Method::DELETE] {
            let r = c.request(m, format!("http://127.0.0.1:{port}/mcp-proxy/nope")).body("{}").send().await.unwrap();
            assert_eq!(r.status(), 404);
        }
    }

    /// pc-1815: an unknown id is refused before its body is read, so a body over the cap
    /// is a 404 and not a 413 (the old extractor buffered first). A known id still meets
    /// the cap.
    #[tokio::test]
    async fn an_unknown_id_is_refused_before_the_body_is_read_and_a_known_one_meets_the_cap() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = axum::Router::new().route("/mcp-proxy/:id", any(on_mcp_proxy).layer(axum::extract::DefaultBodyLimit::max(16)));
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        let c = reqwest::Client::new();
        let post = |id: String| c.post(format!("http://127.0.0.1:{port}/mcp-proxy/{id}")).body(vec![b'x'; 4096]).send();
        assert_eq!(post("nope".into()).await.unwrap().status(), 404, "an unknown id never reaches the body");
        let known = crate::daemon::project_mcp_proxy::proxy_url(port, "http://127.0.0.1:1/never-called");
        let id = known.rsplit('/').next().unwrap().to_string();
        assert_eq!(post(id).await.unwrap().status(), 413, "a known id still meets the cap");
    }
}
