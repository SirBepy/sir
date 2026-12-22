//! The Claude writer's `hooks` key: the hub's list rendered back into a `settings.json`
//! shape for a Claude account, tokens resolved for this machine. Not wired to any real
//! home (round R3 owns that, behind a per-target switch); it exists so a test can replay
//! an import and prove the list survives the trip (design.md section 4).

use serde_json::{json, Map, Value};

use super::entry::{HookEntry, Provides};
use super::tokens::Tokens;

/// The `hooks` object for Claude: every entry that applies to Claude, grouped by event and
/// matcher in list order (a run of entries with the same matcher is one group).
pub fn render_hooks(entries: &[HookEntry], tokens: &Tokens) -> Value {
    let claude = Provides::claude();
    let mut events: Map<String, Value> = Map::new();
    let mut last: Option<(String, Option<String>)> = None;
    for e in entries {
        let listed = |l: &[String]| l.iter().any(|x| x == claude.provider);
        if (!e.applies_to.is_empty() && !listed(&e.applies_to)) || listed(&e.exclude) || (!e.os.is_empty() && !e.os.contains(&claude.os)) {
            continue;
        }
        let hook = json!({"type": "command", "command": tokens.resolve(&e.command), "timeout": e.timeout_s});
        let groups = events.entry(e.event.clone()).or_insert_with(|| json!([])).as_array_mut().expect("array");
        let key = (e.event.clone(), e.matcher.clone());
        if last.as_ref() == Some(&key) {
            groups.last_mut().expect("a group").get_mut("hooks").and_then(Value::as_array_mut).expect("hooks").push(hook);
        } else {
            let mut group = json!({"hooks": [hook]});
            if let Some(m) = &e.matcher {
                group["matcher"] = json!(m);
            }
            groups.push(group);
        }
        last = Some(key);
    }
    Value::Object(events)
}

/// A settings `hooks` object flattened to `(event, matcher, timeout, command)` in file order.
pub fn flatten(hooks: &Value) -> Vec<(String, Option<String>, u64, String)> {
    let mut out = Vec::new();
    for (event, groups) in hooks.as_object().into_iter().flatten() {
        for g in groups.as_array().into_iter().flatten() {
            let matcher = g.get("matcher").and_then(Value::as_str).map(str::to_string);
            for h in g.get("hooks").and_then(Value::as_array).into_iter().flatten() {
                if let Some(c) = h.get("command").and_then(Value::as_str) {
                    out.push((event.clone(), matcher.clone(), h.get("timeout").and_then(Value::as_u64).unwrap_or(60), c.to_string()));
                }
            }
        }
    }
    out
}
