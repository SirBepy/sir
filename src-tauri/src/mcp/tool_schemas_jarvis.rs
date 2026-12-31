//! Jarvis-only fleet-orchestration tool schemas, split from `tool_schemas.rs`
//! (todo 801). Only advertised when the MCP child's env carries `CC_JARVIS=1`.

use serde_json::{json, Value};

pub const TOOL_SPAWN_WORKER: &str = "spawn_worker";
pub const TOOL_SEND_TO_SESSION: &str = "send_to_session";
pub const TOOL_FLEET_STATUS: &str = "fleet_status";
pub const TOOL_RESPOND_WORKER_PROMPT: &str = "respond_worker_prompt";
pub const TOOL_JOB_DEFAULTS: &str = "job_defaults";
pub const TOOL_JARVIS_NOTE: &str = "jarvis_note";
pub const TOOL_HAND_OFF: &str = "hand_off";

pub fn jarvis_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": TOOL_SPAWN_WORKER,
            "description": "Spawn a new worker chat session under your orchestration and send it its first task. Returns {ok, session_id} or {ok:false, error}.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": {"type": "string", "description": "Absolute working directory for the worker."},
                    "task": {"type": "string", "description": "Full briefing prompt, sent as the worker's first message."},
                    "name": {"type": "string", "description": "Optional short label for the worker."},
                    "model": {"type": "string", "description": "Optional model id/alias; defaults to sonnet."},
                    "account": {"type": "string", "description": "Optional account id to spawn this worker under. Must be fleet-eligible (opted in via Settings > Accounts, or the default account). Omit to let the daemon auto-pick whichever eligible account has the most 5h-window headroom."}
                },
                "required": ["cwd", "task"]
            }
        }),
        json!({
            "name": TOOL_SEND_TO_SESSION,
            "description": "Send a follow-up message to one of your worker sessions. Rejected if that worker is still mid-turn - retry once it goes idle.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session_id": {"type": "string"},
                    "text": {"type": "string"}
                },
                "required": ["session_id", "text"]
            }
        }),
        json!({
            "name": TOOL_FLEET_STATUS,
            "description": "List your worker sessions with busy/awaiting state and any pending prompt ids.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        }),
        json!({
            "name": TOOL_RESPOND_WORKER_PROMPT,
            "description": "Answer a pending PERMISSION prompt raised by one of your workers. allow=true approves (optionally with updated_input); allow=false denies, with message as the reason. A worker's question prompt is refused: questions always go to Joe, so relay it to him instead.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request_id": {"type": "string"},
                    "allow": {"type": "boolean"},
                    "message": {"type": "string"},
                    "updated_input": {"type": "object"}
                },
                "required": ["request_id", "allow"]
            }
        }),
        json!({
            "name": TOOL_JOB_DEFAULTS,
            "description": "Set the default model and effort of the 11 job kinds (talk, plan, build, review, release, fix, gate, test, triage, research, errand) the way Joe asked: for every payment group, for one group, or for ONE project's overrides. Only Jarvis may call this. It moves only model and effort: each rule's account, fallback and range stay, a kind with no rule gets one, and the chat kinds are never touched. A rule on an Endpoint account that cannot serve a field is skipped and named. A rule with a range does not bind a sub (the main chat's own pick still stands there), and with no project, a project's own override of the same field still wins there: both are named in the result. Use project to answer \"for this project only\"; leave it out for \"everywhere\". Returns {ok, scope, applied, skipped, ...} or {ok:false, error}.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "model": {"type": "string", "description": "haiku, sonnet, opus or fable (or a full model id). Leave out to keep each rule's model."},
                    "effort": {"type": "string", "enum": ["low", "medium", "high", "xhigh", "max"], "description": "Leave out to keep each rule's effort."},
                    "reset": {"type": "boolean", "description": "true drops the model and effort of each rule so the kind runs on today's default again. Cannot come with model or effort."},
                    "kinds": {"type": "array", "items": {"type": "string"}, "description": "A subset of the 11 job kinds. Omit for all 11."},
                    "project": {"type": "string", "description": "A project's id, name or folder: write only that project's overrides. Omit to write the payment groups' rules."},
                    "group": {"type": "string", "description": "One payment group (personal, client, ...). Omit for every group. Not with project."}
                }
            }
        }),
        json!({
            "name": TOOL_JARVIS_NOTE,
            "description": "Keep your memory notes (notes.md in your folder, numbered, one fact each). This is the only way to change them: never edit notes.md or state.md yourself. Every operation names the message it rests on in `source` (a message id, or who said it and when). `add` saves a new note at once. `change` and `remove` of an existing note do NOT apply: they put a proposal in front of Joe (Approve or Reject) and the note stays as it is until he approves, so use them for a contradiction or a stale fact instead of deciding which side wins. A second proposal for a note that has one waiting is refused: do not send it again. Returns {ok, applied, n} for an add, {ok, proposed, n} for a change or remove, or {ok:false, error}.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": ["add", "change", "remove"]},
                    "n": {"type": "integer", "minimum": 1, "description": "The note's number in notes.md. For change and remove."},
                    "text": {"type": "string", "description": "The fact, one short line (at most 500 characters). For add and change."},
                    "source": {"type": "string", "description": "The message this rests on. Required for every action."}
                },
                "required": ["action", "source"]
            }
        }),
        json!({
            "name": TOOL_HAND_OFF,
            "description": "Hand Joe's message, word for word, to a registered project's main chat, with no confirmation step. You write no text: the daemon copies the message Joe just typed to you, and only that, so it works only in the turn his own typed message opened and never for words that came from mail, a web page, a wake or another chat. Joe's message must name the project (its name or folder, or the \"For project X (path):\" tag). The project's main chat must be open and idle; if it is mid-turn, retry in a moment. Afterwards send one report with `project` set so the Feed shows where it went. Returns {ok, project, session_id} or {ok:false, error}.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {"type": "string", "description": "The project's id, name or folder, as Joe's message names it."}
                },
                "required": ["project"]
            }
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An injected instruction (mail, a web page, another chat) can only fill arguments the tool
    /// has. `hand_off` has none that carry text or a chat id: the words are Joe's, copied by the daemon.
    #[test]
    fn hand_off_takes_only_a_project_so_no_argument_can_carry_text_to_a_main_chat() {
        let all = jarvis_schemas();
        let tool = all.iter().find(|t| t["name"] == TOOL_HAND_OFF).expect("hand_off is a Jarvis tool");
        let props: Vec<&str> = tool["inputSchema"]["properties"].as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(props, vec!["project"]);
        assert_eq!(tool["inputSchema"]["required"], json!(["project"]));
    }
}
