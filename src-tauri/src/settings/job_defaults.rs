//! Pure edit of the default model and effort of the 11 job kinds (docs/architecture/providers.md,
//! "Job defaults"). Jarvis's `job_defaults` tool calls `plan` on a copy of the daemon's settings and
//! `apply_patch` on the cache; the app process calls the same `apply_patch` on the patch the daemon
//! publishes, so a rule is written one way in both. Only `model` and `effort` move: an account, a
//! fallback and a range stay, exactly like the Every job strip in Settings (`applyToKinds`).

use crate::accounts::model::Account;
use crate::daemon::subchats::kind::KINDS;
use crate::settings::identity::project_key;
use crate::types::{ProjectConfig, RouteRule, Settings};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
/// An Endpoint's server may not honour all five, so a rule on one takes the three common ones
/// (`effortChoices` in `src/shared/routing-rules.ts`).
const ENDPOINT_EFFORTS: [&str; 3] = ["low", "medium", "high"];

/// What Jarvis asked for. A field left out is not touched.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Request {
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Drops the model and effort of each rule instead of setting them (the strip's Reset all).
    pub reset: bool,
    /// A subset of the 11 job kinds; none means all of them.
    pub kinds: Option<Vec<String>>,
    /// A project id, name or folder: the write goes to that project's overrides only.
    pub project: Option<String>,
    /// One payment group; none means every group. Not allowed with `project`.
    pub group: Option<String>,
    /// The phone's row edit may also name `main_chat`, the one chat kind a rule can set that Jarvis's
    /// tool never touches. Never read from JSON: only `phone_settings::set_route_rule` sets it.
    #[serde(skip)]
    pub main_chat: bool,
}

/// Rules to store, `None` = remove the rule. Group id (or project id) -> kind -> rule.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Patch {
    #[serde(default)]
    pub groups: BTreeMap<String, BTreeMap<String, Option<RouteRule>>>,
    #[serde(default)]
    pub projects: BTreeMap<String, BTreeMap<String, Option<RouteRule>>>,
}

impl Patch {
    pub fn is_empty(&self) -> bool {
        self.groups.is_empty() && self.projects.is_empty()
    }
}

#[derive(Debug, Clone, Default)]
pub struct Outcome {
    pub patch: Patch,
    /// "global" or "project".
    pub scope: &'static str,
    /// The project written, for a project scope.
    pub project: Option<String>,
    /// Payment groups written, for a global scope.
    pub groups: Vec<String>,
    /// Rules that now carry everything asked, as "kind" (one group or a project) or "group/kind".
    pub applied: Vec<String>,
    /// (label, reason): a field the rule's own account cannot serve is left as it was.
    pub skipped: Vec<(String, String)>,
    /// Rules with a range: the main chat's own pick still beats them (docs: `rule_binds`).
    pub range_kept: Vec<String>,
    /// Global scope only: projects whose own override for a kind sets the same field, so it wins there.
    pub project_overrides_win: Vec<String>,
}

/// A rule with nothing set is no rule, so `settings.json` never holds a `{}` entry. An empty
/// `range` object stays: it means "the main chat may flex" (`normalizeRule` in the TS twin).
fn normalize(rule: RouteRule) -> Option<RouteRule> {
    let empty = rule.account_id.is_none() && rule.model.is_none() && rule.effort.is_none() && rule.fallback.is_none() && rule.range.is_none();
    (!empty).then_some(rule)
}

