//! A sub's account, model and effort once routing rules (`crate::routing`) have
//! had their say. The tier rules of `resolve_tier` still bind every Claude
//! account, except that a model a rule named may be Opus for a writer
//! (`resolve_tier_for`); an account that serves its own models (an Endpoint or a Google
//! Harness account, `Account::serves_own_models`) is checked against its own list.

use super::{resolve_tier, resolve_tier_for};
use crate::accounts::model::HarnessProvider;
use crate::accounts::{Account, AccountKind};
use crate::daemon::state::DaemonState;
use crate::routing::{self, Applied, Explicit, Source};
use crate::sessions::chat_config::ChatConfig;

pub(super) struct Routed {
    pub model: String,
    pub effort: String,
    /// Set when a rule or the `provider` argument picked the account; `None` keeps the main chat's.
    pub account_id: Option<String>,
    pub applied: Option<Applied>,
}

/// Said when an Endpoint or Google account has no model to run: neither the rule, the
/// main chat nor the account's own list names one.
fn no_model(account: &Account) -> String {
    format!(
        "Account {} has no model listed and no rule or model argument named one, so the sub has nothing to run. Add a model to the account, or name one in the routing rule.",
        account.label
    )
}

/// Said when `provider: "google"` finds no Google account on this machine.
pub(super) const NO_GOOGLE_ACCOUNT: &str =
    "provider google needs a Google account on this machine, and none is added. Add one in Settings, or leave provider out to run the sub on this chat's own account.";

/// Said when `provider: "codex"` finds no ChatGPT account on this machine.
pub(super) const NO_CODEX_ACCOUNT: &str =
    "provider codex needs a ChatGPT account on this machine, and none is added. Add one in Settings, or leave provider out to run the sub on this chat's own account.";

/// Said when `provider: "claude"` finds no Claude subscription account to run on.
const NO_CLAUDE_ACCOUNT: &str = "provider claude needs a Claude subscription account on this machine, and none is added.";

/// A push gate is judgement over code-check and pushes: it stays on a Claude subscription.
pub(super) const GATE_STAYS_CLAUDE: &str = "A push gate runs on Claude: leave provider out or pass claude.";

/// The first Google account that has a model to run, else the first Google account at all
/// (`route_sub` then says it has no model). A ChatGPT (Codex) account is a harness account too but
/// never a Google one: `provider: "google"` must not land a sub on it.
pub(super) fn first_google(accounts: &[Account]) -> Option<&Account> {
    let google = |a: &&Account| a.is_harness() && a.harness.as_ref().map_or(true, |h| h.provider != HarnessProvider::Codex);
    let has_model = |a: &&Account| a.harness.as_ref().is_some_and(|h| !h.models.is_empty() || h.default_model.is_some());
    accounts.iter().filter(google).find(has_model).or_else(|| accounts.iter().find(google))
}

/// The ChatGPT (Codex) account: the one per machine, when it is added.
pub(super) fn first_codex(accounts: &[Account]) -> Option<&Account> {
    accounts.iter().find(|a| a.is_harness() && a.harness.as_ref().is_some_and(|h| h.provider == HarnessProvider::Codex))
}

/// The Claude subscription account a `claude` provider means: the default account when it is
/// one, else the first one. Never an API-credit, endpoint or Google account.
fn first_claude<'a>(accounts: &'a [Account], default_id: Option<&str>) -> Option<&'a Account> {
    let plain = |a: &&Account| a.kind == AccountKind::Subscription;
    default_id.and_then(|id| accounts.iter().filter(plain).find(|a| a.id == id)).or_else(|| accounts.iter().find(plain))
}

/// The model and effort a Google account runs a sub on. The account's own list rules: a model
/// the caller named that is not on it is refused, a rule's model (written for some other
/// account) is dropped for the account's default with a note, and an effort the model does not
/// offer falls to `medium` when offered, else the first one it lists.
pub(crate) fn harness_launch(account: &Account, model: Option<&str>, effort: Option<&str>, model_src: Source, gate: bool) -> Result<(String, String, Vec<String>), String> {
    let cfg = account.harness.as_ref();
    let models = cfg.map(|h| h.models.as_slice()).unwrap_or_default();
    let listed = |id: &str| models.iter().any(|m| m.id == id);
    let mut notes = Vec::new();
    let model = match model {
        Some(m) if models.is_empty() || listed(m) => m.to_string(),
        Some(m) if model_src == Source::Explicit => {
            let names: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
            return Err(format!("Account {} has no model {m}. Its models are {}: pick one, or leave model out for its default.", account.label, names.join(", ")));
        }
        other => {
            if let Some(m) = other {
                notes.push(format!("model {m} is not one of the models of the {} account, so its default model is used", account.label));
            }
            cfg.and_then(|h| h.default_model.clone().filter(|d| models.is_empty() || listed(d)).or_else(|| models.first().map(|m| m.id.clone())))
                .ok_or_else(|| no_model(account))?
        }
    };
    let offered: &[String] = models.iter().find(|m| m.id == model).map(|m| m.efforts.as_slice()).unwrap_or_default();
    let wanted = effort.map(str::to_string).unwrap_or_else(|| if gate { "high" } else { "medium" }.to_string());
    let effort = if offered.is_empty() || offered.contains(&wanted) {
        wanted
    } else {
        let fallback = if offered.iter().any(|e| e == "medium") { "medium".to_string() } else { offered[0].clone() };
        notes.push(format!("model {model} does not offer {wanted} effort, so {fallback} is used"));
        fallback
    };
    Ok((model, effort, notes))
}

