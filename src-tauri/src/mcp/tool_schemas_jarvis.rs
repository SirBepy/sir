//! Jarvis-only fleet-orchestration tool schemas, split from `tool_schemas.rs`
//! (todo 801). Only advertised when the MCP child's env carries `CC_JARVIS=1`.

use serde_json::{json, Value};

pub const TOOL_SPAWN_WORKER: &str = "spawn_worker";
pub const TOOL_SEND_TO_SESSION: &str = "send_to_session";
pub const TOOL_FLEET_STATUS: &str = "fleet_status";
pub const TOOL_RESPOND_WORKER_PROMPT: &str = "respond_worker_prompt";
pub const TOOL_JOB_DEFAULTS: &str = "job_defaults";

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
    ]
}
