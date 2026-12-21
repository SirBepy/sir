//! What a voice sub reports, and what the daemon keeps of it. A report is checked against the
//! transcripts before anything is stored (`voice_triage::prompt::decide`, the same rules the
//! on-demand triage pass uses: a todo needs a known project, the words that name it in the note,
//! and a quote is kept only when the note says it), then stored under `voice-notes/reports/` and
//! shown on a card. The stored copy is what the card's answer acts on, never the sub's own call.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::brief::{Index, IndexNote};
use super::queue::set_state;
use crate::daemon::state::DaemonState;
use crate::daemon::voice_triage::notes;
use crate::daemon::voice_triage::projects::{self, Candidate};
use crate::daemon::voice_triage::prompt::{self, TodoSpec};

pub const AWAITING: &str = "awaiting";
pub const FILED: &str = "filed";
pub const NOTED: &str = "noted";
pub const DISMISSED: &str = "dismissed";

const SUMMARY_CHARS: usize = 500;
/// The lengths the card shows a todo's title and goal at (`card::question_text`).
pub(super) const TITLE_CHARS: usize = 120;
pub(super) const GOAL_CHARS: usize = 200;
/// Notes one report may cover (the schema's `maxItems`, enforced again here).
const MAX_NOTES: usize = 12;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NoteReport {
    pub file: String,
    /// The vault note's file name, for the todo's context line.
    pub name: String,
    pub note: String,
    pub audio: String,
    pub created: String,
    pub summary: String,
    #[serde(default)]
    pub todos: Vec<TodoSpec>,
    /// Why each todo the sub proposed was refused, for the card and the log.
    #[serde(default)]
    pub refused: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Report {
    /// The voice sub's session id, which is also its batch folder's name.
    pub id: String,
    pub main: String,
    pub created_at: String,
    pub status: String,
    pub notes: Vec<NoteReport>,
    /// `pc-0123 (project)` per todo filed, once Joe confirmed.
    #[serde(default)]
    pub filed: Vec<String>,
    #[serde(default)]
    pub error: String,
}

fn path_of(id: &str) -> PathBuf {
    super::reports_dir().join(format!("{}.json", super::safe_id(id)))
}

pub fn save(report: &Report) -> Result<(), String> {
    let path = path_of(&report.id);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(report).map_err(|e| e.to_string())?;
    crate::daemon::voice_upload::store::write_file_atomic(&path, text.as_bytes())
}

pub fn load(id: &str) -> Option<Report> {
    std::fs::read_to_string(path_of(id)).ok().and_then(|t| serde_json::from_str(&t).ok())
}

/// Reports whose card Joe has not answered.
pub fn list_awaiting() -> Vec<Report> {
    let Ok(rd) = std::fs::read_dir(super::reports_dir()) else { return Vec::new() };
    let mut out: Vec<Report> = rd
        .flatten()
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|t| serde_json::from_str::<Report>(&t).ok())
        .filter(|r| r.status == AWAITING)
        .collect();
    out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    out
}

/// The projects a todo may name, read fresh from settings so a project added since the batch
/// started is known.
pub fn candidates(state: &DaemonState) -> Vec<Candidate> {
    let clients = crate::daemon::voice_transcribe::vault::vault_dir().as_deref().map(crate::people::clients_at).unwrap_or_default();
    projects::candidates(&state.settings.snapshot().projects, &clients)
}

fn read_index(sub_id: &str) -> Result<Index, String> {
    let path = super::batch_dir(sub_id).join("index.json");
    let text = std::fs::read_to_string(&path).map_err(|e| format!("this batch has no index ({e})"))?;
    serde_json::from_str(&text).map_err(|e| format!("this batch's index is unreadable ({e})"))
}

fn note_of(index_note: &IndexNote, reported: Option<&Value>, projects: &[Candidate]) -> NoteReport {
    let name = std::path::Path::new(&index_note.note).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let summary = reported.and_then(|n| n["summary"].as_str()).map(|s| prompt::one_line(s, SUMMARY_CHARS)).unwrap_or_default();
    let mut out = NoteReport {
        file: index_note.file.clone(),
        name,
        note: index_note.note.clone(),
        audio: index_note.audio.clone(),
        created: index_note.created.clone(),
        summary: if summary.is_empty() { "No summary was given for this note.".into() } else { summary },
        todos: Vec::new(),
        refused: Vec::new(),
    };
    let proposed = reported.and_then(|n| n.get("todos")).cloned().unwrap_or_else(|| json!([]));
    if proposed.as_array().is_none_or(|a| a.is_empty()) {
        return out;
    }
    // The transcript the speaker's words are checked against is re-read from the vault, never
    // taken from the sub: a todo is kept only when the note itself backs it.
    let body = std::fs::read_to_string(&index_note.note)
        .ok()
        .and_then(|raw| notes::parse_unprocessed(std::path::Path::new(&index_note.note), &raw))
        .map(|n| n.body);
    let Some(body) = body else {
        out.refused.push("the note changed after it was read, so no todo was kept".into());
        return out;
    };
    let reply = format!("<out>{}</out>", json!({ "todos": proposed, "reason": "" }));
    match prompt::decide(&reply, &body, projects) {
        Some(d) => {
            // The card shows the title, summary and goal. The sub's `approach` and `acceptance` would
            // land in a backlog file Joe never saw, and a main chat is later told to read it, so a
            // voice todo carries neither: the filed todo is what the card said.
            let mut kept = Vec::new();
            for mut t in d.todos {
                {
                    t.approach = String::new();
                    t.acceptance = Vec::new();
                    // The todo's one-line summary is its goal, at the length the card shows, so
                    // the file holds no free text the card did not.
                    // Stripped the way the card strips them, so the file has the same plain words.
                    t.goal = super::card::plain(&t.goal, GOAL_CHARS);
                    t.summary = t.goal.clone();
                    t.title = super::card::plain(&t.title, TITLE_CHARS);
                }
                // A title made only of markup is empty once stripped, and a todo with no name
                // would share a file name with every other one.
                if t.title.is_empty() {
                    out.refused.push("a todo had no title once its markup was removed".into());
                } else {
                    kept.push(t);
                }
            }
            out.todos = kept;
            out.refused.extend(d.refused);
        }
        None => out.refused.push("the todos were not in the expected shape".into()),
    }
    out
}

