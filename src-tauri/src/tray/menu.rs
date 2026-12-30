//! Builds the tray icon and its context menu; owns the render funnel.

use crate::tray::icon_render::{self as icon, IconCtx};
use crate::tray::mute::select_mute;
use crate::state::AppState;
use crate::types::{MuteChoice, Settings};
use anyhow::Result;
use std::sync::atomic::Ordering;
use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{TrayIconBuilder, TrayIconEvent, MouseButton, MouseButtonState};
use tauri::{AppHandle, Listener, Manager};

pub const TRAY_ID: &str = "main-tray";
const HOUR_SECS: u64 = 3600;

pub fn setup(app: &AppHandle) -> Result<()> {
    let initial_settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let initial_update = app.state::<AppState>().update_state.lock().unwrap().clone();
    let menu = build_menu(app, &initial_settings, &initial_update)?;

    let idle_bytes = icon::render(&IconCtx {
        updating: false,
        in_meeting: false,
        dev: crate::util::is_dev_build(),
        // Correct value isn't known until the daemon's first `instances_changed`;
        // `render_tray_now(app)` at the end of `setup` repaints from `AppState`.
        input_needed: false,
    });
    let idle_icon = Image::from_bytes(&idle_bytes)?;

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(idle_icon)
        .icon_as_template(false)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(crate::util::APP_NAME)
        .on_menu_event(|app, event| {
            log::info!("tray: menu event {:?}", event.id.as_ref());
            match event.id.as_ref() {
                "open-chats" => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::ipc::open_chats_window(h);
                    });
                }
                "show-overlay" => crate::ipc::show_overlay_from_menu(app),
                "open-jarvis" => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::ipc::open_jarvis(h).await;
                    });
                }
                "refresh" => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::scheduler::poll_once(&h, crate::scheduler::PollTrigger::Manual).await;
                    });
                }
                "stop-daemon" => {
                    // Explicit daemon stop. Window-close + Quit leave it running;
                    // this is the only tray control that takes it (and its
                    // sessions) down. No-op if no daemon is connected.
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let client_slot = h.state::<AppState>().daemon_client.clone();
                        let guard = client_slot.lock().await;
                        if let Some(client) = guard.as_ref() {
                            if let Err(e) = client.shutdown_daemon().await {
                                log::warn!("stop-daemon failed: {e}");
                            }
                        }
                    });
                }
                "quit" => {
                    // Chat turns run inside the detached daemon, which
                    // intentionally survives app close; nothing app-side to
                    // drain here.
                    app.exit(0);
                }
                "mute-forever" => select_mute(app.clone(), MuteChoice::Forever),
                "mute-1h" => select_mute(app.clone(), MuteChoice::Timed(HOUR_SECS)),
                "mute-3h" => select_mute(app.clone(), MuteChoice::Timed(3 * HOUR_SECS)),
                "mute-1d" => select_mute(app.clone(), MuteChoice::Timed(24 * HOUR_SECS)),
                "gaming-mode" => {
                    // Quiet affordance only (no badge/toast): the check item's
                    // own state and the tray tooltip are the indicator. The
                    // daemon re-publishes `gaming_mode_changed` once the
                    // toggle actually lands, which is what flips the check
                    // mark - this click just fires the request.
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let next = !*h.state::<AppState>().gaming_mode.lock().unwrap();
                        let client_slot = h.state::<AppState>().daemon_client.clone();
                        let guard = client_slot.lock().await;
                        if let Some(client) = guard.as_ref() {
                            if let Err(e) = client.set_gaming_mode(next).await {
                                log::warn!("tray: set_gaming_mode failed: {e}");
                            }
                        }
                    });
                }
                "update-install" => {
                    crate::ipc::install_update(app.clone());
                }
                "update-download" => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::ipc::download_and_install_update(h).await;
                    });
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up, ..
            } = event {
                on_left_click(tray.app_handle().clone());
            }
        })
        .build(app);
    // Boot diagnostics: on 2026-08-06 the autostarted app ran healthily for 10
    // minutes with NO reachable entry point, and nothing said which link died.
    match &tray {
        Ok(_) => log::info!("tray: icon registered (id {TRAY_ID})"),
        Err(e) => log::error!("tray: icon FAILED to register: {e} - app is unreachable from the tray"),
    }
    let _tray = tray?;

    // Listener: settings-changed -> rebuild menu + re-render.
    {
        let h = app.clone();
        app.listen("settings-changed", move |_| {
            rebuild_menu_and_render(&h);
        });
    }

    // Listener: usage-updated -> re-render.
    {
        let h = app.clone();
        app.listen("usage-updated", move |_| {
            let h2 = h.clone();
            let _ = h.run_on_main_thread(move || render_tray_now(&h2));
        });
    }

    // Listener: meeting state changed -> re-render so the meeting dot
    // appears/clears as soon as the watcher flips.
    {
        let h = app.clone();
        app.listen("meeting://changed", move |_| {
            let h2 = h.clone();
            let _ = h.run_on_main_thread(move || render_tray_now(&h2));
        });
    }

    // Listener: update-state -> rebuild menu (badge label/items) + re-render badge.
    {
        let h = app.clone();
        app.listen("update-state", move |_| {
            rebuild_menu_and_render(&h);
        });
    }

    // Initial render from cached snapshot.
    render_tray_now(app);

    Ok(())
}

