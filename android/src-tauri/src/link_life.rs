//! What Android did to the app (activity start and stop, screen, network, Doze,
//! battery saver, the reason the last process ended), sent by
//! `LinkLifecycle.kt` into the tunnel journal, so a stretch with no link can be
//! told apart: the app was hidden or frozen, the phone changed network, or the
//! link failed with the app in front.
//!
//! Kotlin cannot call a Tauri command, so the link runs the other way: the
//! plugin hands `LinkLifecyclePlugin.linkSubscribe` a Rust-made channel, Kotlin
//! keeps it and sends one JSON object per event, and `ingest` journals it.
//! The command's answer names the folder the journal is kept in on disk
//! (`Journal::attach_dir`). Every event is one Android callback or broadcast:
//! nothing here polls.

use std::sync::Mutex;

use crate::journal::Journal;

/// The journal kinds Kotlin may write; anything else is refused, so a Kotlin
/// typo can never pose as a tunnel event the scoreboard counts.
const KINDS: [&str; 5] = ["life", "screen", "net", "power", "exit"];

/// The networks `net` events and the `net=` field may name.
const NETS: [&str; 6] = ["wifi", "cell", "vpn", "ethernet", "other", "none"];

/// What the last journaled `net` line said, so a callback that only moved the
/// bandwidth estimates (it fires every few seconds on a cell network) writes nothing.
#[derive(Default)]
pub(crate) struct NetMemo(Mutex<Option<String>>);

/// Journals one event from `LinkLifecycle.kt`: `{"k":kind,"t":ms,"d":detail}`,
/// or for the network `{"k":"net","t":ms,"state":"up|changed|lost",
/// "transport":..,"validated":bool,"metered":bool,"down_kbps":n,"up_kbps":n}`.
/// `t` is when Android reported it; `now_ms` stands in when it is missing. An
/// `exit` line's `t` is the old process's end, from before this process's own
/// lines, so it is journaled at `now_ms` with that time as `ended_at_ms=`: the
/// page uploads only lines newer than the newest it sent, and would skip it.
/// Returns whether a line was written.
pub(crate) fn ingest(journal: &Journal, memo: &NetMemo, now_ms: u64, body: &str) -> Result<bool, String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| format!("not json: {e}"))?;
    let kind = v["k"].as_str().ok_or("no kind")?;
    if !KINDS.contains(&kind) {
        return Err(format!("unknown kind {kind}"));
    }
    let t = v["t"].as_u64().filter(|t| *t > 0).unwrap_or(now_ms);
    if kind == "exit" {
        let detail = v["d"].as_str().ok_or("no detail")?;
        // First, so a long `why=` is what the journal's length cap cuts.
        journal.record(now_ms, kind, &format!("ended_at_ms={t} {detail}"));
        return Ok(true);
    }
    if kind != "net" {
        let detail = v["d"].as_str().ok_or("no detail")?;
        journal.record(t, kind, detail);
        return Ok(true);
    }
    let state = v["state"].as_str().filter(|s| ["up", "changed", "lost"].contains(s)).ok_or("bad net state")?;
    let transport = if state == "lost" { "none" } else { v["transport"].as_str().filter(|n| NETS.contains(n)).unwrap_or("other") };
    let summary = if state == "lost" {
        "transport=none".to_string()
    } else {
        format!("transport={transport} validated={} metered={}", v["validated"].as_bool().unwrap_or(false), v["metered"].as_bool().unwrap_or(false))
    };
    let mut last = memo.0.lock().unwrap_or_else(|p| p.into_inner());
    // A new network or a lost one is always a line; on the same network only a
    // change of transport, validation or metering is.
    if state == "changed" && last.as_deref() == Some(summary.as_str()) {
        return Ok(false);
    }
    let mut detail = format!("{state} {summary}");
    if state != "lost" {
        detail.push_str(&format!(" down_kbps={} up_kbps={}", v["down_kbps"].as_u64().unwrap_or(0), v["up_kbps"].as_u64().unwrap_or(0)));
    }
    journal.set_net(Some(transport));
    journal.record(t, "net", &detail);
    *last = Some(summary);
    Ok(true)
}

