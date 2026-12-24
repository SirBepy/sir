//! What a signed-in Codex account reports about itself (round C2c): the models it offers with the
//! reasoning efforts each takes (`model/list`) and its plan limits (`account/rateLimits/read`).
//! Pure readers over the reply JSON, checked against the `codex-cli` 0.180.0 generated schema
//! (`ModelListResponse`, `GetAccountRateLimitsResponse`); no live reply has been read yet, so a
//! field a reply lacks reads as unknown, never as a guess.

use serde_json::{json, Value};

use crate::accounts::model::HarnessModel;

/// Most `model/list` pages one read follows: the catalog is a few dozen models, so a server that
/// keeps handing out cursors is not honest and the read stops with what it has.
pub const MAX_MODEL_PAGES: usize = 10;

/// One model the account may run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexModel {
    /// What `thread/start` and `turn/start` take as `model`.
    pub id: String,
    pub label: String,
    /// The reasoning efforts the model supports, in the server's order.
    pub efforts: Vec<String>,
    pub is_default: bool,
}

impl CodexModel {
    /// The account registry's shape of the same model.
    pub fn to_harness(&self) -> HarnessModel {
        HarnessModel { id: self.id.clone(), label: self.label.clone(), efforts: self.efforts.clone() }
    }
}

/// The model a new chat starts on: the one the server marks default, else the first.
pub fn default_model(models: &[CodexModel]) -> Option<String> {
    models.iter().find(|m| m.is_default).or_else(|| models.first()).map(|m| m.id.clone())
}

/// `model/list`'s params for one page. Hidden models stay hidden: they are not in the picker.
pub fn model_list_params(cursor: Option<&str>) -> Value {
    let mut v = json!({"includeHidden": false});
    if let Some(c) = cursor.filter(|c| !c.is_empty()) {
        v["cursor"] = json!(c);
    }
    v
}

/// The models of one `model/list` page and the cursor of the next, if any. A hidden model, and
/// one that names no id, is left out; an effort list that names nothing is empty.
pub fn parse_model_page(reply: &Value) -> (Vec<CodexModel>, Option<String>) {
    let models = reply
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|m| m.get("hidden").and_then(Value::as_bool) != Some(true))
        .filter_map(|m| {
            let text = |k: &str| m.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            let id = text("model").or_else(|| text("id"))?;
            let efforts = m
                .get("supportedReasoningEfforts")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|e| e.get("reasoningEffort").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string))
                .collect();
            Some(CodexModel {
                label: text("displayName").unwrap_or_else(|| id.clone()),
                id,
                efforts,
                is_default: m.get("isDefault").and_then(Value::as_bool) == Some(true),
            })
        })
        .collect();
    let next = reply.get("nextCursor").and_then(Value::as_str).filter(|c| !c.is_empty()).map(str::to_string);
    (models, next)
}

/// `account/rateLimits/read`'s params for a background read: no per-credit detail lookup, which a
/// usage dial never draws.
pub fn rate_limits_params() -> Value {
    json!({"excludeResetCreditDetails": true})
}

/// One usage window of the account's plan.
#[derive(Debug, Clone, PartialEq)]
pub struct RateWindow {
    /// 0..=100.
    pub used_percent: f64,
    /// Unix seconds; `None` when the window has not started.
    pub resets_at: Option<i64>,
    /// How long the window is (300 for the 5h one, 10080 for the weekly one).
    pub duration_mins: Option<i64>,
}

/// The account's plan limits: a primary and a secondary window (the 5h and the weekly one on a
/// plan that has both).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct RateLimits {
    pub primary: Option<RateWindow>,
    pub secondary: Option<RateWindow>,
}

fn rate_window(w: &Value) -> Option<RateWindow> {
    let used = w.get("usedPercent").and_then(Value::as_f64).filter(|p| p.is_finite())?;
    Some(RateWindow {
        used_percent: used.clamp(0.0, 100.0),
        resets_at: w.get("resetsAt").and_then(Value::as_i64).filter(|t| *t > 0),
        duration_mins: w.get("windowDurationMins").and_then(Value::as_i64).filter(|m| *m > 0),
    })
}

/// The windows of an `account/rateLimits/read` reply: its single-bucket `rateLimits` view (the
/// historical payload, the plan's own pool). The per-model buckets in `rateLimitsByLimitId` are
/// other pools and are not read. `None` when the reply has no window at all.
pub fn parse_rate_limits(reply: &Value) -> Option<RateLimits> {
    let snapshot = reply.get("rateLimits")?;
    let limits = RateLimits {
        primary: snapshot.get("primary").and_then(rate_window),
        secondary: snapshot.get("secondary").and_then(rate_window),
    };
    (limits.primary.is_some() || limits.secondary.is_some()).then_some(limits)
}