/// Left-click opens the chat window. The overlay it used to toggle moved to
/// the right-click menu, which offers it only while no widget host is drawing
/// our widget for us.
fn on_left_click(app: AppHandle) {
    // Never opens a sign-in window: plan limits come from the CLI's own login
    // (`usage::cli_read`), so a click has nothing to sign in to.
    log::info!("tray: left-click received");
    let _ = crate::ipc::open_chats_window(app);
}

/// Rebuild the tray menu from current mute/update state and re-render the
/// icon, marshaled onto the main thread. Shared by the `settings-changed` and
/// `update-state` listeners, whose rebuild-and-render bodies were previously
/// byte-for-byte duplicated.
pub fn rebuild_menu_and_render(app: &AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        let settings = h.state::<AppState>().settings.lock().unwrap().clone();
        let update = h.state::<AppState>().update_state.lock().unwrap().clone();
        if let Ok(new_menu) = build_menu(&h, &settings, &update) {
            if let Some(tray) = h.tray_by_id(TRAY_ID) {
                let _ = tray.set_menu(Some(new_menu));
            }
        }
        render_tray_now(&h);
    });
}

pub fn render_tray_now(app: &AppHandle) {
    let state = app.state::<AppState>();
    let updating = {
        let s = state.update_state.lock().unwrap();
        matches!(s.get("state").and_then(|v| v.as_str()), Some("downloading") | Some("downloaded"))
    };
    let in_meeting = state.meeting_active.load(Ordering::Relaxed);
    let input_needed = state.input_needed.load(Ordering::Relaxed);
    let ctx = IconCtx { updating, in_meeting, dev: crate::util::is_dev_build(), input_needed };

    let bytes = icon::render(&ctx);
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return; };
    if let Ok(img) = Image::from_bytes(&bytes) {
        let _ = tray.set_icon(Some(img));
        #[cfg(target_os = "macos")]
        let _ = tray.set_icon_as_template(false);
    }
    // Gaming mode's only indicator besides the tray menu's own check item
    // (quiet affordance, no badge/toast) - see the tray menu's own doc.
    let gaming_mode_on = *state.gaming_mode.lock().unwrap();
    let keep_awake = state.keep_awake.lock().unwrap().clone();
    let tooltip = tooltip_text(gaming_mode_on, keep_awake.as_deref());
    let _ = tray.set_tooltip(Some(tooltip.as_str()));
}

/// The tray tooltip: the app name, then whichever quiet states are on.
fn tooltip_text(gaming_mode_on: bool, keep_awake: Option<&str>) -> String {
    let mut text = crate::util::APP_NAME.to_string();
    if gaming_mode_on {
        text.push_str(" (Gaming mode on)");
    }
    if let Some(reason) = keep_awake {
        text.push_str(&format!(" ({})", keep_awake_label(reason)));
    }
    text
}

/// The tray's line for a held sleep block, naming why (`daemon::keep_awake`).
fn keep_awake_label(reason: &str) -> String {
    format!("Keeping the PC awake: {reason}")
}

/// Taskbar flash / dock bounce for a session that just transitioned into
/// awaiting-input, fired only while no app window is focused -
/// a focused window means Joe is already looking at the app, so there is
/// nothing to flash for. Targets `session-chats`, the only window with a
/// taskbar button (the overlay is `skip_taskbar(true)`), and only while it is
/// VISIBLE - a hidden window has no taskbar button to flash, and the tray dot
/// already covers that case. Marshaled onto the main
/// thread like every other window call here, since this can be reached from
/// the async daemon-notification path.
pub fn glow_if_unfocused(app: &AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        let windows: Vec<tauri::WebviewWindow<tauri::Wry>> = ["session-chats"]
            .iter()
            .filter_map(|label| h.get_webview_window(label))
            .collect();
        let any_focused = windows.iter().any(|w| w.is_focused().unwrap_or(false));
        if any_focused {
            return;
        }
        if let Some(target) = windows.iter().find(|w| w.is_visible().unwrap_or(false)) {
            let _ = target.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    });
}

