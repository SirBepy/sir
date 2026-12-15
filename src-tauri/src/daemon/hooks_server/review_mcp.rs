//! `/review-mcp/:id`: the only door a session review's `claude` has to the daemon. What it may do is decided in
//! `daemon::brain::review_ctl`; this file is the HTTP shell around it. POST only: the door is stateless.

use axum::{
    body::Bytes,
    extract::{FromRequest, Path, Request},
    http::{header, Method, StatusCode},
    response::{IntoResponse, Response},
};

/// A report is a few hundred characters; the controller refuses anything over its own cap.
pub(super) const BODY_LIMIT_BYTES: usize = 64 * 1024;

pub(super) async fn on_review_mcp(Path(id): Path<String>, method: Method, req: Request) -> Response {
    // Checked before the body is read: the route has no secret but the random id.
    let Some(ctl) = crate::daemon::brain::review_ctl::lookup(&id) else {
        return (StatusCode::NOT_FOUND, "no such review").into_response();
    };
    if method != Method::POST {
        return (StatusCode::METHOD_NOT_ALLOWED, "POST only").into_response();
    }
    let body = match Bytes::from_request(req, &()).await {
        Ok(b) => b,
        Err(rejection) => return rejection.into_response(),
    };
    match ctl.handle(&body) {
        None => StatusCode::ACCEPTED.into_response(),
        Some(v) => ([(header::CONTENT_TYPE, "application/json")], v.to_string()).into_response(),
    }
}