/// `{"k":"wake","away_ms":n}`, sent by `LinkLifecycle.kt` when the app comes back
/// to the front: not a journal line but a request that the tunnel redial now
/// (`iroh_tunnel::wake`, which journals what it did). The away time, or `None`
/// for any other event.
pub(crate) fn wake_away_ms(body: &str) -> Option<u64> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    (v["k"].as_str() == Some("wake")).then(|| v["away_ms"].as_u64().unwrap_or(0))
}

/// The plugin that links this crate to `LinkLifecyclePlugin` in `LinkLifecycle.kt`.
#[cfg(target_os = "android")]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use std::sync::{LazyLock, OnceLock};
    use tauri::ipc::{Channel, InvokeResponseBody};
    use tauri::Manager;

    static MEMO: LazyLock<NetMemo> = LazyLock::new(NetMemo::default);
    // Kotlin holds the channel for the life of the process, so this side does too.
    static CHANNEL: OnceLock<Channel<serde_json::Value>> = OnceLock::new();
    tauri::plugin::Builder::new("link-life")
        .setup(|app, api| {
            // Must match the Kotlin package and class.
            let handle = api.register_android_plugin("com.sirbepy.conductor.mobile", "LinkLifecyclePlugin")?;
            let app = app.clone();
            let channel: Channel<serde_json::Value> = Channel::new(move |body| {
                if let InvokeResponseBody::Json(json) = body {
                    if let Some(away_ms) = wake_away_ms(&json) {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Some(state) = app.try_state::<crate::iroh_tunnel::IrohTunnelState>() {
                                crate::iroh_tunnel::wake(state.inner(), away_ms).await;
                            }
                        });
                        return Ok(());
                    }
                    let now = crate::iroh_tunnel::ms_of(std::time::SystemTime::now());
                    if let Err(e) = ingest(&crate::journal::global(), &MEMO, now, &json) {
                        log::warn!("link lifecycle event refused: {e}");
                    }
                }
                Ok(())
            });
            let channel = CHANNEL.get_or_init(|| channel);
            let args = serde_json::json!({ "channel": channel });
            tauri::async_runtime::spawn(async move {
                let answer = handle.run_mobile_plugin_async::<serde_json::Value>("linkSubscribe", args).await;
                match answer {
                    Ok(v) => match v["dir"].as_str() {
                        Some(dir) => {
                            if let Err(e) = crate::journal::global().attach_dir(std::path::Path::new(dir)) {
                                log::warn!("link journal not kept on disk: {e}");
                            }
                        }
                        None => log::warn!("link journal not kept on disk: no folder named"),
                    },
                    Err(e) => log::warn!("link lifecycle subscribe failed: {e}"),
                }
            });
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn net(state: &str, transport: &str, validated: bool, down: u64) -> String {
        format!("{{\"k\":\"net\",\"t\":50,\"state\":\"{state}\",\"transport\":\"{transport}\",\"validated\":{validated},\"metered\":false,\"down_kbps\":{down},\"up_kbps\":900}}")
    }

    #[test]
    fn a_lifecycle_event_is_journaled_under_its_kind_at_androids_time() {
        let j = Journal::new();
        let memo = NetMemo::default();
        assert_eq!(ingest(&j, &memo, 999, r#"{"k":"life","t":42,"d":"start away_ms=1500"}"#), Ok(true));
        assert_eq!(ingest(&j, &memo, 999, r#"{"k":"screen","d":"off"}"#), Ok(true));
        assert_eq!(ingest(&j, &memo, 999, r#"{"k":"exit","t":7,"d":"reason=low_memory status=0"}"#), Ok(true));
        let json = j.snapshot_json(0);
        assert!(json.contains("{\"t\":42,\"k\":\"life\",\"d\":\"start away_ms=1500\"}"), "{json}");
        assert!(json.contains("{\"t\":999,\"k\":\"screen\",\"d\":\"off\"}"), "no time means now: {json}");
        assert!(json.contains("{\"t\":999,\"k\":\"exit\",\"d\":\"ended_at_ms=7 reason=low_memory status=0\"}"), "{json}");
    }

    /// The new process's tunnel lines come first and the page may upload them before
    /// Kotlin's channel hands over the old process's exit: the exit line still lands
    /// after them, so the page's "newer than the newest sent" rule uploads it.
    #[test]
    fn an_exit_line_lands_after_this_processs_own_lines_with_the_old_end_in_its_detail() {
        let j = Journal::new();
        j.record(500, "bind", "id=ab ms=40");
        assert_eq!(ingest(&j, &NetMemo::default(), 600, r#"{"k":"exit","t":7,"d":"reason=freezer status=0"}"#), Ok(true));
        let json = j.snapshot_json(0);
        assert!(json.contains("{\"t\":600,\"k\":\"exit\",\"d\":\"ended_at_ms=7 reason=freezer status=0\"}"), "{json}");
    }

    #[test]
    fn an_unknown_kind_or_a_broken_event_writes_nothing() {
        let j = Journal::new();
        let memo = NetMemo::default();
        assert!(ingest(&j, &memo, 1, r#"{"k":"dial_ok","d":"ms=1"}"#).is_err(), "Kotlin cannot pose as the tunnel");
        assert!(ingest(&j, &memo, 1, r#"{"k":"life"}"#).is_err());
        assert!(ingest(&j, &memo, 1, "not json").is_err());
        assert!(ingest(&j, &memo, 1, r#"{"k":"net","state":"sideways"}"#).is_err());
        assert_eq!(j.snapshot_json(0), "{\"v\":1,\"now_ms\":0,\"events\":[]}");
    }

    #[test]
    fn a_network_line_names_the_network_on_later_tunnel_lines_and_only_real_changes_are_written() {
        let j = Journal::new();
        let memo = NetMemo::default();
        assert_eq!(ingest(&j, &memo, 1, &net("up", "wifi", false, 20000)), Ok(true));
        assert_eq!(ingest(&j, &memo, 1, &net("changed", "wifi", true, 20000)), Ok(true), "validated is a change");
        assert_eq!(ingest(&j, &memo, 1, &net("changed", "wifi", true, 31000)), Ok(false), "a bandwidth estimate alone is not");
        j.record(60, "dial_ok", "ms=5");
        assert_eq!(ingest(&j, &memo, 1, &net("lost", "wifi", true, 0)), Ok(true));
        j.record(70, "dial_fail", "attempt=1 timed out");
        assert_eq!(ingest(&j, &memo, 1, &net("up", "cell", true, 5000)), Ok(true));
        assert_eq!(ingest(&j, &memo, 1, &net("up", "cell", true, 5000)), Ok(true), "a new network is always a line");
        j.record(80, "dial_ok", "ms=6");
        let json = j.snapshot_json(0);
        assert!(json.contains("\"d\":\"up transport=wifi validated=false metered=false down_kbps=20000 up_kbps=900\""), "{json}");
        assert!(json.contains("\"d\":\"changed transport=wifi validated=true metered=false down_kbps=20000 up_kbps=900\""), "{json}");
        assert!(!json.contains("down_kbps=31000"), "{json}");
        assert!(json.contains("\"d\":\"lost transport=none\""), "{json}");
        assert!(json.contains("\"d\":\"ms=5 net=wifi\""), "{json}");
        assert!(json.contains("\"d\":\"attempt=1 timed out net=none\""), "{json}");
        assert!(json.contains("\"d\":\"ms=6 net=cell\""), "{json}");
        assert_eq!(json.matches("\"k\":\"net\"").count(), 5, "{json}");
    }

    #[test]
    fn a_wake_is_a_request_not_a_journal_line() {
        assert_eq!(wake_away_ms(r#"{"k":"wake","t":5,"away_ms":42000}"#), Some(42_000));
        assert_eq!(wake_away_ms(r#"{"k":"life","t":5,"d":"start away_ms=42000"}"#), None);
        assert_eq!(wake_away_ms("not json"), None);
        let j = Journal::new();
        assert!(ingest(&j, &NetMemo::default(), 1, r#"{"k":"wake","away_ms":1}"#).is_err(), "never journaled as an event of its own");
    }

    #[test]
    fn an_unknown_transport_is_named_other() {
        let j = Journal::new();
        let memo = NetMemo::default();
        ingest(&j, &memo, 1, &net("up", "satellite", true, 1)).unwrap();
        j.record(2, "score", "win_s=300");
        assert!(j.snapshot_json(0).contains("win_s=300 net=other"));
    }
}
