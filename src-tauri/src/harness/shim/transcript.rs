//! The session transcript the shim keeps, in the file Claude Code would write
//! it to: `<CLAUDE_CONFIG_DIR>/projects/<slug>/<session>.jsonl`. History,
//! context status, token history and the jsonl tail all read that path (the
//! `projects` folder of the config dir is a junction to `~/.claude/projects`,
//! made by S1d), so a chat is replayable after a restart with no other store.
//! Line shapes are the ones `e2e/fixtures/fake-claude/fake.cjs` writes.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::out_stream::TurnTokens;

pub struct Transcript {
    file: PathBuf,
    session_id: String,
    cwd: String,
    parent: Option<String>,
}

impl Transcript {
    /// `cwd` is the chat's folder; its slug is the one every transcript reader
    /// derives (`tokens::encode_cwd_as_project_dir`, called, not copied).
    pub fn open(config_dir: &Path, cwd: &str, session_id: &str) -> Self {
        let slug = crate::tokens::encode_cwd_as_project_dir(Path::new(cwd));
        let file = config_dir.join("projects").join(slug).join(format!("{session_id}.jsonl"));
        Self { file, session_id: session_id.to_string(), cwd: cwd.to_string(), parent: None }
    }

    pub fn path(&self) -> &Path {
        &self.file
    }

    fn append(&mut self, ty: &str, message: Value, uuid: &str) {
        let line = json!({
            "type": ty, "message": message, "uuid": uuid, "parentUuid": self.parent,
            "sessionId": self.session_id, "cwd": self.cwd,
            "timestamp": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        });
        self.parent = Some(uuid.to_string());
        // A transcript that cannot be written costs history, never the chat.
        let written = (|| {
            if let Some(dir) = self.file.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&self.file)?;
            writeln!(f, "{line}")
        })();
        if let Err(e) = written {
            log::warn!("acp shim: cannot write transcript {}: {e}", self.file.display());
        }
    }

    pub fn user(&mut self, text: &str) {
        self.append("user", json!({"role": "user", "content": text}), &uuid::Uuid::new_v4().to_string());
    }

    /// A typed message that carries images: the content blocks as the daemon sent them.
    pub fn user_blocks(&mut self, content: &Value) {
        self.append("user", json!({"role": "user", "content": content}), &uuid::Uuid::new_v4().to_string());
    }

    /// A user line that is not typed text: a `tool_result` message, the value
    /// already sent on stdout.
    pub fn user_message(&mut self, message: &Value, uuid: &str) {
        self.append("user", message.clone(), uuid);
    }

    /// `message` is the value already sent on stdout, so both agree to the byte.
    pub fn assistant(&mut self, message: &Value, uuid: &str) {
        self.append("assistant", message.clone(), uuid);
    }
}

/// Token counts of the assistant line: the context used comes from agy's
/// `usage_update` (best effort for the context %), the output from the prompt
/// result.
pub fn context_tokens(used: Option<u64>, turn: TurnTokens) -> TurnTokens {
    TurnTokens { input: used.unwrap_or(turn.input), ..turn }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::history_page::read_page;
    use crate::harness::shim::out_stream::assistant_message;
    use crate::types::chat::ChatEvent;

    #[test]
    fn the_path_is_what_every_transcript_reader_derives() {
        let cfg = tempfile::tempdir().unwrap();
        let t = Transcript::open(cfg.path(), "C:\\Users\\a b\\proj", "sess-1");
        let want = cfg.path().join("projects").join("C--Users-a-b-proj").join("sess-1.jsonl");
        assert_eq!(t.path(), want);
    }

    /// History reads the file back as the user and the assistant message.
    #[test]
    fn history_reads_back_the_user_and_assistant_messages() {
        let cfg = tempfile::tempdir().unwrap();
        let mut t = Transcript::open(cfg.path(), "C:/proj", "sess-1");
        t.user("hi there");
        let msg = assistant_message("gemini-4-hydrogen", "hello back", TurnTokens { input: 9, output: 2, ..Default::default() });
        t.assistant(&msg, "a-1");
        let page = read_page(t.path(), None, 50).unwrap();
        let texts: Vec<String> = page
            .events
            .iter()
            .filter_map(|e| match e {
                ChatEvent::UserMessage { content, .. } | ChatEvent::AssistantMessage { content, .. } => {
                    Some(serde_json::to_string(content).unwrap())
                }
                _ => None,
            })
            .collect();
        assert_eq!(texts.len(), 2, "{texts:?}");
        assert!(texts[0].contains("hi there") && texts[1].contains("hello back"), "{texts:?}");
    }

    #[test]
    fn lines_chain_through_parent_uuid_and_carry_session_and_cwd() {
        let cfg = tempfile::tempdir().unwrap();
        let mut t = Transcript::open(cfg.path(), "C:/proj", "sess-1");
        t.user("q");
        t.assistant(&assistant_message("m", "a", TurnTokens::default()), "a-1");
        let lines: Vec<Value> =
            std::fs::read_to_string(t.path()).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines[0]["parentUuid"], Value::Null);
        assert_eq!(lines[1]["parentUuid"], lines[0]["uuid"]);
        assert_eq!(lines[1]["uuid"], "a-1");
        assert!(lines.iter().all(|l| l["sessionId"] == "sess-1" && l["cwd"] == "C:/proj"));
    }

    #[test]
    fn the_context_comes_from_the_usage_update_when_there_is_one() {
        let turn = TurnTokens { input: 5, output: 7, cache_read: 1, cache_write: 2 };
        assert_eq!(context_tokens(Some(900), turn), TurnTokens { input: 900, ..turn });
        assert_eq!(context_tokens(None, turn), turn);
    }
}
