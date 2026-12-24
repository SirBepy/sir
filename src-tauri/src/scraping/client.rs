//! claude.ai reads that still use a stored sessionKey cookie (org list, web
//! identity), plus the parser for the usage body the CLI's `get_usage` returns.
//! The plan-limit poll itself goes through the CLI (`usage::cli_read`).

use crate::types::UsageSnapshot;
use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use std::time::Duration;

const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
     (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// One entry from `GET /api/organizations`. Widened (multi-account milestone
/// 01) beyond the bare `uuid` so the add-account wizard's cross-check can
/// report a human-readable org name; `name` is best-effort (`None` if the API
/// shape ever changes) and never blocks the uuid-based cross-check itself.
#[derive(Deserialize, Clone, Debug)]
pub struct OrgListEntry {
    pub uuid: String,
    #[serde(default)]
    pub name: Option<String>,
}

/// Identity of the account behind a sessionKey cookie, from
/// `GET /api/account` (validated live 2026-07-08, ai_todo 167): unlike
/// `/api/organizations` this DOES return the email, plus every org the
/// account is a member of. Used by the add-account wizard's browser-cookie
/// identity fallback when the CLI never writes `oauthAccount`.
#[derive(Deserialize, Clone, Debug)]
pub struct WebAccountIdentity {
    pub email_address: String,
    #[serde(default)]
    pub memberships: Vec<WebAccountMembership>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct WebAccountMembership {
    pub organization: WebAccountOrg,
}

/// One org from a membership. `capabilities` matters: a single account can
/// belong to several orgs (observed live: a `["claude_max","chat"]`
/// subscription org AND an `["api","api_individual"]` Console org) - only a
/// chat-capable org is the claude.ai subscription identity we want.
#[derive(Deserialize, Clone, Debug)]
pub struct WebAccountOrg {
    pub uuid: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    /// Set on Team/Enterprise orgs instead of a `claude_*` capability string
    /// (observed live 2026-07-09, ai_todo 173: `capabilities: ["raven",
    /// "chat"]`, `raven_type: "team"` - no `claude_team` anywhere). `None` for
    /// plain individual-subscription orgs, which still carry `claude_max`/
    /// `claude_pro` etc. directly in `capabilities`.
    #[serde(default)]
    pub raven_type: Option<String>,
}

impl WebAccountIdentity {
    /// The claude.ai subscription org: first membership whose capabilities
    /// include "chat", falling back to the first membership at all (better a
    /// slightly-off org than a dead-end for a shape we haven't seen).
    pub fn chat_org(&self) -> Option<&WebAccountOrg> {
        self.memberships
            .iter()
            .find(|m| m.organization.capabilities.iter().any(|c| c == "chat"))
            .or_else(|| self.memberships.first())
            .map(|m| &m.organization)
    }
}

impl WebAccountIdentity {
    /// The Console (API) org: first membership whose capabilities include
    /// "api". Its uuid is what the Console credit and spend-limit routes key on.
    pub fn api_org(&self) -> Option<&WebAccountOrg> {
        self.memberships
            .iter()
            .map(|m| &m.organization)
            .find(|o| o.capabilities.iter().any(|c| c == "api"))
    }
}

impl WebAccountOrg {
    /// Subscription tier in the same vocabulary the CLI's `oauthAccount`
    /// uses for `organizationType` ("claude_max", "claude_pro", ...): the
    /// first `claude_*` capability. Team/Enterprise orgs don't carry one of
    /// those - they signal their tier via `raven_type` instead (ai_todo 173)
    /// - so fall back to `"claude_" + raven_type` (e.g. `raven_type: "team"`
    /// -> `"claude_team"`), which lines up with `tierLabel()`'s `KNOWN_TIERS`
    /// map on the frontend. `None` only when neither source states a tier.
    pub fn subscription_tier(&self) -> Option<String> {
        self.capabilities
            .iter()
            .find(|c| c.starts_with("claude_"))
            .cloned()
            .or_else(|| self.raven_type.as_deref().map(|t| format!("claude_{t}")))
    }
}

/// Errors that callers may want to react to distinctly.
#[derive(thiserror::Error, Debug)]
pub enum ScrapeError {
    #[error("unauthorized (session expired)")]
    Unauthorized,
    #[error("forbidden")]
    Forbidden,
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

pub(super) fn http_client() -> Result<reqwest::Client, ScrapeError> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(10))
        .build()
        .context("building http client")
        .map_err(ScrapeError::Other)
}

/// `GET /api/organizations` for the session behind `session_key`. Used by the
/// legacy `session.txt` history migration (does the old cookie's org list
/// contain a new account's `organizationUuid`?).
pub async fn fetch_org_list(base_url: &str, session_key: &str)
    -> Result<Vec<OrgListEntry>, ScrapeError>
{
    let client = http_client()?;
    let cookie_header = format!("sessionKey={session_key}");
    let orgs_url = format!("{base_url}/api/organizations");
    let orgs_resp = client.get(&orgs_url)
        .header("cookie", &cookie_header)
        .header("accept", "application/json")
        .header("referer", format!("{base_url}/settings/usage"))
        .send().await
        .context("GET /api/organizations")
        .map_err(ScrapeError::Other)?;

    let status = orgs_resp.status();
    if status.as_u16() == 401 { return Err(ScrapeError::Unauthorized); }
    if status.as_u16() == 403 { return Err(ScrapeError::Forbidden); }
    if !status.is_success() {
        return Err(ScrapeError::Other(anyhow!(
            "organizations HTTP {}",
            status.as_u16()
        )));
    }

    orgs_resp.json().await.context("parsing org list").map_err(ScrapeError::Other)
}

/// `GET /api/account` for the session behind `session_key`: the account's
/// email + org memberships. The API-credit Console login uses it to find the
/// API org behind the Console cookie.
pub async fn fetch_web_account(base_url: &str, session_key: &str)
    -> Result<WebAccountIdentity, ScrapeError>
{
    let client = http_client()?;
    let url = format!("{base_url}/api/account");
    let resp = client.get(&url)
        .header("cookie", format!("sessionKey={session_key}"))
        .header("accept", "application/json")
        .header("referer", format!("{base_url}/settings/usage"))
        .send().await
        .context("GET /api/account")
        .map_err(ScrapeError::Other)?;

    let status = resp.status();
    if status.as_u16() == 401 { return Err(ScrapeError::Unauthorized); }
    if status.as_u16() == 403 { return Err(ScrapeError::Forbidden); }
    if !status.is_success() {
        return Err(ScrapeError::Other(anyhow!("account HTTP {}", status.as_u16())));
    }

    resp.json().await.context("parsing account identity").map_err(ScrapeError::Other)
}

/// The API returns { five_hour, seven_day, extra_usage } without a
/// captured_at field; we stamp that ourselves. A whole window comes back as
/// `null` (not just its `resets_at`) while the account is idle, so each is
/// optional here and read as 0% by `idle_window`.
#[derive(Deserialize)]
struct RawUsage {
    #[serde(default)]
    five_hour: Option<crate::types::WindowUsage>,
    #[serde(default)]
    seven_day: Option<crate::types::WindowUsage>,
    #[serde(default)]
    extra_usage: Option<crate::types::ExtraUsage>,
    /// Per-limit list the plan actually enforces (`kind` is "session" for the
    /// 5h window, "weekly_all", ...). Absent on older response shapes.
    /// Read as a raw value: a reshaped `limits` must degrade to "limited",
    /// never fail the whole poll the way a typed field would.
    #[serde(default)]
    limits: Option<serde_json::Value>,
}

/// Whether the plan enforces a 5h limit. A plan without one answers
/// `"five_hour": null` AND leaves `session` out of `limits` (read live
/// 2026-11-03 on a plan after Anthropic dropped the 5h window); an idle plan
/// that still has one lists `session` with `is_active: false`. A response
/// with no `limits` list at all, or one that is not an array, counts as
/// limited, so an unfamiliar shape never hides a ring.
fn has_five_hour_limit(five_hour: &Option<crate::types::WindowUsage>, limits: &Option<serde_json::Value>) -> bool {
    if five_hour.is_some() {
        return true;
    }
    match limits.as_ref().and_then(|l| l.as_array()) {
        Some(list) => list.iter().any(|x| x.get("kind").and_then(|k| k.as_str()) == Some("session")),
        None => true,
    }
}

fn idle_window() -> crate::types::WindowUsage {
    crate::types::WindowUsage { utilization: 0.0, resets_at: String::new() }
}

/// The snapshot for one usage answer. `account_id` stays `None`: the caller
/// (scheduler) stamps it once it knows which registered account the read was
/// for; neither the org uuid nor the CLI's own login knows the app-level id.
fn snapshot_from_raw(raw: RawUsage) -> UsageSnapshot {
    let five_hour_limited = has_five_hour_limit(&raw.five_hour, &raw.limits);
    UsageSnapshot {
        captured_at: chrono::Utc::now().to_rfc3339(),
        five_hour: raw.five_hour.unwrap_or_else(idle_window),
        five_hour_limited,
        seven_day: raw.seven_day.unwrap_or_else(idle_window),
        extra_usage: raw.extra_usage,
        account_id: None,
    }
}

/// The snapshot for a usage answer that is already JSON: the `rate_limits`
/// block of the CLI's `get_usage` reply has the same shape as the claude.ai
/// usage route's body (`five_hour`, `seven_day`, `extra_usage`, `limits`), so
/// both read through one parser. `None` when the value is not that shape or
/// carries neither window: an answer with no figures is unknown, and the
/// caller must not turn it into "0% used".
pub(crate) fn snapshot_from_usage_json(value: serde_json::Value) -> Option<UsageSnapshot> {
    let raw: RawUsage = serde_json::from_value(value).ok()?;
    if raw.five_hour.is_none() && raw.seven_day.is_none() {
        return None;
    }
    Some(snapshot_from_raw(raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn happy_path_returns_snapshot() {
        let snap = snapshot_for(r#"{
            "five_hour": {"utilization": 10.0, "resets_at": "x"},
            "seven_day": {"utilization": 5.0, "resets_at": "y"}
        }"#);
        assert_eq!(snap.five_hour.utilization, 10.0);
        assert_eq!(snap.seven_day.utilization, 5.0);
    }

    #[test]
    fn null_window_reads_as_idle_zero_percent() {
        // Live 2026-11-01: an idle account answers `"five_hour": null`, which
        // failed every poll ("expected struct WindowUsage") and left the
        // dashboard card on "No data yet".
        let snap = snapshot_for(r#"{
            "five_hour": null,
            "seven_day": {"utilization": 94.0, "resets_at": "y"}
        }"#);
        assert_eq!(snap.five_hour.utilization, 0.0);
        assert_eq!(snap.five_hour.resets_at, "");
        assert_eq!(snap.seven_day.utilization, 94.0);
    }

    fn snapshot_for(body: &str) -> UsageSnapshot {
        snapshot_from_usage_json(serde_json::from_str(body).unwrap()).expect("a usage body with a window")
    }

    /// Shapes read live 2026-11-03: a plan with no 5h limit has a null
    /// `five_hour` and no `session` kind; an idle plan that has one lists it
    /// inactive and still sends a zeroed `five_hour`.
    #[test]
    fn a_plan_without_a_session_limit_is_not_five_hour_limited() {
        let snap = snapshot_for(r#"{
            "five_hour": null,
            "seven_day": {"utilization": 36.0, "resets_at": "y"},
            "limits": [{"kind": "weekly_all", "percent": 36, "is_active": true}]
        }"#);
        assert!(!snap.five_hour_limited);
    }

    #[test]
    fn an_idle_session_limit_is_still_five_hour_limited() {
        let snap = snapshot_for(r#"{
            "five_hour": {"utilization": 0.0, "resets_at": null},
            "seven_day": {"utilization": 8.0, "resets_at": "y"},
            "limits": [{"kind": "session", "percent": 0, "is_active": false},
                       {"kind": "weekly_all", "percent": 8, "is_active": true}]
        }"#);
        assert!(snap.five_hour_limited);
    }

    #[test]
    fn a_null_five_hour_with_no_limits_list_counts_as_limited() {
        let snap = snapshot_for(r#"{
            "five_hour": null,
            "seven_day": {"utilization": 36.0, "resets_at": "y"}
        }"#);
        assert!(snap.five_hour_limited);
    }

    #[test]
    fn a_reshaped_limits_field_does_not_fail_the_poll_and_counts_as_limited() {
        let snap = snapshot_for(r#"{
            "five_hour": null,
            "seven_day": {"utilization": 36.0, "resets_at": "y"},
            "limits": {"session": {"percent": 0}}
        }"#);
        assert!(snap.five_hour_limited);
    }

    #[tokio::test]
    async fn fetch_org_list_unauthorized_on_401() {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("GET", "/api/organizations")
            .with_status(401).create_async().await;
        let err = fetch_org_list(&server.url(), "sk-bad").await.unwrap_err();
        assert!(matches!(err, ScrapeError::Unauthorized));
    }

    #[tokio::test]
    async fn fetch_org_list_captures_name_when_present() {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("GET", "/api/organizations")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(r#"[{"uuid":"ORG-1","name":"Fibo Studio"}]"#)
            .create_async().await;
        let orgs = fetch_org_list(&server.url(), "sk-abc").await.unwrap();
        assert_eq!(orgs.len(), 1);
        assert_eq!(orgs[0].uuid, "ORG-1");
        assert_eq!(orgs[0].name.as_deref(), Some("Fibo Studio"));
    }

    #[tokio::test]
    async fn fetch_org_list_name_defaults_to_none_when_absent() {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("GET", "/api/organizations")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(r#"[{"uuid":"ORG-1"}]"#)
            .create_async().await;
        let orgs = fetch_org_list(&server.url(), "sk-abc").await.unwrap();
        assert_eq!(orgs[0].name, None);
    }

    // Trimmed live /api/account shape (2026-07-08): a Max subscription org
    // plus an API-only Console org on the same email.
    const ACCOUNT_BODY: &str = r#"{
        "uuid": "acct-uuid",
        "email_address": "joe@example.com",
        "display_name": "Joe",
        "memberships": [
            {"organization": {"uuid": "ORG-API", "name": "Individual Org", "capabilities": ["api", "api_individual"]}},
            {"organization": {"uuid": "ORG-CHAT", "name": "Joe's Organization", "capabilities": ["claude_max", "chat"]}}
        ]
    }"#;

    #[tokio::test]
    async fn fetch_web_account_parses_email_and_picks_chat_org() {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("GET", "/api/account")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(ACCOUNT_BODY)
            .create_async().await;
        let account = fetch_web_account(&server.url(), "sk-abc").await.unwrap();
        assert_eq!(account.email_address, "joe@example.com");
        let org = account.chat_org().expect("expected a chat org");
        assert_eq!(org.uuid, "ORG-CHAT", "must pick the chat-capable org, not the first");
        assert_eq!(org.name.as_deref(), Some("Joe's Organization"));
        assert_eq!(org.subscription_tier().as_deref(), Some("claude_max"));
    }

    #[tokio::test]
    async fn fetch_web_account_unauthorized_on_401() {
        let mut server = mockito::Server::new_async().await;
        let _m = server.mock("GET", "/api/account")
            .with_status(401).create_async().await;
        let err = fetch_web_account(&server.url(), "sk-bad").await.unwrap_err();
        assert!(matches!(err, ScrapeError::Unauthorized));
    }

    #[test]
    fn subscription_tier_falls_back_to_raven_type_for_team_orgs() {
        // Trimmed live shape (ai_todo 173, 2026-07-09): a Team org has no
        // `claude_*` capability at all - the tier only shows up as
        // `raven_type`. `capabilities: ["raven","chat"]` alone must not
        // resolve to a tier; `raven_type` is what makes it "claude_team".
        let org: WebAccountOrg = serde_json::from_str(
            r#"{"uuid": "ORG-TEAM", "capabilities": ["raven", "chat"], "raven_type": "team"}"#,
        ).unwrap();
        assert_eq!(org.subscription_tier().as_deref(), Some("claude_team"));
    }

    #[test]
    fn chat_org_falls_back_to_first_membership_when_none_chat_capable() {
        let account: WebAccountIdentity = serde_json::from_str(r#"{
            "email_address": "a@x.com",
            "memberships": [
                {"organization": {"uuid": "ORG-1", "capabilities": ["api"]}},
                {"organization": {"uuid": "ORG-2"}}
            ]
        }"#).unwrap();
        assert_eq!(account.chat_org().unwrap().uuid, "ORG-1");
        assert_eq!(account.chat_org().unwrap().subscription_tier(), None);
    }

    #[test]
    fn api_org_picks_the_api_capable_membership_not_the_chat_one() {
        let account: WebAccountIdentity = serde_json::from_str(ACCOUNT_BODY).unwrap();
        assert_eq!(account.api_org().unwrap().uuid, "ORG-API");
        let chat_only: WebAccountIdentity = serde_json::from_str(
            r#"{"email_address":"a@x.com","memberships":[{"organization":{"uuid":"C","capabilities":["chat"]}}]}"#,
        ).unwrap();
        assert!(chat_only.api_org().is_none());
    }

    #[test]
    fn chat_org_none_when_no_memberships() {
        let account: WebAccountIdentity =
            serde_json::from_str(r#"{"email_address": "a@x.com"}"#).unwrap();
        assert!(account.chat_org().is_none());
    }

}
