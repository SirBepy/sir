pub(crate) mod chat_tool_rules;
mod dispatch;
mod dispatch_broker;
mod dispatch_browser;
mod dispatch_jarvis;
mod dispatch_subchat;
mod dispatch_todos;
pub(crate) mod relay;
pub mod server;
mod tool_schemas;
mod tool_schemas_broker;
mod tool_schemas_core;
mod tool_schemas_coordination;
mod tool_schemas_jarvis;
mod tool_schemas_picks;
mod tool_schemas_retro;
mod tool_schemas_subchat;
mod tool_schemas_todos;
mod tool_schemas_voice;
pub(crate) mod tool_schemas_workflow;

/// The tool names an MCP child lists for a chat whose child env does (`sub`) or does not
/// carry `CC_SUBCHAT`: the `tools/list` answer, so a test can ask what a launch is offered.
#[cfg(test)]
pub(crate) fn listed_tool_names_for_test(sub: bool) -> Vec<String> {
    tool_schemas::tool_list_response(&serde_json::json!(1), false, false, false, sub, false)["result"]["tools"]
        .as_array()
        .map(|t| t.iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// Runs one tool call through the real `tools/call` routing with the HTTP transport swapped for
/// `post`, as the broker's end-to-end tests do (the model's view of a call, without a `claude`).
#[cfg(test)]
pub(crate) fn dispatch_for_test(
    name: &str,
    args: &serde_json::Value,
    session_id: &str,
    post: fn(&tokio::runtime::Runtime, &str, serde_json::Value) -> Result<serde_json::Value, String>,
) -> serde_json::Value {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    dispatch::dispatch_tool_with(&rt, &serde_json::json!(1), name, args, session_id, 0, post)
}
