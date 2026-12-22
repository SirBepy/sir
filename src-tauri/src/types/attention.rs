//! What Joe set about the order of the attention queue (`daemon::attention`,
//! docs/design/jarvis-dashboard/plan.md section 2). Both rows are optional: with
//! neither set the queue falls to kind order, then age.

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
}
