//! What picking a mode would change, for the mode popup's Details (`mode_preview`): which projects' chats
//! pause and which keep going. A pure read of the registry and settings; it changes nothing.

use super::{GAMING, SLEEP};
use crate::types::{Instance, Settings};
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PreviewChat {
    pub id: String,
    pub name: String,
    /// `queued` (a sub registered but not started: it waits for a sibling, the writer slot or a hold), `running`
    /// (a turn is in flight), `waiting` (the last turn ended on a question for Joe) or `idle`.
    pub state: String,
}

fn state_of(i: &Instance) -> &'static str {
    // A queued sub has no process yet, so it is never busy; the word is the one the dashboard's strip draws.
    if crate::daemon::subchats::tool::status_word(i) == "queued" {
        "queued"
    } else if i.busy {
        "running"
    } else if i.awaiting.as_deref() == Some("question") {
        "waiting"
    } else {
        "idle"
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PreviewProject {
    pub project_id: String,
    pub name: String,
    pub chats: Vec<PreviewChat>,
    /// Why the chats here keep going, in plain words. Empty for a project that pauses.
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Default)]
pub struct Preview {
    pub mode: String,
    /// The one line under the cards, or empty when the mode pauses nothing.
    pub headline: String,
    pub pause: Vec<PreviewProject>,
    pub keeps: Vec<PreviewProject>,
}

const SLEEP_HEADLINE: &str = "Chats will pause when they ask";
const GAMING_HEADLINE: &str = "Chats will be paused";
const TAGGED_NOTE: &str = "own final stamps only";

/// Builds the preview for `mode` from the live chats. Sleep pauses a chat only when it asks, and a project
/// Joe allowed Sleep to take stamps in keeps going; Gaming pauses everything; Normal and Away change nothing.
pub fn preview(mode: &str, instances: &[Instance], settings: &Settings) -> Preview {
    let mut out = Preview { mode: mode.to_string(), ..Default::default() };
    let (headline, pauses) = match mode {
        SLEEP => (SLEEP_HEADLINE, true),
        GAMING => (GAMING_HEADLINE, true),
        _ => return out,
    };
    out.headline = headline.to_string();
    let tagged = &settings.attention.sleep_stamp_projects;
    let mut by_project: Vec<(String, Vec<PreviewChat>)> = Vec::new();
    for i in instances.iter().filter(|i| i.ended_at.is_none() && !i.project_id.is_empty()) {
        let name = i.name.as_deref().map(|n| n.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|n| !n.is_empty()).unwrap_or_else(|| "Chat".to_string());
        let chat = PreviewChat { id: i.session_id.clone(), name, state: state_of(i).to_string() };
        match by_project.iter_mut().find(|(p, _)| *p == i.project_id) {
            Some((_, chats)) => chats.push(chat),
            None => by_project.push((i.project_id.clone(), vec![chat])),
        }
    }
    for (project_id, chats) in by_project {
        let name = settings.effective_projects().iter().find(|p| p.id == project_id).map(|p| p.name.clone()).unwrap_or_else(|| project_id.clone());
        let keeps = mode == SLEEP && pauses && tagged.contains(&project_id);
        let row = PreviewProject { project_id, name, chats, note: if keeps { TAGGED_NOTE.to_string() } else { String::new() } };
        if keeps { out.keeps.push(row) } else { out.pause.push(row) }
    }
    out.pause.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out.keeps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::modes::{AWAY, NORMAL};

    fn chat(id: &str, project: &str, name: Option<&str>, ended: bool) -> Instance {
        chat_in(id, project, name, ended, false, None)
    }

    fn chat_in(id: &str, project: &str, name: Option<&str>, ended: bool, busy: bool, awaiting: Option<&str>) -> Instance {
        let v = serde_json::json!({ "session_id": id, "pid": 1, "cwd": "C:/x", "project_id": project, "kind": "external", "started_at": "2026-12-23T00:00:00Z", "name": name, "ended_at": ended.then_some("2026-12-23T01:00:00Z"), "busy": busy, "awaiting": awaiting });
        serde_json::from_value(v).expect("a minimal instance")
    }

    #[test]
    fn sleep_pauses_untagged_projects_and_lets_a_tagged_one_keep_going() {
        let mut settings = Settings::default();
        settings.attention.sleep_stamp_projects = vec!["b".into()];
        let rows = [chat("1", "a", Some("  Fix   login "), false), chat("2", "b", None, false), chat("3", "b", Some("Build"), false), chat("4", "a", Some("gone"), true), chat("5", "", Some("loose"), false)];
        let p = preview(SLEEP, &rows, &settings);
        assert_eq!(p.headline, SLEEP_HEADLINE);
        assert_eq!(p.pause.len(), 1);
        assert_eq!(p.pause[0].project_id, "a");
        assert_eq!(p.pause[0].chats, vec![PreviewChat { id: "1".into(), name: "Fix login".into(), state: "idle".into() }], "an ended chat and a chat with no project are not listed");
        assert_eq!(p.keeps.len(), 1);
        assert_eq!(p.keeps[0].chats.len(), 2);
        assert_eq!(p.keeps[0].note, TAGGED_NOTE);
        assert_eq!(p.keeps[0].chats[0].name, "Chat", "an unnamed chat reads as Chat");
    }

    #[test]
    fn a_chat_reads_running_waiting_or_idle() {
        let rows = [
            chat_in("1", "a", Some("Build"), false, true, None),
            chat_in("2", "a", Some("Asks"), false, false, Some("question")),
            chat_in("3", "a", Some("Done"), false, false, Some("done")),
            chat_in("4", "a", Some("Busy and asked"), false, true, Some("question")),
        ];
        let p = preview(SLEEP, &rows, &Settings::default());
        let states: Vec<&str> = p.pause[0].chats.iter().map(|c| c.state.as_str()).collect();
        assert_eq!(states, ["running", "waiting", "idle", "running"], "a turn in flight is running even with an old question flag");
    }

    #[test]
    fn a_sub_that_waits_to_start_reads_queued_not_idle() {
        let mut held = chat_in("1", "a", Some("Held sub"), false, false, None);
        held.progress.waiting_for = Some("a sibling".to_string());
        let p = preview(SLEEP, &[held, chat("2", "a", Some("Plain"), false)], &Settings::default());
        let states: Vec<&str> = p.pause[0].chats.iter().map(|c| c.state.as_str()).collect();
        assert_eq!(states, ["queued", "idle"]);
    }

    #[test]
    fn gaming_pauses_every_project_even_a_tagged_one() {
        let mut settings = Settings::default();
        settings.attention.sleep_stamp_projects = vec!["b".into()];
        let p = preview(GAMING, &[chat("1", "a", None, false), chat("2", "b", None, false)], &settings);
        assert_eq!(p.headline, GAMING_HEADLINE);
        assert_eq!((p.pause.len(), p.keeps.len()), (2, 0));
    }

    #[test]
    fn normal_and_away_change_nothing() {
        for m in [NORMAL, AWAY, "other"] {
            let p = preview(m, &[chat("1", "a", None, false)], &Settings::default());
            assert!(p.headline.is_empty() && p.pause.is_empty() && p.keeps.is_empty(), "{m}");
        }
    }
}
