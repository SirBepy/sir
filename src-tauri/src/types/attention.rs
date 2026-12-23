//! What Joe set about the attention queue (`daemon::attention`,
//! docs/design/jarvis-dashboard/plan.md section 2): the order of its rows and which projects
//! Sleep may take a stamp in. Every field is optional: with no order set the queue falls to
//! kind order, then age, and with no project listed Sleep takes no stamp.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct AttentionConfig {
    /// Project ids, most important first. A project not listed ranks after every listed one.
    #[serde(default)]
    pub project_order: Vec<String>,
    /// A project Joe pinned as his focus: its items come before every other project's, whatever
    /// the kind. `None` means no pin.
    #[serde(default)]
    pub focus_project: Option<String>,
    /// Projects Joe allows Sleep to answer a final stamp in ("Sleep may take stamps", default off:
    /// a project that is not listed never has a stamp taken for it). Plan section 4, Joe's answer.
    #[serde(default)]
    pub sleep_stamp_projects: Vec<String>,
}