/// Writes `model` and `effort` into `rule`, or clears them for a reset. `Err(reason)` names the
/// first field the rule's own account cannot serve; the other field is still written.
fn edit_rule(rule: &mut RouteRule, account: Option<&Account>, model: Option<&str>, effort: Option<&str>, reset: bool) -> Result<(), String> {
    if reset {
        rule.model = None;
        rule.effort = None;
        return Ok(());
    }
    let mut refusal = None;
    if let Some(m) = model {
        match model_refusal(account, m) {
            None => rule.model = Some(m.to_string()),
            Some(why) => refusal = Some(why),
        }
    }
    if let Some(e) = effort {
        let ladder: &[&str] = if account.is_some_and(|a| a.is_endpoint()) { &ENDPOINT_EFFORTS } else { &EFFORTS };
        if ladder.contains(&e) {
            rule.effort = Some(e.to_string());
        } else if refusal.is_none() {
            refusal = Some(format!("its account is an Endpoint account that offers only low, medium and high, not {e}"));
        }
    }
    refusal.map_or(Ok(()), Err)
}

fn model_refusal(account: Option<&Account>, model: &str) -> Option<String> {
    match account {
        Some(a) if a.is_harness() => Some("its account is a Google account, whose models are its own".into()),
        Some(a) if a.is_endpoint() => {
            let listed = a.endpoint.as_ref().is_some_and(|e| e.models.iter().any(|m| m == model));
            (!listed).then(|| format!("its account is an Endpoint account that does not list {model}"))
        }
        _ => (!crate::daemon::lifecycle::is_valid_model(model)).then(|| format!("{model} is not a Claude model, and its account is a Claude account")),
    }
}

/// Puts `after` in the patch only when it differs from the stored rule, so the app process, which
/// applies the patch to its own copy, never overwrites a rule this call did not change (an account,
/// fallback or range edited in Settings a moment earlier).
fn keep_if_changed(rules: &mut BTreeMap<String, Option<RouteRule>>, kind: &str, after: Option<RouteRule>, before: Option<RouteRule>) {
    if after != before {
        rules.insert(kind.to_string(), after);
    }
}

fn clean(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn job_kinds(req: &Request) -> Result<Vec<String>, String> {
    let Some(list) = req.kinds.as_ref().filter(|l| !l.is_empty()) else {
        return Ok(KINDS.iter().map(|k| k.to_string()).collect());
    };
    let mut out: Vec<String> = Vec::new();
    for k in list {
        let k = k.trim();
        if req.main_chat && k == "main_chat" {
            out.push(k.to_string());
            continue;
        }
        if !KINDS.contains(&k) {
            return Err(format!("unknown job kind \"{k}\": the job kinds are {} (the chat kinds are never touched)", KINDS.join(", ")));
        }
        if !out.iter().any(|o| o == k) {
            out.push(k.to_string());
        }
    }
    Ok(out)
}

/// Finds the project a request names: its id, its name (any case) or its folder.
pub fn find_project<'a>(s: &'a Settings, q: &str) -> Result<&'a ProjectConfig, String> {
    let q = q.trim();
    if let Some(p) = s.projects.iter().find(|p| p.id == q) {
        return Ok(p);
    }
    let by_name: Vec<&ProjectConfig> = s.projects.iter().filter(|p| p.name.eq_ignore_ascii_case(q)).collect();
    match by_name.as_slice() {
        [one] => return Ok(one),
        [_, ..] => return Err(format!("{} projects are named \"{q}\": name the project by its id", by_name.len())),
        [] => {}
    }
    let key = project_key(std::path::Path::new(q));
    if let Some(p) = s.projects.iter().find(|p| project_key(&p.path) == key) {
        return Ok(p);
    }
    let known: Vec<&str> = s.projects.iter().map(|p| p.name.as_str()).take(30).collect();
    Err(format!("no project \"{q}\": the projects are {}", known.join(", ")))
}

