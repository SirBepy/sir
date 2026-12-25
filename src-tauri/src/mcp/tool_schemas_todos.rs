//! The todo workflow tools (pc-1996): file, claim, release, complete and list the
//! project's `.claude/todos/` backlog. Listed for every chat (the tool list is
//! fixed at process start); the daemon route resolves the repo and the owner and
//! the rules live in `daemon::todos`. Descriptions stay short: every chat pays for
//! them on every turn, and the long how-to is the shipped todo prompts
//! (`daemon::claude_config::todo_prompts`).

use serde_json::{json, Value};

pub use crate::daemon::todos::tools::{TOOL_CLAIM as TOOL_CLAIM_TODO, TOOL_COMPLETE as TOOL_COMPLETE_TODO, TOOL_FILE as TOOL_FILE_TODO, TOOL_LIST as TOOL_LIST_TODOS, TOOL_RELEASE as TOOL_RELEASE_TODO};

fn repo_prop() -> Value {
    json!({"type": "string", "description": "Another project the app knows (name, id or path) instead of this chat's own. Omit for this project."})
}

fn ids_prop(what: &str) -> Value {
    json!({"type": "array", "items": {"type": "string"}, "description": what})
}

pub fn todo_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": TOOL_FILE_TODO,
            "description": "File a todo in the project's backlog; returns {ok, id, path}. The app reserves the id, refuses a likely duplicate (naming it; pass duplicate_checked with the reason only after reading it) and an em dash. Needs a Goal section.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "kind": {"type": "string", "enum": ["task", "skill-improvement"]},
                    "origin": {"type": "string", "enum": ["ai", "dev"], "description": "dev when Joe asked for it, ai when you noticed it."},
                    "summary": {"type": "string", "description": "One plain sentence naming the outcome."},
                    "sections": {"type": "array", "items": {"type": "object", "properties": {"heading": {"type": "string"}, "body": {"type": "string"}}, "required": ["heading", "body"]}, "description": "Why, Goal (required), Context, Approach, Acceptance."},
                    "due": {"type": "string", "description": "YYYY-MM-DD, only when Joe named a day."},
                    "duplicate_checked": {"type": "string"},
                    "repo": repo_prop()
                },
                "required": ["title", "kind", "origin", "summary", "sections"]
            }
        }),
        json!({
            "name": TOOL_CLAIM_TODO,
            "description": "Claim todos before working on them, so no other chat runs the same one. One result per id; ok is true only when every id is now yours. A conflict names the holder: leave that todo alone.",
            "inputSchema": {
                "type": "object",
                "properties": {"ids": ids_prop("Todo ids, e.g. pc-1996."), "repo": repo_prop()},
                "required": ["ids"]
            }
        }),
        json!({
            "name": TOOL_RELEASE_TODO,
            "description": "Give up your claim on todos you will not finish. Never touches another chat's claim.",
            "inputSchema": {
                "type": "object",
                "properties": {"ids": ids_prop("Todo ids."), "repo": repo_prop()},
                "required": ["ids"]
            }
        }),
        json!({
            "name": TOOL_COMPLETE_TODO,
            "description": "Finish a todo: appends your note, moves it to done/, clears your claim and its PLAN.md line. Needs your claim (a sub: its main chat's counts); refused while another chat holds one.",
            "inputSchema": {
                "type": "object",
                "properties": {"id": {"type": "string"}, "note": {"type": "string", "description": "What was done, in a line or two."}, "repo": repo_prop()},
                "required": ["id"]
            }
        }),
        json!({
            "name": TOOL_LIST_TODOS,
            "description": "List the project's open todos (id, title, summary, group, claimed, needs_input, worth). Every filter is optional.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "needs_input": {"type": "boolean", "description": "Only those waiting on Joe (or only those not)."},
                    "claimed": {"type": "boolean", "description": "Only those a chat holds (or only free ones)."},
                    "rated_low": {"type": "boolean", "description": "Only those the cleanup pass rated worth 4 or less."},
                    "group": {"type": "string", "description": "A PLAN.md group name, or unplanned."},
                    "guide": {"type": "string", "enum": ["finish", "cleanup", "create", "pickup", "format"], "description": "Instead of a list, read that workflow's full instructions (the todo file format is `format`)."},
                    "repo": repo_prop()
                }
            }
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::todos::tools::TOOLS;

    #[test]
    fn the_schemas_list_exactly_the_tools_the_daemon_route_accepts() {
        let names: Vec<String> = todo_schemas().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, TOOLS);
    }

    #[test]
    fn file_todo_declares_every_field_the_store_reads() {
        let s = todo_schemas().remove(0);
        let props = s["inputSchema"]["properties"].as_object().unwrap();
        for f in ["title", "kind", "origin", "summary", "sections", "due", "duplicate_checked", "repo"] {
            assert!(props.contains_key(f), "file_todo lacks {f}");
        }
        // A section the store drops silently would lose the Goal.
        assert_eq!(s["inputSchema"]["required"], json!(["title", "kind", "origin", "summary", "sections"]));
    }

    /// A guide the schema offers but the daemon cannot find would fail at a chat's first read.
    #[test]
    fn the_guide_enum_is_exactly_the_shipped_guides() {
        let list = todo_schemas().pop().unwrap();
        let offered: Vec<String> =
            list["inputSchema"]["properties"]["guide"]["enum"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        let shipped: Vec<String> = crate::daemon::claude_config::todo_prompts::GUIDES.iter().map(|(n, _)| n.to_string()).collect();
        assert_eq!(offered, shipped);
    }

    #[test]
    fn no_tool_offers_a_raw_path() {
        for t in todo_schemas() {
            let props = t["inputSchema"]["properties"].as_object().unwrap();
            assert!(!props.contains_key("path") && !props.contains_key("cwd"), "{} offers a path", t["name"]);
        }
    }

    /// Every chat pays for these on every turn.
    #[test]
    fn the_five_definitions_stay_small() {
        let bytes: usize = todo_schemas().iter().map(|t| t.to_string().len()).sum();
        assert!(bytes < 4_500, "{bytes} bytes of todo tool schema per turn");
    }
}
