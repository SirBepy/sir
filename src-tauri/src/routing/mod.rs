//! Routing rules (pc-1833 phase 1b): which account, model and effort a kind of
//! work runs on. One pure function, [`resolve_with`], decides ([`resolve`] is its
//! form with no usage-limit probe); the spawn paths (`spawn_chat`, a sub's
//! `plan`, a scheduled new chat) call it and apply what it returns. Read docs/architecture/providers.md before editing.
//!
//! Precedence, each field on its own: an explicit pick, then the project's
//! override for the kind, then the rule of the project's payment group, then
//! "today" (the field comes back `None` and the caller applies the project or
//! global default, the caller's own account, `resolve_model_effort`).
//! A sub's job kind passes `Explicit::rule_binds`: a rule with no range then beats the explicit
//! model and effort (the order above flips for those two fields).

use crate::accounts::{Account, AccountKind};
use crate::settings::identity::project_key;
use crate::types::{ProjectConfig, RouteFallback, RouteRange, RouteRule, Settings};

pub mod limits;

#[cfg(test)]
mod tests;

/// The payment group a project with none set bills under.
pub const PERSONAL_GROUP: &str = "personal";

/// The two kinds of chat Joe talks to. The kinds a sub can be are
/// `daemon::subchats::kind::KINDS`, the one list of them; together they are the kinds the app
/// spawns work as today, and `src/shared/routing-kinds.ts` lists the same thirteen (a test in
/// `routing/tests.rs` reads it). Not a closed set: any string is a kind, and one with no rule
/// resolves like today.
pub const CHAT_KINDS: [&str; 2] = ["main_chat", "new_chat"];

/// The daemon-run reviewer of a sub that has no subagent tool of its own (a Google chat):
/// a Who-does-what kind apart from the thirteen above, because it is not a chat or a sub's
/// job but a one-shot the daemon starts at a finish. Its rule may name a Google account,
/// which no other kind's rule may yet; with no rule it runs on the reviewed sub's own account.
/// Not in `src/shared/routing-kinds.ts` until the G8 row exists (a rule for it is stored like
/// any other, since a kind is any string).
pub const SUB_REVIEWER_KIND: &str = "sub_reviewer";

const CLAUDE_MODELS: [&str; 4] = ["haiku", "sonnet", "opus", "fable"];
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Where a resolved field came from, best first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Explicit,
    ProjectOverride,
    GroupRule,
    /// Nothing decided it: the caller applies today's behaviour.
    Default,
}

/// What the caller named for this spawn.
#[derive(Clone, Copy, Debug, Default)]
pub struct Explicit<'a> {
    pub account_id: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// A rule with no range beats the explicit model and effort above (a sub's job kind:
    /// Joe set the default for the kind, so the main chat's own pick does not override it).
    /// A rule that has a range keeps today's meaning: the explicit pick stands, clamped into it.
    /// Never moves an explicit account, and a rule value the account cannot run falls through
    /// to the explicit pick as before.
    pub rule_binds: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FieldSources {
    pub account: Source,
    pub model: Source,
    pub effort: Source,
}

/// `None` in a field means "no rule decided it": apply today's behaviour.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resolved {
    pub account_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub sources: FieldSources,
    /// The best RULE tier that decided any field (project override, then group
    /// rule), `Default` when none did. An explicit pick does not count here, so
    /// "was a rule applied" reads straight off this.
    pub source: Source,
    /// Said to the caller (the spawn result): a clamp, a dropped model.
    pub notes: Vec<String>,
}

fn blank(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

/// The project registered for `cwd` (or the repo a worktree belongs to).
pub fn project_for<'a>(settings: &'a Settings, cwd: &std::path::Path) -> Option<&'a ProjectConfig> {
    let key = project_key(cwd);
    settings.projects.iter().find(|p| project_key(&p.path) == key)
}

/// The group id a project bills under.
pub fn group_of(project: Option<&ProjectConfig>) -> &str {
    blank(project.and_then(|p| p.payment_group.as_deref())).unwrap_or(PERSONAL_GROUP)
}