/// The checked rows of a report: one per note of the batch, in index order. A note the sub left
/// out is still listed (with no todo), and a file name outside the batch is refused so the sub
/// can correct the call.
pub fn build(index: &Index, args: &Value, projects: &[Candidate]) -> Result<Vec<NoteReport>, String> {
    let reported = args["notes"].as_array().ok_or("notes must be a list with one entry per note file")?;
    if reported.len() > MAX_NOTES {
        return Err(format!("at most {MAX_NOTES} notes per report"));
    }
    for n in reported {
        let file = n["file"].as_str().unwrap_or("");
        if !index.notes.iter().any(|i| i.file == file) {
            let valid: Vec<&str> = index.notes.iter().map(|i| i.file.as_str()).collect();
            return Err(format!("file {:?} is not in your batch folder; the files are {}", prompt::one_line(file, 60), valid.join(", ")));
        }
    }
    Ok(index
        .notes
        .iter()
        .map(|i| note_of(i, reported.iter().find(|n| n["file"].as_str() == Some(i.file.as_str())), projects))
        .collect())
}

/// `voice_report`: the sub's one call. Checks, stores, and raises the card; ends the sub after a
/// moment, since its only job is done.
pub async fn submit(state: &Arc<DaemonState>, sub_id: &str, args: &Value) -> Result<String, String> {
    if !crate::daemon::subchats::is_voice(sub_id) {
        return Err("voice_report is only for a voice-notes sub".into());
    }
    // Two calls at once (the sub retrying) must not both pass the "already reported" look and
    // both save: the first to take the id keeps it until its report is on disk.
    if !IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner()).insert(sub_id.to_string()) {
        return Err("you already reported this batch; you are done".into());
    }
    // Released on every way out, a cancelled call included: an id left behind would make the
    // driver's deadline sweep wait for this sub for ever.
    let _release = Release(sub_id.to_string());
    submit_checked(state, sub_id, args).await
}

struct Release(String);

impl Drop for Release {
    fn drop(&mut self) {
        IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner()).remove(&self.0);
    }
}

/// Whether `sub_id`'s report is being stored right now: it has not reached disk yet, but it is not
/// a sub that failed to report.
pub fn in_flight(sub_id: &str) -> bool {
    IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner()).contains(sub_id)
}

/// Reports being stored right now, by sub id.
static IN_FLIGHT: std::sync::Mutex<std::collections::BTreeSet<String>> = std::sync::Mutex::new(std::collections::BTreeSet::new());

async fn submit_checked(state: &Arc<DaemonState>, sub_id: &str, args: &Value) -> Result<String, String> {
    if path_of(sub_id).exists() {
        return Err("you already reported this batch; you are done".into());
    }
    let index = read_index(sub_id)?;
    let notes = build(&index, args, &candidates(state))?;
    let has_todos = notes.iter().any(|n| !n.todos.is_empty());
    let report = Report {
        id: sub_id.to_string(),
        main: index.main.clone(),
        created_at: chrono::Utc::now().to_rfc3339(),
        status: if has_todos { AWAITING } else { NOTED }.into(),
        notes,
        filed: Vec::new(),
        error: String::new(),
    };
    save(&report)?;
    for n in &report.notes {
        set_state(std::path::Path::new(&n.audio), if has_todos { "carded" } else { "done" }, json!({}));
    }
    let (st, id) = (state.clone(), sub_id.to_string());
    tokio::spawn(async move {
        // Let the tool's answer reach the sub before its process is stopped.
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        crate::daemon::subchats::end_sub(&st, &id);
    });
    if has_todos {
        if let Err(e) = super::card::raise(state, &report).await {
            // Stored as awaiting, so the driver raises it again when a No project chat is open.
            log::warn!("voice inbox: the card for {sub_id} is not up yet: {e}");
        }
    }
    Ok("Reported. Nothing is filed until the person confirms on a card. You are done; stop here.".into())
}