/// What a Google sub placed on this machine by a peer runs: the first Google account's default
/// model at medium effort, and that account's id. The peer sent a provider kind only.
pub(in crate::daemon::subchats) fn google_default_launch(accounts: &[Account]) -> Result<(String, String, String), String> {
    let account = first_google(accounts).ok_or(NO_GOOGLE_ACCOUNT)?;
    let (model, effort, _) = harness_launch(account, None, None, Source::Default, false)?;
    Ok((model, effort, account.id.clone()))
}

/// `model` and `effort` are what the main chat passed (the gate default already
/// applied). A rule's model may be Opus for a writer; a rule that asks for something else the
/// tier rules refuse (an effort the model does not offer) falls back to the tier default with a note: never a silent change and
/// never a refused spawn. What the main chat itself passed is still refused.
///
/// `provider` (`claude`, `google` or `codex`, already validated) picks the account the way a rule never
/// may: the first Google account, or a Claude subscription one. Left out, the sub keeps the main
/// chat's account. A Google main's gate takes a Claude one, so the gate still runs on Claude.
pub(super) fn route_sub(
    state: &DaemonState,
    inherited: &ChatConfig,
    target: &std::path::Path,
    kind: &str,
    writes: bool,
    gate: bool,
    provider: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    accounts: &[Account],
) -> Result<Routed, String> {
    let settings = state.settings.snapshot();
    let project = routing::project_for(&settings, target);
    let base = Some(inherited.account_id.as_str()).filter(|a| !a.is_empty());
    // A chat with no account named runs on the default account, so that one decides its kind.
    let base_account = base.or(settings.default_account_id.as_deref()).and_then(|id| accounts.iter().find(|a| a.id == id));
    // Only a Google main's gate is moved: a gate on any other account keeps what it had.
    let provider = if gate && base_account.is_some_and(Account::is_harness) { Some("claude") } else { provider };
    // An account the caller picked by naming a provider is an explicit one: no rule moves it.
    let picked: Option<&Account> = match provider {
        Some("google") => Some(first_google(accounts).ok_or(NO_GOOGLE_ACCOUNT)?),
        Some("codex") => Some(first_codex(accounts).ok_or(NO_CODEX_ACCOUNT)?),
        // A main chat on a Claude subscription, or on none named (the default account), already
        // runs Claude: only a chat on another kind of account needs a subscription picked.
        Some("claude") if base_account.is_some_and(|a| a.kind != AccountKind::Subscription) => {
            Some(first_claude(accounts, settings.default_account_id.as_deref()).ok_or(NO_CLAUDE_ACCOUNT)?)
        }
        _ => None,
    };
    let probe = routing::limits::prober(state, settings.poll_interval_secs);
    let r = routing::resolve_with(
        &settings,
        project,
        accounts,
        kind,
        base,
        // A job kind's rule with no range decides the sub's model and effort over the main chat's pick.
        Explicit { account_id: picked.map(|a| a.id.as_str()), model, effort, rule_binds: true },
        &probe,
    );
    let account = r.account_id.as_deref().or(base).and_then(|id| accounts.iter().find(|a| a.id == id));

    let (model, effort, extra) = if account.is_some_and(Account::is_harness) {
        harness_launch(account.expect("harness account"), r.model.as_deref(), r.effort.as_deref(), r.sources.model, gate)?
    } else if account.is_some_and(Account::serves_own_models) {
        let m = r.model.clone().ok_or_else(|| no_model(account.expect("endpoint account")))?;
        let e = r.effort.clone().unwrap_or_else(|| if gate { "high" } else { "medium" }.to_string());
        (m, e, Vec::new())
    } else {
        let ruled = |s: Source| matches!(s, Source::ProjectOverride | Source::GroupRule);
        // A model a rule named may be Opus for a writer too; one the main chat passed may not.
        match resolve_tier_for(r.model.as_deref(), r.effort.as_deref(), writes, ruled(r.sources.model)) {
            Ok((m, e)) => (m, e, Vec::new()),
            Err(refused) => {
                if !ruled(r.sources.model) && !ruled(r.sources.effort) {
                    return Err(refused);
                }
                // Only the main chat's own picks (a rule that beat one leaves it as the fallback),
                // so what is left is the tier default.
                let own = |s: Source, v: &Option<String>, asked: Option<&str>| match s {
                    Source::Explicit => v.clone(),
                    _ => asked.map(str::trim).filter(|a| !a.is_empty()).map(str::to_string),
                };
                let (m, e) = resolve_tier(own(r.sources.model, &r.model, model).as_deref(), own(r.sources.effort, &r.effort, effort).as_deref(), writes)
                    .map_err(|_| refused.clone())?;
                let note = format!(
                    "the {kind} rule asked for {} at {} effort, which a {} sub cannot run, so {m} at {e} effort is used (the main chat's own pick, else the tier default)",
                    r.model.as_deref().unwrap_or("the default model"),
                    r.effort.as_deref().unwrap_or("default"),
                    if writes { "writing" } else { "read-only" },
                );
                (m, e, vec![note])
            }
        }
    };
    let applied = Applied::of(kind, &r, &model, &effort, extra);
    Ok(Routed { model, effort, account_id: r.account_id, applied })
}