/// What `req` would change in `s`, or why it cannot. Touches nothing.
pub fn plan(s: &Settings, accounts: &[Account], req: &Request) -> Result<Outcome, String> {
    let model = clean(&req.model);
    let effort = clean(&req.effort);
    if req.reset {
        if model.is_some() || effort.is_some() {
            return Err("reset drops the model and effort of the rules, so it cannot come with a model or an effort".into());
        }
    } else if model.is_none() && effort.is_none() {
        return Err("name a model, an effort or both (or reset: true to drop them)".into());
    }
    if let Some(e) = effort.as_deref() {
        if !EFFORTS.contains(&e) {
            return Err(format!("unknown effort \"{e}\": the efforts are {}", EFFORTS.join(", ")));
        }
    }
    if let Some(m) = model.as_deref() {
        if !crate::daemon::lifecycle::is_valid_model(m) && !crate::accounts::is_valid_endpoint_model(m) {
            return Err(format!("\"{m}\" is not a model id: use haiku, sonnet, opus, fable or a full model id"));
        }
    }
    let kinds = job_kinds(req)?;
    let account_of = |id: Option<&str>| id.and_then(|id| accounts.iter().find(|a| a.id == id));
    let mut out = Outcome::default();

    if let Some(q) = clean(&req.project) {
        if clean(&req.group).is_some() {
            return Err("group names a payment group, so it cannot come with a project".into());
        }
        let project = find_project(s, &q)?;
        let group = crate::routing::group_of(Some(project));
        out.scope = "project";
        out.project = Some(project.name.clone());
        let rules = out.patch.projects.entry(project.id.clone()).or_default();
        for kind in &kinds {
            let group_rule = s.routing.groups.get(group).and_then(|g| g.get(kind));
            let before = project.routing_overrides.get(kind).cloned();
            let mut rule = before.clone().unwrap_or_default();
            // The override's own account decides what it can serve; with none, the group rule's does.
            let account = account_of(rule.account_id.as_deref().or(group_rule.and_then(|r| r.account_id.as_deref())));
            if rule.range.is_some() || group_rule.is_some_and(|r| r.range.is_some()) {
                out.range_kept.push(kind.clone());
            }
            match edit_rule(&mut rule, account, model.as_deref(), effort.as_deref(), req.reset) {
                Ok(()) => out.applied.push(kind.clone()),
                Err(why) => out.skipped.push((kind.clone(), why)),
            }
            keep_if_changed(rules, kind, normalize(rule), before);
        }
        out.patch.projects.retain(|_, rules| !rules.is_empty());
        return Ok(out);
    }

    let mut groups: Vec<String> = match clean(&req.group) {
        Some(g) => {
            if g != crate::routing::PERSONAL_GROUP && !s.routing.groups.contains_key(&g) {
                let mut known: Vec<&str> = s.routing.groups.keys().map(String::as_str).collect();
                known.push(crate::routing::PERSONAL_GROUP);
                return Err(format!("no payment group \"{g}\": the groups are {}", known.join(", ")));
            }
            vec![g]
        }
        None => s.routing.groups.keys().cloned().collect(),
    };
    if !groups.iter().any(|g| g == crate::routing::PERSONAL_GROUP) && clean(&req.group).is_none() {
        groups.push(crate::routing::PERSONAL_GROUP.to_string());
    }
    groups.sort();
    out.scope = "global";
    let many = groups.len() > 1;
    for group in &groups {
        let rules = out.patch.groups.entry(group.clone()).or_default();
        for kind in &kinds {
            let label = if many { format!("{group}/{kind}") } else { kind.clone() };
            let before = s.routing.groups.get(group).and_then(|g| g.get(kind)).cloned();
            let mut rule = before.clone().unwrap_or_default();
            let account = account_of(rule.account_id.as_deref());
            if rule.range.is_some() {
                out.range_kept.push(label.clone());
            }
            match edit_rule(&mut rule, account, model.as_deref(), effort.as_deref(), req.reset) {
                Ok(()) => out.applied.push(label.clone()),
                Err(why) => out.skipped.push((label.clone(), why)),
            }
            keep_if_changed(rules, kind, normalize(rule), before);
        }
        // A project's own override of the same field beats this group rule, so say which.
        for p in s.projects.iter().filter(|p| crate::routing::group_of(Some(p)) == group) {
            let shadowed: Vec<&str> = kinds
                .iter()
                .filter(|k| {
                    p.routing_overrides.get(*k).is_some_and(|o| {
                        if req.reset { o.model.is_some() || o.effort.is_some() } else { (model.is_some() && o.model.is_some()) || (effort.is_some() && o.effort.is_some()) }
                    })
                })
                .map(String::as_str)
                .collect();
            if !shadowed.is_empty() {
                out.project_overrides_win.push(format!("{}: {}", p.name, shadowed.join(", ")));
            }
        }
    }
    out.groups = groups;
    out.patch.groups.retain(|_, rules| !rules.is_empty());
    Ok(out)
}

