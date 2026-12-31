//! Jarvis fleet-orchestration arms, split out of `dispatch.rs` (todo 901) as
//! the file's one seam that already mirrors a `tool_schemas_*` domain file
//! 1:1 - see `tool_schemas_jarvis.rs` for the matching schema constants.
//! Pure move: same arms, same bodies, byte-identical.

use serde_json::{json, Value};

use super::relay::Ctx;
use super::tool_schemas::{
    TOOL_FLEET_STATUS, TOOL_HAND_OFF, TOOL_JARVIS_NOTE, TOOL_JOB_DEFAULTS, TOOL_RESPOND_WORKER_PROMPT, TOOL_SEND_TO_SESSION, TOOL_SPAWN_WORKER,
};

/// Only advertised to a Jarvis child's `tools/list` (see `is_jarvis` in
/// `server`), but a `tools/call` for a never-shown tool still lands here, so
/// every daemon route re-validates that `session_id` (this child's own
/// CC_SESSION_ID) is the registry's Jarvis session before doing anything.
pub(super) fn jarvis_tools(ctx: &Ctx, name: &str) -> Option<Value> {
    match name {
        TOOL_SPAWN_WORKER => {
            let body = json!({
                "jarvis_session_id": ctx.session_id,
                "cwd": ctx.args["cwd"],
                "task": ctx.args["task"],
                "name": ctx.args.get("name"),
                "model": ctx.args.get("model"),
                "account": ctx.args.get("account"),
            });
            Some(ctx.relay("/jarvis/spawn-worker", body, None, None))
        }
        TOOL_SEND_TO_SESSION => {
            let body = json!({
                "jarvis_session_id": ctx.session_id,
                "session_id": ctx.args["session_id"],
                "text": ctx.args["text"],
            });
            Some(ctx.relay("/jarvis/send-to-session", body, None, None))
        }
        TOOL_FLEET_STATUS => {
            let body = json!({ "jarvis_session_id": ctx.session_id });
            Some(ctx.relay("/jarvis/fleet-status", body, None, None))
        }
        TOOL_RESPOND_WORKER_PROMPT => {
            let body = json!({
                "jarvis_session_id": ctx.session_id,
                "request_id": ctx.args["request_id"],
                "allow": ctx.args["allow"],
                "message": ctx.args.get("message"),
                "answers": ctx.args.get("answers"),
                "updated_input": ctx.args.get("updated_input"),
            });
            Some(ctx.relay("/jarvis/respond-worker-prompt", body, None, None))
        }
        TOOL_JOB_DEFAULTS => {
            let body = json!({
                "jarvis_session_id": ctx.session_id,
                "model": ctx.args.get("model"),
                "effort": ctx.args.get("effort"),
                "reset": ctx.args.get("reset"),
                "kinds": ctx.args.get("kinds"),
                "project": ctx.args.get("project"),
                "group": ctx.args.get("group"),
            });
            Some(ctx.relay("/jarvis/set-job-defaults", body, None, None))
        }
        TOOL_JARVIS_NOTE => {
            let body = json!({
                "jarvis_session_id": ctx.session_id,
                "action": ctx.args["action"],
                "n": ctx.args.get("n"),
                "text": ctx.args.get("text"),
                "source": ctx.args.get("source"),
            });
            Some(ctx.relay("/jarvis/note", body, None, None))
        }
        // Only the project travels: the words are Joe's, copied by the daemon from what he typed.
        TOOL_HAND_OFF => {
            let body = json!({
                "jarvis_session_id": ctx.session_id,
                "project": ctx.args["project"],
            });
            Some(ctx.relay("/jarvis/hand-off", body, None, None))
        }
        _ => None,
    }
}