/// Where the daemon-run reviewer of a sub runs (`routing::SUB_REVIEWER_KIND`).
pub struct ReviewerRoute {
    pub account: Account,
    pub model: String,
    pub effort: String,
}

/// The account, model and effort that review a sub's diff: the `sub_reviewer` rule when one is
/// set, else the sub's own account (`base_account_id`, or the default account when a chat names
/// none). Only a Claude subscription or a Google account may review: an API-credit, endpoint or
/// ChatGPT (Codex) account never does, whatever a rule says. A Codex sub with no reviewer rule is
/// reviewed on Claude (`first_claude`), since there is no Codex review runner (`harness_review_live`
/// runs a Claude call or the Google driver). A reviewer is read-only, so a Claude tier is the
/// read-only one (`resolve_tier` with `writes` false); a rule's tier that no sub may run falls
/// back to the tier default.
pub(in crate::daemon::subchats) fn route_reviewer(
    state: &DaemonState,
    sub_cwd: &std::path::Path,
    base_account_id: Option<&str>,
    accounts: &[Account],
) -> Result<ReviewerRoute, String> {
    let settings = state.settings.snapshot();
    let project = routing::project_for(&settings, sub_cwd);
    let base = base_account_id.filter(|a| !a.is_empty()).or(settings.default_account_id.as_deref());
    let probe = routing::limits::prober(state, settings.poll_interval_secs);
    let r = routing::resolve_with(&settings, project, accounts, routing::SUB_REVIEWER_KIND, base, Explicit::default(), &probe);
    let mut account = r
        .account_id
        .as_deref()
        .or(base)
        .and_then(|id| accounts.iter().find(|a| a.id == id))
        .ok_or("no account to run the reviewer on: the sub has none and no default account is set")?;
    let codex = |a: &Account| a.harness.as_ref().is_some_and(|h| h.provider == HarnessProvider::Codex);
    if codex(account) {
        if r.sources.account != Source::Default {
            return Err(format!(
                "Account {} cannot run a reviewer: a ChatGPT account has no reviewer. Bind the reviewer to a Claude subscription or a Google account.",
                account.label
            ));
        }
        account = first_claude(accounts, settings.default_account_id.as_deref()).ok_or_else(|| {
            format!("Account {} cannot run a reviewer and no Claude subscription account is added to review this sub on. Add one, or bind the reviewer to a Google account.", account.label)
        })?;
    }
    if account.is_harness() {
        let (model, effort, _) = harness_launch(account, r.model.as_deref(), r.effort.as_deref(), r.sources.model, false)?;
        return Ok(ReviewerRoute { account: account.clone(), model, effort });
    }
    if account.kind != AccountKind::Subscription {
        return Err(format!(
            "Account {} cannot run a reviewer: a reviewer runs on a Claude subscription account or a Google account. Bind the reviewer to one of those.",
            account.label
        ));
    }
    let (model, effort) =
        resolve_tier(r.model.as_deref(), r.effort.as_deref(), false).or_else(|_| resolve_tier(None, None, false))?;
    Ok(ReviewerRoute { account: account.clone(), model, effort })
}

#[cfg(test)]
mod tests;
