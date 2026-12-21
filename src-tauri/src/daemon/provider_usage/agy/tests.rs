use super::*;
use serde_json::json;

/// agy 1.6.1's own `usage --json` answer, unmodified (G0b-rest).
const FIXTURE: &str = include_str!("../../../../tests/fixtures/acp/usage-1.6.1.json");

fn fixture() -> Value {
    serde_json::from_str(FIXTURE.trim()).unwrap()
}

fn window<'a>(u: &'a ProviderUsage, group: &str, label: &str) -> &'a UsageWindow {
    u.windows.iter().find(|w| w.group.as_deref() == Some(group) && w.label == label).unwrap_or_else(|| panic!("no {group} / {label}"))
}

#[test]
fn the_real_agy_answer_becomes_used_percent_per_group_and_window() {
    let u = parse_agy_usage("g1", &fixture()).unwrap();
    assert_eq!(u.source, SOURCE);
    assert_eq!(u.account_id, "g1");
    assert!(u.error.is_none());
    assert_eq!(u.windows.len(), 4);

    // agy says what is LEFT (1.0); the figure kept is what is USED.
    let five = window(&u, "Gemini Models", "5h limit");
    assert_eq!(five.used_pct, Some(0.0));
    assert_eq!(five.resets_at.as_deref(), Some("2026-12-21T20:55:38+00:00"));

    let week = window(&u, "Gemini Models", "Weekly limit");
    assert!((week.used_pct.unwrap() - 19.98).abs() < 0.01, "0.8001... left is about 19.98% used, got {:?}", week.used_pct);
    assert_eq!(week.resets_at.as_deref(), Some("2026-12-25T23:12:13+00:00"));

    // A window nobody started has no reset time at all.
    for label in ["5h limit", "Weekly limit"] {
        let w = window(&u, "Claude and GPT models", label);
        assert_eq!(w.used_pct, Some(0.0));
        assert_eq!(w.resets_at, None);
    }
}

#[test]
fn a_window_or_fraction_agy_did_not_say_clearly_is_skipped_never_guessed() {
    let body = json!({"status":"SUCCESS","command":{"data":{"groups":[
        {"name":"Gemini Models","buckets":[
            {"window":"monthly","remaining_fraction":0.5},
            {"window":"5h","remaining_fraction":1.5},
            {"window":"5h","remaining_fraction":-0.1},
            {"window":"5h"},
            {"window":"weekly","remaining_fraction":"half"},
            {"window":"weekly","remaining_fraction":0.25,"reset_time":"1970-01-01T00:00:00Z"}
        ]},
        {"name":"  ","buckets":[{"window":"5h","remaining_fraction":0.5}]},
        {"buckets":[{"window":"5h","remaining_fraction":0.5}]}
    ]}}});
    let u = parse_agy_usage("g1", &body).unwrap();
    assert_eq!(u.windows.len(), 1, "only the one readable bucket survives");
    let w = &u.windows[0];
    assert_eq!(w.used_pct, Some(75.0));
    assert_eq!(w.resets_at, None, "the Unix epoch is a window nobody started");
}

#[test]
fn an_answer_that_is_not_a_success_or_has_no_limits_is_no_read() {
    assert!(parse_agy_usage("g", &json!({"status":"ERROR","command":{"data":{"groups":[{"name":"G","buckets":[{"window":"5h","remaining_fraction":1}]}]}}})).is_none());
    assert!(parse_agy_usage("g", &json!({"status":"SUCCESS"})).is_none());
    assert!(parse_agy_usage("g", &json!({"status":"SUCCESS","command":{"data":{"groups":[]}}})).is_none());
    assert!(parse_agy_usage("g", &json!({"status":"SUCCESS","command":{"data":{"groups":"nope"}}})).is_none());
}

#[test]
fn the_command_is_agy_usage_json_under_the_scrubbed_env_from_the_home_folder() {
    let home = tempfile::tempdir().unwrap();
    let ambient = [
        ("PATH", "C:/bin"),
        ("GEMINI_API_KEY", "k1"),
        ("GOOGLE_API_KEY", "k2"),
        ("ANTHROPIC_API_KEY", "k3"),
        ("GOOGLE_APPLICATION_CREDENTIALS", "x.json"),
        ("SOMETHING_ELSE", "y"),
    ]
    .map(|(k, v)| (k.to_string(), v.to_string()));
    let cmd = usage_command(OsStr::new("agy"), ambient, home.path()).unwrap();
    assert_eq!(cmd.get_program(), OsStr::new("agy"));
    let args: Vec<&OsStr> = cmd.get_args().collect();
    assert_eq!(args, [OsStr::new("usage"), OsStr::new("--json")]);
    assert_eq!(cmd.get_current_dir(), Some(home.path()));
    let names: Vec<String> = cmd.get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
    assert!(names.iter().any(|n| n == "PATH"));
    assert!(names.iter().any(|n| n == "AGY_CLI_DISABLE_AUTO_UPDATE"), "an unattended update must not run");
    for never in crate::chat::billing_harness::NEVER_IN_CHILD {
        assert!(!names.iter().any(|n| n.eq_ignore_ascii_case(never)), "{never} reached the child");
    }
    assert!(!names.iter().any(|n| n == "SOMETHING_ELSE"), "an unlisted name is dropped");
}

#[test]
fn a_settings_file_that_routes_to_a_metered_provider_refuses_the_read_too() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".gemini").join("antigravity-cli");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("settings.json"), r#"{"security":{"auth":{"selectedType":"gemini-api-key"}}}"#).unwrap();
    let err = usage_command(OsStr::new("agy"), Vec::new(), home.path()).unwrap_err();
    assert!(err.contains("selectedType"), "the refusal names the key: {err}");
}

#[tokio::test]
async fn a_good_answer_is_stored_a_failed_run_is_an_unknown_read_that_says_why() {
    let ok = fetch("g1", || async { Ok(FIXTURE.to_string()) }).await;
    assert!(ok.error.is_none());
    assert_eq!(ok.windows.len(), 4);

    let failed = fetch("g1", || async { Err("Antigravity could not be started".to_string()) }).await;
    assert!(failed.windows.is_empty());
    assert_eq!(failed.error.as_deref(), Some("Antigravity could not be started"));
    assert_eq!(failed.source, SOURCE);
}

#[tokio::test]
async fn what_agy_printed_is_never_copied_into_an_error() {
    let printed = "PRINTED-BY-AGY-MARKER-42";
    let not_json = fetch("g1", || async { Ok(format!("oops {printed}")) }).await;
    let no_limits = fetch("g1", || async { Ok(format!(r#"{{"status":"SUCCESS","note":"{printed}"}}"#)) }).await;
    for read in [not_json, no_limits] {
        let msg = read.error.expect("an unknown read");
        assert!(!msg.contains(printed), "{msg}");
        assert!(read.windows.is_empty());
    }
}
