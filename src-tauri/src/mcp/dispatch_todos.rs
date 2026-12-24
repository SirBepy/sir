//! The five todo tools' arm: every one goes to one daemon route, which resolves
//! the repo and the claim owner from the session. The arm only says which tool was
//! called and whose session it is.

use serde_json::{json, Value};

use super::dispatch::forward_all_args;
use super::relay::Ctx;
use crate::daemon::todos::tools::TOOLS;

pub(super) fn todo_tools(ctx: &Ctx, name: &str) -> Option<Value> {
    if !TOOLS.contains(&name) {
        return None;
    }
    // `forward_all_args` overwrites any `session_id` the model put in its arguments
    // with this MCP child's own, and `tool` is set after it, so neither can be chosen
    // by the caller: the route trusts the channel, not the body.
    let mut body = forward_all_args(ctx.args, ctx.session_id);
    body["tool"] = json!(name);
    Some(ctx.relay("/hooks/todo-tools", body, Some("todo tool refused"), None))
}

#[cfg(test)]
mod tests {
    use super::super::dispatch::dispatch_tool_with;
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static SEEN: RefCell<Vec<(String, Value)>> = const { RefCell::new(Vec::new()) };
    }

    fn fake_post(_rt: &tokio::runtime::Runtime, url: &str, body: Value) -> Result<Value, String> {
        SEEN.with(|s| s.borrow_mut().push((url.to_string(), body)));
        Ok(json!({"ok": true, "id": "pc-1"}))
    }

    #[test]
    fn every_todo_tool_reaches_the_one_route_with_its_own_name_and_the_childs_session() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        for tool in TOOLS {
            SEEN.with(|s| s.borrow_mut().clear());
            // A model naming another session or tool in its arguments must not win.
            let args = json!({"session_id": "forged", "tool": "list_todos", "ids": ["pc-1"], "repo": "Alpha"});
            dispatch_tool_with(&rt, &json!(1), tool, &args, "real-session", 1, fake_post);
            let seen = SEEN.with(|s| s.borrow().clone());
            assert_eq!(seen.len(), 1, "{tool}");
            assert!(seen[0].0.ends_with("/hooks/todo-tools"), "{}", seen[0].0);
            assert_eq!(seen[0].1["session_id"], "real-session");
            assert_eq!(seen[0].1["tool"], tool);
            assert_eq!(seen[0].1["repo"], "Alpha");
        }
    }
}
