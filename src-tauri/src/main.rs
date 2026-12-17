#![windows_subsystem = "windows"]

fn main() {
    // `--mcp-permission`, the fake ACP agent and the other hidden modes.
    if let Some(code) = claude_conductor_lib::harness::entry::run_hidden_mode_from_env() {
        std::process::exit(code);
    }
    let args: Vec<String> = std::env::args().collect();
    // Started by a browser as the bridge extension's native messaging host.
    if claude_conductor_lib::daemon::browser::bridge::native_host::is_host_invocation(&args) {
        claude_conductor_lib::daemon::browser::bridge::native_host::run_stdio();
        return;
    }
    claude_conductor_lib::run();
}