/// The two rules that can decide `kind`, best first.
fn rules_for<'a>(settings: &'a Settings, project: Option<&'a ProjectConfig>, kind: &str) -> [(Source, Option<&'a RouteRule>); 2] {
    let over = project.and_then(|p| p.routing_overrides.get(kind));
    let group = settings.routing.groups.get(group_of(project)).and_then(|g| g.get(kind));
    [(Source::ProjectOverride, over), (Source::GroupRule, group)]
}

/// Whether any rule exists for `kind`: a spawn with none skips the accounts read.
pub fn has_rules(settings: &Settings, project: Option<&ProjectConfig>, kind: &str) -> bool {
    rules_for(settings, project, kind).iter().any(|(_, r)| r.is_some())
}

fn model_rank(model: &str, account: Option<&Account>) -> Option<usize> {
    if let Some(list) = account.filter(|a| a.is_endpoint()).and_then(|a| a.endpoint.as_ref()).map(|e| &e.models) {
        return list.iter().position(|m| m == model);
    }
    let low = model.to_ascii_lowercase();
    CLAUDE_MODELS.iter().position(|f| low.contains(f))
}

fn effort_rank(effort: &str) -> Option<usize> {
    let low = effort.to_ascii_lowercase();
    EFFORTS.iter().position(|e| *e == low)
}

/// `value` pulled into `[min, max]` by `rank`; `None` when it already fits or
/// cannot be ranked. A bound that cannot be ranked is ignored, and so is a
/// range whose minimum sits above its maximum.
fn clamp<'a>(value: &str, min: Option<&'a str>, max: Option<&'a str>, rank: &dyn Fn(&str) -> Option<usize>) -> Option<(&'a str, &'static str)> {
    let v = rank(value)?;
    let lo = blank(min).and_then(|m| rank(m).map(|r| (m, r)));
    let hi = blank(max).and_then(|m| rank(m).map(|r| (m, r)));
    if let (Some((_, l)), Some((_, h))) = (lo, hi) {
        if l > h {
            return None;
        }
    }
    match (lo, hi) {
        (Some((m, l)), _) if v < l => Some((m, "below")),
        (_, Some((m, h))) if v > h => Some((m, "above")),
        _ => None,
    }
}

fn clamp_explicit(
    range: &RouteRange,
    account: Option<&Account>,
    model: &mut Option<String>,
    effort: &mut Option<String>,
    sources: &FieldSources,
    kind: &str,
    notes: &mut Vec<String>,
) {
    if sources.model == Source::Explicit {
        if let Some(m) = model.clone() {
            let rank = |s: &str| model_rank(s, account);
            if let Some((bound, side)) = clamp(&m, range.min_model.as_deref(), range.max_model.as_deref(), &rank) {
                notes.push(format!("model {m} is {side} the range set for {kind} work, so {bound} is used instead"));
                *model = Some(bound.to_string());
            }
        }
    }
    if sources.effort == Source::Explicit {
        if let Some(e) = effort.clone() {
            if let Some((bound, side)) = clamp(&e, range.min_effort.as_deref(), range.max_effort.as_deref(), &effort_rank) {
                notes.push(format!("effort {e} is {side} the range set for {kind} work, so {bound} is used instead"));
                *effort = Some(bound.to_string());
            }
        }
    }
}

/// [`resolve_with`] that never sees a usage limit: a rule's `fallback` stays unused. Every spawn
/// path passes a probe, so only the tests call this.
#[cfg(test)]
pub fn resolve(
    settings: &Settings,
    project: Option<&ProjectConfig>,
    accounts: &[Account],
    kind: &str,
    base_account_id: Option<&str>,
    explicit: Explicit<'_>,
) -> Resolved {
    resolve_with(settings, project, accounts, kind, base_account_id, explicit, &|_| None)
}