fn build_menu(app: &AppHandle, settings: &Settings, update: &serde_json::Value) -> Result<Menu<tauri::Wry>> {
    let choice = settings.mute_choice();
    let timed_check = |secs: u64| choice == Some(MuteChoice::Timed(secs));
    let mute = SubmenuBuilder::new(app, "Mute Notifications")
        .item(
            &CheckMenuItemBuilder::with_id("mute-forever", "Until I turn it back on")
                .checked(choice == Some(MuteChoice::Forever))
                .build(app)?,
        )
        .separator()
        .item(
            &CheckMenuItemBuilder::with_id("mute-1h", "1 hour")
                .checked(timed_check(HOUR_SECS))
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("mute-3h", "3 hours")
                .checked(timed_check(3 * HOUR_SECS))
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("mute-1d", "1 day")
                .checked(timed_check(24 * HOUR_SECS))
                .build(app)?,
        )
        .build()?;
    let mut builder = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("open-chats", format!("Open {}", crate::util::APP_NAME)).build(app)?)
        .item(&MenuItemBuilder::with_id("open-jarvis", "Jarvis").build(app)?);
    // Hidden while a widget host draws our widget: that host owns the overlay
    // surface for as long as it stays connected.
    if !*app.state::<AppState>().widget_hosted.lock().unwrap() {
        builder = builder.item(&MenuItemBuilder::with_id("show-overlay", "Show overlay").build(app)?);
    }
    let gaming_mode_on = *app.state::<AppState>().gaming_mode.lock().unwrap();
    builder = builder
        .separator()
        .item(&MenuItemBuilder::with_id("refresh", "Refresh Now").build(app)?)
        .item(&mute)
        .item(
            &CheckMenuItemBuilder::with_id("gaming-mode", "Gaming mode")
                .checked(gaming_mode_on)
                .build(app)?,
        );
    // A disabled line, not a control: the hold follows the work and Joe cannot toggle it.
    if let Some(reason) = app.state::<AppState>().keep_awake.lock().unwrap().clone() {
        builder = builder.item(&MenuItemBuilder::with_id("keep-awake", keep_awake_label(&reason)).enabled(false).build(app)?);
    }

    let state = update.get("state").and_then(|v| v.as_str()).unwrap_or("");
    let version = update.get("version").and_then(|v| v.as_str()).unwrap_or("");
    match state {
        "downloading" => {
            builder = builder.separator().item(
                &MenuItemBuilder::with_id("update-downloading", format!("Downloading update v{version}..."))
                    .enabled(false)
                    .build(app)?,
            );
        }
        "downloaded" => {
            builder = builder.separator().item(
                &MenuItemBuilder::with_id("update-install", format!("Install update v{version}"))
                    .build(app)?,
            );
        }
        "available" => {
            builder = builder.separator().item(
                &MenuItemBuilder::with_id("update-download", format!("Download update v{version}"))
                    .build(app)?,
            );
        }
        "error" => {
            builder = builder.separator().item(
                &MenuItemBuilder::with_id("update-error", "Update failed")
                    .enabled(false)
                    .build(app)?,
            );
        }
        _ => {}
    }

    let menu = builder
        .separator()
        .item(&MenuItemBuilder::with_id("stop-daemon", "Stop background daemon").build(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit").build(app)?)
        .build()?;
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tray_names_why_the_pc_is_held_awake() {
        assert_eq!(keep_awake_label("2 chats working"), "Keeping the PC awake: 2 chats working");
        let app = crate::util::APP_NAME;
        assert_eq!(tooltip_text(false, None), app);
        assert_eq!(tooltip_text(true, None), format!("{app} (Gaming mode on)"));
        assert_eq!(tooltip_text(false, Some("a reminder is due soon")), format!("{app} (Keeping the PC awake: a reminder is due soon)"));
        assert_eq!(
            tooltip_text(true, Some("1 chat working")),
            format!("{app} (Gaming mode on) (Keeping the PC awake: 1 chat working)")
        );
    }
}