/// Writes `patch` into `s`; true when anything changed. A project id `s` does not have is
/// skipped, never created.
pub fn apply_patch(s: &mut Settings, patch: &Patch) -> bool {
    let mut changed = false;
    for (group, rules) in &patch.groups {
        for (kind, rule) in rules {
            // A removal never creates the group it would remove from.
            changed |= match rule {
                Some(r) => s.routing.groups.entry(group.clone()).or_default().insert(kind.clone(), r.clone()).as_ref() != Some(r),
                None => s.routing.groups.get_mut(group).is_some_and(|k| k.remove(kind).is_some()),
            };
        }
    }
    for (project_id, rules) in &patch.projects {
        let Some(p) = s.projects.iter_mut().find(|p| &p.id == project_id) else { continue };
        for (kind, rule) in rules {
            changed |= match rule {
                Some(r) => p.routing_overrides.insert(kind.clone(), r.clone()).as_ref() != Some(r),
                None => p.routing_overrides.remove(kind).is_some(),
            };
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::model::AccountKind;
    use crate::accounts::EndpointConfig;
    use crate::types::{RouteRange, RoutingConfig};
    use std::path::PathBuf;

    fn account(id: &str, kind: AccountKind, models: &[&str]) -> Account {
        Account {
            harness: None,
            id: id.into(),
            label: id.into(),
            colour: "#fff".into(),
            icon: "key".into(),
            config_dir: PathBuf::from("C:/home/.claude-x"),
            chrome_profile_dir: PathBuf::from("C:/appdata/chrome-profiles/x"),
            email: String::new(),
            org_uuid: "ORG".into(),
            subscription_tier: String::new(),
            created_at: "2026-11-23T00:00:00Z".into(),
            fleet_eligible: false,
            kind,
            endpoint: (kind == AccountKind::Endpoint).then(|| EndpointConfig {
                base_url: "https://p.example".into(),
                models: models.iter().map(|m| m.to_string()).collect(),
                ..Default::default()
            }),
        }
    }

    fn accounts() -> Vec<Account> {
        vec![account("max-1", AccountKind::Subscription, &[]), account("ds", AccountKind::Endpoint, &["deepseek-flash", "deepseek-v4-pro"])]
    }

    fn project(id: &str, name: &str, group: Option<&str>, overrides: &[(&str, RouteRule)]) -> ProjectConfig {
        let mut p: ProjectConfig = serde_json::from_value(serde_json::json!({
            "id": id, "path": format!("C:/proj/{id}"), "name": name, "created_at": "2026-11-23T00:00:00Z"
        }))
        .unwrap();
        p.payment_group = group.map(Into::into);
        p.routing_overrides = overrides.iter().map(|(k, r)| (k.to_string(), r.clone())).collect();
        p
    }

    fn rule(account: Option<&str>, model: Option<&str>, effort: Option<&str>) -> RouteRule {
        RouteRule { account_id: account.map(Into::into), model: model.map(Into::into), effort: effort.map(Into::into), ..Default::default() }
    }

    fn req(model: Option<&str>, effort: Option<&str>) -> Request {
        Request { model: model.map(Into::into), effort: effort.map(Into::into), ..Default::default() }
    }

    fn settings_with(groups: &[(&str, &[(&str, RouteRule)])], projects: Vec<ProjectConfig>) -> Settings {
        let mut s = Settings::default();
        s.routing = RoutingConfig { groups: groups.iter().map(|(g, r)| (g.to_string(), r.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())).collect() };
        s.projects = projects;
        s
    }

    #[test]
    fn a_global_set_writes_all_eleven_kinds_of_every_group_and_keeps_account_fallback_and_range() {
        let ranged = RouteRule { range: Some(RouteRange { min_model: Some("sonnet".into()), ..Default::default() }), ..rule(Some("max-1"), Some("sonnet"), Some("low")) };
        let mut s = settings_with(&[("client", &[("build", ranged)])], vec![]);
        let out = plan(&s, &accounts(), &req(Some("opus"), Some("high"))).unwrap();
        assert_eq!(out.scope, "global");
        assert_eq!(out.groups, vec!["client".to_string(), "personal".to_string()], "personal is always written, an existing group too");
        assert_eq!(out.applied.len(), 22);
        assert!(apply_patch(&mut s, &out.patch));
        for g in ["client", "personal"] {
            assert_eq!(s.routing.groups[g].len(), 11, "{g}");
            for kind in KINDS {
                let r = &s.routing.groups[g][kind];
                assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("opus"), Some("high")), "{g}/{kind}");
            }
        }
        let kept = &s.routing.groups["client"]["build"];
        assert_eq!(kept.account_id.as_deref(), Some("max-1"));
        assert_eq!(kept.range.as_ref().and_then(|r| r.min_model.as_deref()), Some("sonnet"), "a range stays");
        assert_eq!(out.range_kept, vec!["client/build".to_string()]);
        assert!(!s.routing.groups["client"].contains_key("main_chat") && !s.routing.groups["client"].contains_key("new_chat"), "chat kinds are never written");
    }

    #[test]
    fn the_phones_row_edit_may_set_main_chat_and_nothing_else_outside_the_job_kinds() {
        let s = settings_with(&[("personal", &[])], vec![]);
        let mut r = req(Some("opus"), None);
        r.group = Some("personal".into());
        r.kinds = Some(vec!["main_chat".into()]);
        assert!(plan(&s, &accounts(), &r).unwrap_err().contains("unknown job kind"), "Jarvis's tool never sets a chat kind");
        r.main_chat = true;
        let out = plan(&s, &accounts(), &r).unwrap();
        assert_eq!(out.applied, vec!["main_chat".to_string()]);
        r.kinds = Some(vec!["new_chat".into()]);
        assert!(plan(&s, &accounts(), &r).is_err(), "new chat is set through defaultModel and defaultEffort");
    }

    #[test]
    fn a_project_set_writes_only_that_projects_overrides() {
        let mut s = settings_with(
            &[("personal", &[("review", rule(Some("max-1"), Some("sonnet"), None))])],
            vec![project("p1", "Zirtue App", None, &[("build", rule(Some("max-1"), None, Some("low")))]), project("p2", "Other", None, &[])],
        );
        let before_groups = s.routing.clone();
        let mut r = req(Some("opus"), Some("high"));
        r.project = Some("zirtue app".into());
        r.kinds = Some(vec!["build".into(), "review".into()]);
        let out = plan(&s, &accounts(), &r).unwrap();
        assert_eq!((out.scope, out.project.as_deref()), ("project", Some("Zirtue App")));
        assert!(apply_patch(&mut s, &out.patch));
        assert_eq!(s.routing, before_groups, "no group rule moves");
        let p1 = &s.projects[0].routing_overrides;
        assert_eq!(p1.len(), 2);
        assert_eq!(p1["build"].account_id.as_deref(), Some("max-1"), "the override's account stays");
        assert_eq!(p1["review"].model.as_deref(), Some("opus"));
        assert!(s.projects[1].routing_overrides.is_empty(), "another project is untouched");
    }

    #[test]
    fn a_project_is_found_by_id_name_or_folder_and_an_unknown_or_ambiguous_one_is_refused() {
        let s = settings_with(&[], vec![project("p1", "Same", None, &[]), project("p2", "Same", None, &[]), project("p3", "Solo", None, &[])]);
        let ask = |q: &str| {
            let mut r = req(Some("opus"), None);
            r.project = Some(q.into());
            plan(&s, &accounts(), &r)
        };
        assert_eq!(ask("p3").unwrap().project.as_deref(), Some("Solo"));
        assert_eq!(ask("SOLO").unwrap().project.as_deref(), Some("Solo"));
        assert_eq!(ask("C:/proj/p3").unwrap().project.as_deref(), Some("Solo"));
        assert!(ask("Same").unwrap_err().contains("by its id"));
        assert!(ask("nope").unwrap_err().contains("Solo"), "the refusal names the projects");
    }

    #[test]
    fn an_endpoint_rule_skips_a_model_it_does_not_list_but_still_takes_the_effort() {
        let s = settings_with(&[("personal", &[("build", rule(Some("ds"), None, None)), ("fix", rule(Some("ds"), None, None))])], vec![]);
        let mut r = req(Some("opus"), Some("max"));
        r.kinds = Some(vec!["build".into(), "fix".into(), "plan".into()]);
        let out = plan(&s, &accounts(), &r).unwrap();
        assert_eq!(out.applied, vec!["plan".to_string()]);
        let skipped: Vec<&str> = out.skipped.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(skipped, vec!["build", "fix"]);
        assert!(out.skipped[0].1.contains("does not list opus"), "{:?}", out.skipped);
        assert!(out.patch.groups["personal"].get("build").is_none(), "max is not an Endpoint effort and opus is not listed, so the rule is unchanged and not in the patch");
        let ok = plan(&s, &accounts(), &req(Some("deepseek-v4-pro"), Some("high"))).unwrap();
        let build = ok.patch.groups["personal"]["build"].as_ref().unwrap();
        assert_eq!((build.model.as_deref(), build.effort.as_deref()), (Some("deepseek-v4-pro"), Some("high")));
        assert!(ok.skipped.iter().all(|(k, _)| k != "build"));
    }

    #[test]
    fn reset_drops_model_and_effort_and_a_rule_left_empty_is_removed() {
        let mut s = settings_with(&[("personal", &[("build", rule(None, Some("opus"), Some("high"))), ("fix", rule(Some("max-1"), Some("opus"), Some("high")))])], vec![]);
        let out = plan(&s, &accounts(), &Request { reset: true, ..Default::default() }).unwrap();
        assert!(apply_patch(&mut s, &out.patch));
        assert!(!s.routing.groups["personal"].contains_key("build"));
        let fix = &s.routing.groups["personal"]["fix"];
        assert_eq!((fix.account_id.as_deref(), fix.model.as_ref(), fix.effort.as_ref()), (Some("max-1"), None, None));
    }

    #[test]
    fn a_global_set_names_the_projects_whose_own_override_wins() {
        let s = settings_with(&[], vec![project("p1", "Zirtue App", None, &[("build", rule(None, Some("sonnet"), None)), ("fix", rule(None, None, Some("low")))])]);
        let out = plan(&s, &accounts(), &req(Some("opus"), None)).unwrap();
        assert_eq!(out.project_overrides_win, vec!["Zirtue App: build".to_string()], "fix overrides only the effort, which this call leaves alone");
    }

    #[test]
    fn bad_asks_are_refused_with_the_fix_named() {
        let s = settings_with(&[], vec![project("p1", "A", None, &[])]);
        let err = |r: Request| plan(&s, &accounts(), &r).unwrap_err();
        assert!(err(Request::default()).contains("name a model"));
        assert!(err(req(Some("opus"), Some("turbo"))).contains("unknown effort"));
        assert!(err(req(Some("bad id;rm"), None)).contains("not a model id"));
        assert!(err(Request { reset: true, model: Some("opus".into()), ..Default::default() }).contains("reset"));
        assert!(err(Request { kinds: Some(vec!["main_chat".into()]), ..req(Some("opus"), None) }).contains("unknown job kind"));
        assert!(err(Request { group: Some("nope".into()), ..req(Some("opus"), None) }).contains("no payment group"));
        assert!(err(Request { group: Some("personal".into()), project: Some("A".into()), ..req(Some("opus"), None) }).contains("cannot come with a project"));
    }

    #[test]
    fn a_planned_patch_is_not_written_until_applied_and_applying_twice_changes_nothing() {
        let mut s = settings_with(&[], vec![]);
        let out = plan(&s, &accounts(), &req(Some("opus"), Some("high"))).unwrap();
        assert!(s.routing.groups.is_empty(), "plan reads only");
        assert!(apply_patch(&mut s, &out.patch));
        assert!(!apply_patch(&mut s, &out.patch));
    }

    /// The app process applies the patch to its own copy, so a rule this call did not change must
    /// not be in it (it would overwrite an account or range edited in Settings a moment earlier).
    #[test]
    fn the_patch_holds_only_the_rules_that_changed() {
        let mut s = settings_with(&[("personal", &[("build", rule(Some("max-1"), Some("opus"), Some("high")))])], vec![]);
        let mut r = req(Some("opus"), Some("high"));
        r.kinds = Some(vec!["build".into(), "fix".into()]);
        let out = plan(&s, &accounts(), &r).unwrap();
        assert_eq!(out.patch.groups["personal"].keys().collect::<Vec<_>>(), vec!["fix"], "build already has opus and high");
        assert_eq!(out.applied.len(), 2, "an unchanged rule still counts as applied");
        assert!(apply_patch(&mut s, &out.patch));
        let again = plan(&s, &accounts(), &r).unwrap();
        assert!(again.patch.is_empty(), "nothing left to change, so nothing is published");
    }

    /// A removal never creates the group it would remove from, so the daemon cache and the app copy
    /// cannot diverge by an empty group.
    #[test]
    fn a_reset_on_settings_with_no_rules_creates_no_group() {
        let mut s = settings_with(&[], vec![]);
        let out = plan(&s, &accounts(), &Request { reset: true, ..Default::default() }).unwrap();
        assert!(out.patch.is_empty());
        assert!(!apply_patch(&mut s, &out.patch));
        let removal = Patch { groups: [("ghost".to_string(), [("build".to_string(), None)].into())].into(), ..Default::default() };
        assert!(!apply_patch(&mut s, &removal));
        assert!(s.routing.groups.is_empty());
    }

    /// A `settings.json` written before the tool existed has no new field, because none was added:
    /// the stored shape is the rule shape that was already there.
    #[test]
    fn an_old_settings_shape_loads_and_the_patch_survives_a_round_trip() {
        let old = r#"{"routing":{"groups":{"personal":{"build":{"model":"sonnet"}}}},"projects":[]}"#;
        let mut s: Settings = serde_json::from_str(old).expect("the old shape loads");
        let out = plan(&s, &accounts(), &req(None, Some("high"))).unwrap();
        let wire = serde_json::to_value(&out.patch).unwrap();
        let back: Patch = serde_json::from_value(wire).unwrap();
        assert_eq!(back, out.patch);
        assert!(apply_patch(&mut s, &back));
        let build = &s.routing.groups["personal"]["build"];
        assert_eq!((build.model.as_deref(), build.effort.as_deref()), (Some("sonnet"), Some("high")));
        let empty: Patch = serde_json::from_str("{}").expect("a patch with no key loads");
        assert!(empty.is_empty());
    }
}