/// What a rule's `fallback` does when the account a spawn would take is at its
/// usage limit. Returns the account to run on instead, if any, and says why in
/// `notes`. Only an account a rule or the caller's default chose is ever moved;
/// an explicit pick never gets here.
fn apply_fallback<'a>(
    rules: [(Source, Option<&'a RouteRule>); 2],
    account_src: Source,
    current: &Account,
    find: &dyn Fn(&str) -> Option<&'a Account>,
    limits: &dyn Fn(&Account) -> Option<limits::Limit>,
    kind: &str,
    notes: &mut Vec<String>,
) -> Option<(String, Source)> {
    // The rule that picked the account owns the fallback (an override with none
    // does not inherit the group's); with no rule account, the best rule that has one.
    let (src, fallback) = if matches!(account_src, Source::ProjectOverride | Source::GroupRule) {
        let rule = rules.iter().find(|(s, _)| *s == account_src).and_then(|(_, r)| *r)?;
        (account_src, rule.fallback.as_ref()?)
    } else {
        rules.iter().find_map(|(s, r)| r.and_then(|r| r.fallback.as_ref()).map(|f| (*s, f)))?
    };
    let limit = limits(current)?;
    let name = &current.label;
    match fallback {
        RouteFallback::Wait => {
            notes.push(format!("{name} is at {}; the {kind} rule waits for it to reset, so the chat starts blocked until then", limit.describe()));
            None
        }
        RouteFallback::Account { account_id } => {
            // Never a Harness account: a fallback moves a Claude job, and no Claude helper runs there.
            let target = find(account_id).filter(|a| a.kind != AccountKind::ApiCredit && a.kind != AccountKind::Harness && a.id != current.id);
            match target {
                Some(t) if limits(t).is_none() => {
                    notes.push(format!("{name} is at {}; using {}", limit.describe(), t.label));
                    Some((t.id.clone(), src))
                }
                Some(t) => {
                    notes.push(format!("{name} is at {} and so is the fallback {}; the chat starts blocked until the reset", limit.describe(), t.label));
                    None
                }
                None => {
                    notes.push(format!("{name} is at {}; the {kind} rule's fallback account is not usable, so the chat starts blocked until the reset", limit.describe()));
                    None
                }
            }
        }
    }
}

/// Whether a rule for `kind` may name `account`. An API-credit account never. A Google account
/// (Harness) only for a job a sub does, except the push gate (judgement over code-check and pushes,
/// refused on Google in `spawn_harness.rs`), and for the daemon-run reviewer; never for a chat Joe
/// talks to, which must not land on Google through a rule (`drop_unroutable` backstops it). A
/// ChatGPT (Codex) account has no sub runner here, so only the reviewer rule may name one.
fn rule_may_name(account: &Account, kind: &str) -> bool {
    match account.kind {
        AccountKind::ApiCredit => false,
        AccountKind::Harness => {
            let codex = account.harness.as_ref().is_some_and(|h| h.provider == crate::accounts::HarnessProvider::Codex);
            kind == SUB_REVIEWER_KIND || (!codex && kind != "gate" && crate::daemon::subchats::kind::KINDS.contains(&kind))
        }
        _ => true,
    }
}

/// Picks account, model and effort for one spawn of `kind`.
///
/// `base_account_id` is the account the spawn would take with no rule (the
/// caller's own for a chat spawned by a chat, the default account otherwise):
/// a rule's model is validated against the account the spawn will actually run
/// on, which is the rule's account when it names one, else this.
pub fn resolve_with(
    settings: &Settings,
    project: Option<&ProjectConfig>,
    accounts: &[Account],
    kind: &str,
    base_account_id: Option<&str>,
    explicit: Explicit<'_>,
    limits: &dyn Fn(&Account) -> Option<limits::Limit>,
) -> Resolved {
    let rules = rules_for(settings, project, kind);
    let mut notes = Vec::new();
    let find = |id: &str| accounts.iter().find(|a| a.id == id);

    // Account.
    let mut account_id: Option<String> = None;
    let mut account_src = Source::Default;
    if let Some(id) = blank(explicit.account_id) {
        account_id = Some(id.to_string());
        account_src = Source::Explicit;
    } else {
        for (src, rule) in rules {
            let Some(id) = rule.and_then(|r| blank(r.account_id.as_deref())) else { continue };
            match find(id) {
                Some(a) if rule_may_name(a, kind) => {
                    account_id = Some(id.to_string());
                    account_src = src;
                    break;
                }
                Some(a) if a.kind == AccountKind::Harness => {
                    log::warn!("[routing] the {kind} rule names account {id}, a Google account that kind may not run on; falling through")
                }
                Some(_) => log::warn!("[routing] the {kind} rule names account {id}, an API-credit account no rule may use; falling through"),
                None => log::warn!("[routing] the {kind} rule names account {id}, which no longer exists; falling through"),
            }
        }
    }
    let mut moved = false;
    let mut effective = account_id.as_deref().or(blank(base_account_id)).and_then(find);
    if account_src != Source::Explicit {
        if let Some(current) = effective {
            if let Some((id, src)) = apply_fallback(rules, account_src, current, &find, limits, kind, &mut notes) {
                effective = find(&id);
                account_id = Some(id);
                account_src = src;
                moved = true;
            }
        }
    }

    // A range keeps the explicit pick (clamped), so only a rule with none binds.
    let binds = explicit.rule_binds && rules.iter().all(|(_, r)| r.is_none_or(|r| r.range.is_none()));

    // Model.
    let mut model: Option<String> = None;
    let mut model_src = Source::Default;
    let rule_model = || rules.iter().find_map(|(src, rule)| {
        let m = rule.and_then(|r| blank(r.model.as_deref()))?;
        // A model written for the rule's own account (a Claude tier) means nothing to
        // a different Endpoint account the fallback moved the spawn to.
        let off_list = moved && effective.and_then(|a| a.endpoint.as_ref()).is_some_and(|e| !e.models.is_empty() && !e.models.iter().any(|x| x == m));
        let ok = match effective {
            Some(_) if off_list => false,
            Some(a) => crate::daemon::lifecycle::is_valid_model_for(m, a),
            None => crate::daemon::lifecycle::is_valid_model(m),
        };
        if !ok {
            log::warn!("[routing] the {kind} rule's model {m} is not valid for the account it runs on; falling through");
        }
        ok.then_some((*src, m))
    });
    // Read at most once (an invalid rule model logs its fall-through line once), and up front only
    // when binding, so a spawn that does not bind reads the rule exactly where it always did.
    let early_pick = binds.then(rule_model);
    let rule_pick = early_pick.flatten();
    // A rule's model only beats the pick on an account that serves it: `is_valid_model_for` is
    // a syntax check for Endpoint and Google accounts, and a Claude tier would otherwise
    // replace a model that account really has. An empty list serves any id, which counts only
    // when a rule chose the account (a Claude tier is then Joe's own choice for it); on an account
    // the caller or the chat brought, the model must be listed.
    // A fallback-moved account is not the one the rule was written for.
    let rule_account = !moved && matches!(account_src, Source::ProjectOverride | Source::GroupRule);
    let serves = |m: &str| match effective {
        Some(a) if a.is_endpoint() => a.endpoint.as_ref().is_some_and(|e| e.models.iter().any(|x| x == m) || (e.models.is_empty() && rule_account)),
        Some(a) if a.is_harness() => a.harness.as_ref().is_some_and(|h| h.models.iter().any(|x| x.id == m) || (h.models.is_empty() && rule_account)),
        _ => true,
    };
    let model_bound = binds && rule_pick.is_some_and(|(_, m)| serves(m));
    if model_bound {
        if let (Some(m), Some((_, rm))) = (blank(explicit.model), rule_pick) {
            if !m.eq_ignore_ascii_case(rm) {
                notes.push(format!("model {m} was asked for, but the {kind} rule sets the model, so {rm} is used"));
            }
        }
    }
    if let Some(m) = blank(explicit.model).filter(|_| !model_bound) {
        // An Endpoint account a rule (or a fallback) picked serves its own models: a Claude
        // tier the main chat passed would reach the provider as an id it has never heard of.
        // An empty list serves any id, so then the pick stands. The other way round, a Claude
        // account is sent a model id the CLI would refuse when the chat it came from ran on an
        // Endpoint account.
        let moved_by_rule = matches!(account_src, Source::ProjectOverride | Source::GroupRule);
        let foreign_endpoint = moved_by_rule
            && effective.filter(|a| a.is_endpoint()).and_then(|a| a.endpoint.as_ref()).is_some_and(|e| !e.models.is_empty() && !e.models.iter().any(|x| x == m));
        let foreign_claude = moved_by_rule && effective.is_some_and(|a| !a.is_endpoint() && !crate::daemon::lifecycle::is_valid_model_for(m, a));
        // Same for a Google account a rule picked: a Claude tier the main chat passed is no Gemini model.
        let foreign_harness = moved_by_rule
            && effective.filter(|a| a.is_harness()).and_then(|a| a.harness.as_ref()).is_some_and(|h| !h.models.is_empty() && !h.models.iter().any(|x| x.id == m));
        if foreign_harness {
            notes.push(format!("model {m} is not one of the models of the Google account the {kind} rule picked, so the rule's model (else the account's default) is used"));
        } else if foreign_endpoint {
            notes.push(format!("model {m} is not one of the models of the account the {kind} rule picked, so the rule's model is used"));
        } else if foreign_claude {
            notes.push(format!("model {m} is not a Claude model, and the {kind} rule picked a Claude account, so the rule's model is used"));
        } else {
            model = Some(m.to_string());
            model_src = Source::Explicit;
        }
    }
    if model.is_none() {
        if let Some((src, m)) = early_pick.unwrap_or_else(rule_model) {
            model = Some(m.to_string());
            model_src = src;
        }
    }
    // An Endpoint account never gets a Claude tier by default: its own first model.
    if model.is_none() {
        model = effective.filter(|a| a.is_endpoint()).and_then(|a| a.endpoint.as_ref()).and_then(|e| e.models.first().cloned());
    }

    // Effort.
    let mut effort: Option<String> = None;
    let mut effort_src = Source::Default;
    // A Google model's own effort names (its `thought_level` list) are not all Claude's ladder, so a
    // rule on a Google account may name any effort the chosen model lists.
    let google_lists = |e: &str| {
        let cfg = effective.filter(|a| a.is_harness()).and_then(|a| a.harness.as_ref());
        // No model decided yet: the account's default model is the one that runs.
        cfg.is_some_and(|h| {
            let m = model.as_deref().or(h.default_model.as_deref());
            h.models.iter().any(|x| Some(x.id.as_str()) == m && x.efforts.iter().any(|y| y.eq_ignore_ascii_case(e)))
        })
    };
    let rule_effort_of = || rules.iter().find_map(|(src, rule)| {
        let e = rule.and_then(|r| blank(r.effort.as_deref()))?;
        if effort_rank(e).is_some() || google_lists(e) {
            return Some((*src, e));
        }
        log::warn!("[routing] the {kind} rule's effort {e} is not a known effort; falling through");
        None
    });
    // Read up front only when binding, as the model is.
    let early_effort = binds.then(rule_effort_of);
    let rule_effort = early_effort.flatten();
    // A Google model lists the efforts it offers: a rule's effort it lacks would replace one it has.
    let offers = |e: &str| {
        let listed = effective.filter(|a| a.is_harness()).and_then(|a| a.harness.as_ref()).zip(model.as_deref());
        listed.and_then(|(h, m)| h.models.iter().find(|x| x.id == m)).is_none_or(|m| m.efforts.is_empty() || m.efforts.iter().any(|x| x.eq_ignore_ascii_case(e)))
    };
    let effort_bound = binds && rule_effort.is_some_and(|(_, e)| offers(e));
    if let (true, Some(e), Some((_, re))) = (effort_bound, blank(explicit.effort), rule_effort) {
        if !e.eq_ignore_ascii_case(re) {
            notes.push(format!("effort {e} was asked for, but the {kind} rule sets the effort, so {re} is used"));
        }
    }
    if let Some(e) = blank(explicit.effort).filter(|_| !effort_bound) {
        effort = Some(e.to_string());
        effort_src = Source::Explicit;
    } else if let Some((src, e)) = early_effort.unwrap_or_else(rule_effort_of) {
        effort = Some(e.to_ascii_lowercase());
        effort_src = src;
    }

    let sources = FieldSources { account: account_src, model: model_src, effort: effort_src };
    if let Some(range) = rules.iter().find_map(|(_, r)| r.and_then(|r| r.range.as_ref())) {
        clamp_explicit(range, effective, &mut model, &mut effort, &sources, kind, &mut notes);
    }

    Resolved { account_id, model, effort, sources, source: rule_tier(&sources), notes }
}

/// The best RULE tier among the fields' sources, `Default` when none came from a rule.
fn rule_tier(sources: &FieldSources) -> Source {
    [sources.account, sources.model, sources.effort]
        .into_iter()
        .filter(|s| matches!(s, Source::ProjectOverride | Source::GroupRule))
        .min_by_key(|s| matches!(s, Source::GroupRule))
        .unwrap_or(Source::Default)
}

/// Said when a routed account is one no rule may use.
pub const UNROUTABLE_NOTE: &str =
    "a routing rule never moves a chat onto an API-credit or Google account, so the account it named is not used";

/// Backstop for the callers that start a chat the app picked an account for (`start_session`'s
/// new chat, "Turn into a project", `spawn_chat`): an account a RULE chose that is an
/// API-credit or Google (Harness) one is dropped, so the chat keeps the account it would
/// have run on without a rule. `resolve_with` already skips those accounts, this holds the
/// subscription-only guard if that ever changes. An account the caller picked by hand is
/// left alone: that is Joe's choice, guarded where the chat spawns.
pub fn drop_unroutable(r: &mut Resolved, accounts: &[Account]) {
    if r.sources.account == Source::Explicit {
        return;
    }
    let Some(id) = r.account_id.as_deref() else { return };
    if accounts.iter().any(|a| a.id == id && (a.kind == AccountKind::ApiCredit || a.kind == AccountKind::Harness)) {
        r.account_id = None;
        r.sources.account = Source::Default;
        r.source = rule_tier(&r.sources);
        r.notes.push(UNROUTABLE_NOTE.to_string());
    }
}

/// What a spawn did with a rule, for the spawn result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Applied {
    pub kind: String,
    pub account_id: Option<String>,
    pub model: String,
    pub effort: String,
    pub source: Source,
    pub notes: Vec<String>,
}

impl Applied {
    /// `Some` only when a rule decided something or there is a note to say.
    pub fn of(kind: &str, r: &Resolved, model: &str, effort: &str, extra_notes: Vec<String>) -> Option<Applied> {
        let mut notes = r.notes.clone();
        notes.extend(extra_notes);
        (r.source != Source::Default || !notes.is_empty()).then(|| Applied {
            kind: kind.to_string(),
            account_id: r.account_id.clone(),
            model: model.to_string(),
            effort: effort.to_string(),
            source: r.source,
            notes,
        })
    }

    /// The `routing` object and `routing_note` text a spawn result carries.
    pub fn attach(&self, result: &mut serde_json::Value) {
        let source = match self.source {
            Source::Explicit => "explicit",
            Source::ProjectOverride => "project_override",
            Source::GroupRule => "group_rule",
            Source::Default => "default",
        };
        let Some(obj) = result.as_object_mut() else { return };
        obj.insert(
            "routing".to_string(),
            serde_json::json!({"kind": self.kind, "account_id": self.account_id, "model": self.model, "effort": self.effort, "source": source}),
        );
        if !self.notes.is_empty() {
            obj.insert("routing_note".to_string(), serde_json::json!(self.notes.join("; ")));
        }
    }
}
