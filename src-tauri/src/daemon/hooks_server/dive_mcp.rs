//! `/dive-mcp/:id`: the only door a deep-dive worker's `claude` has to rodge.
//! The allowlist and the counters are in `daemon::triage_link::dive::ctl`; this
//! file is the HTTP shell around them. POST only: rodge's MCP server is
//! stateless, so there is no event stream to serve.

use axum::{
    body::Bytes,
    extract::{FromRequest, Path, Request},
    http::{header, Method, StatusCode},
    response::{IntoResponse, Response},
};

/// A tool call is a few kilobytes; the controller refuses anything near this.
pub(super) const BODY_LIMIT_BYTES: usize = 512 * 1024;

pub(super) async fn on_dive_mcp(Path(id): Path<String>, method: Method, req: Request) -> Response {
    // Checked before the body is read: the route has no secret but the random id.
    let Some(ctl) = crate::daemon::triage_link::dive::lookup(&id) else {
        return (StatusCode::NOT_FOUND, "no such dive").into_response();
    };
    if method != Method::POST {
        return (StatusCode::METHOD_NOT_ALLOWED, "POST only").into_response();
    }
    let body = match Bytes::from_request(req, &()).await {
        Ok(b) => b,
        Err(rejection) => return rejection.into_response(),
    };
    match crate::daemon::triage_link::dive::handle(&ctl, &body).await {
        None => StatusCode::ACCEPTED.into_response(),
        Some(v) => ([(header::CONTENT_TYPE, "application/json")], v.to_string()).into_response(),
    }
}
