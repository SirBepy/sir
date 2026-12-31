//! A sub that finished once, was sent on, answered with a `send_message` and stopped is waiting
//! for its main chat, not stranded: the message is what the main chat reads, and a wake would
//! cost a turn to say what the message already said (pc-2121, release gate of 0.2.189).
//!
//! Only a sub that has a finish record counts. One that never called `finish_subchat` and only
//! sent a report is still woken for: its main chat would otherwise wait for it for good.

use crate::daemon::subchats::finish;
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// How much of the transcript's end is read: a turn's last tool calls sit in the last few lines.
const TAIL_BYTES: u64 = 256 * 1024;

/// Chat plumbing a sub calls around its real last act ("report_turn_status" ends every turn).
const NOISE: [&str; 4] = ["report_turn_status", "write_plan", "update_message", "TodoWrite"];

/// Whether the sub's last act in `tail` (the end of its transcript) is a `send_message` that is
/// not a blocker: a blocker says the sub is stuck, which is what a wake is for. A real message
/// to the sub after it, or no tool call in the tail, is not a report.
pub(super) fn last_act_is_a_report(tail: &str) -> bool {
    for line in tail.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        // A subagent's lines are not the chat's own.
        if v["isSidechain"] == true || !v["parent_tool_use_id"].is_null() {
            continue;
        }
        match v["type"].as_str() {
            // A tool's result follows its call; anything else is a message to the sub that it
            // has not answered with a tool call.
            Some("user") if !only_tool_results(&v["message"]["content"]) => return false,
            Some("assistant") => {
                for block in v["message"]["content"].as_array().into_iter().flatten().rev() {
                    if block["type"] != "tool_use" {
                        continue;
                    }
                    let name = block["name"].as_str().unwrap_or_default();
                    let bare = name.rsplit("__").next().unwrap_or(name);
                    if NOISE.contains(&bare) {
                        continue;
                    }
                    return bare == "send_message" && block["input"]["kind"].as_str() != Some("blocker");
                }
            }
            _ => {}
        }
    }
    false
}

fn only_tool_results(content: &Value) -> bool {
    content.as_array().is_some_and(|blocks| !blocks.is_empty() && blocks.iter().all(|b| b["type"] == "tool_result"))
}

fn read_tail(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(TAIL_BYTES))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Whether `sub_id` finished at least once (`data_root` holds its finish record) and its
/// transcript at `transcript` ends in a report.
pub(super) fn reported_after_finishing_in(data_root: &Path, sub_id: &str, transcript: Option<&Path>) -> bool {
    finish::read_record_in(data_root, sub_id).is_some() && transcript.and_then(read_tail).is_some_and(|tail| last_act_is_a_report(&tail))
}

/// [`reported_after_finishing_in`] against the real data folder and the sub's real transcript.
pub(super) fn reported_after_finishing(state: &crate::daemon::state::DaemonState, sub_id: &str) -> bool {
    let Ok(data) = crate::settings::paths::data_dir() else { return false };
    let transcript = crate::context_status::resolve_transcript(&state.registry, sub_id);
    reported_after_finishing_in(&data, sub_id, transcript.as_deref())
}
