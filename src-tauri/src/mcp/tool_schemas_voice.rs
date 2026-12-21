//! `voice_report`: the one tool a voice-notes sub (`voice_inbox`) has. Listed ONLY by an MCP
//! child started with `CC_VOICE` (the sub's launch sets it), and then it is the only tool the
//! child lists: no chat but a voice sub sees this schema, and the sub sees nothing else
//! (`claude_config::voice_lock`). The daemon route checks every claim against the transcript
//! before anything is stored.

use serde_json::{json, Value};

pub const TOOL_VOICE_REPORT: &str = "voice_report";

fn todo_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "project": {"type": "string", "description": "A project key from the list in your first message, exactly."},
            "named_as": {"type": "string", "description": "The words in the note that name the project, copied exactly."},
            "title": {"type": "string", "maxLength": 120, "description": "Imperative, under 100 characters."},
            "summary": {"type": "string", "maxLength": 600},
            "goal": {"type": "string", "maxLength": 600, "description": "What should be true afterwards."},
            "approach": {"type": "string", "maxLength": 600, "description": "Steps if the note gave any, else empty."},
            "acceptance": {"type": "array", "items": {"type": "string", "maxLength": 200}, "maxItems": 5},
            "quote": {"type": "string", "maxLength": 400, "description": "One verbatim sentence from the note that asks for it."}
        },
        "required": ["project", "named_as", "title"]
    })
}

/// The `tools/list` answer of a voice sub's MCP child: `voice_report` alone.
pub fn voice_list_response(id: &Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": { "tools": [{
            "name": TOOL_VOICE_REPORT,
            "description": "Report what the voice notes in your batch folder were about. Call it ONCE, after reading every note, with one entry per note. Nothing is filed by this call: the person confirms on a card first.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "notes": {
                        "type": "array",
                        "maxItems": 12,
                        "items": {
                            "type": "object",
                            "properties": {
                                "file": {"type": "string", "description": "The note's file name in the batch folder, such as 01.md."},
                                "summary": {"type": "string", "maxLength": 500, "description": "One or two plain sentences on what the speaker talked about."},
                                "todos": {"type": "array", "maxItems": 3, "items": todo_schema()}
                            },
                            "required": ["file", "summary"]
                        }
                    }
                },
                "required": ["notes"]
            }
        }] }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_voice_childs_tool_list_is_voice_report_alone() {
        let r = voice_list_response(&json!(1));
        let tools = r["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], TOOL_VOICE_REPORT);
    }

    #[test]
    fn no_ordinary_chats_list_names_voice_report() {
        for sub in [false, true] {
            let r = super::super::tool_schemas::tool_list_response(&json!(1), true, true, true, sub, false);
            let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
            assert!(!names.contains(&TOOL_VOICE_REPORT), "{names:?}");
        }
    }
}
