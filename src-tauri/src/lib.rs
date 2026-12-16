mod commands;
mod models;
mod services;

use tauri::Manager;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use windows::core::HSTRING;
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows::Win32::System::Threading::{CreateMutexExW, SYNCHRONIZATION_SYNCHRONIZE};

fn acquire_session_mutex(name: &HSTRING) -> windows::core::Result<Option<OwnedHandle>> {
    unsafe {
        let handle = CreateMutexExW(None, name, 0, SYNCHRONIZATION_SYNCHRONIZE.0)?;
        let already_running = GetLastError() == ERROR_ALREADY_EXISTS;
        let handle = OwnedHandle::from_raw_handle(handle.0);
        Ok((!already_running).then_some(handle))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Each interactive Windows session needs its own overlay.
    let _instance = match acquire_session_mutex(&HSTRING::from(r"Local\Notch_SingleInstance_Mutex")) {
        Ok(Some(instance)) => instance,
        Ok(None) => return,
        Err(error) => {
            eprintln!("[notch] Could not acquire the session mutex: {error}");
            return;
        }
    };

    // Initialize the WebView2 compositor with a transparent surface.
    std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "0");

    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::shortcuts::listen_shortcut_drop,
            commands::shortcuts::stop_shortcut_drop,
            commands::shortcuts::shortcut_file,
            commands::shortcuts::shortcut_drag,
            commands::shortcuts::shortcut_pick_folder,
            commands::clipboard::clipboard_snapshot,
            commands::clipboard::clipboard_image,
            commands::clipboard::clipboard_copy_image,
            commands::clipboard::clipboard_copy_files,
            commands::file_tools::hub_archive,
            commands::images::hub_image,
            commands::share::hub_share,
            commands::shortcuts::shortcut_thumbnail,
            commands::shortcuts::shortcut_preview,
            commands::storage::load_notch_data,
            commands::storage::clear_notch_data,
            commands::storage::update_notch_data,
            commands::media::media_toggle_play_pause,
            commands::media::media_next_track,
            commands::media::media_prev_track,
            commands::media::media_volume_up,
            commands::media::media_volume_down,
            commands::media::media_volume_mute,
            commands::media::media_seek,
            commands::media::media_focus_app,
            commands::media::get_media_session_info,
            commands::media::list_media_players,
            commands::media::select_media_player,
            services::audio_outputs::list_audio_outputs,
            services::audio_outputs::select_audio_output,
            services::audio_outputs::set_audio_outputs_watching,
            commands::media::fetch_ytm_lyrics,
            commands::metrics::get_system_metrics,
            commands::metrics::get_power_status,
            commands::bluetooth::get_bluetooth_devices,
            commands::system::is_speaker_muted,
            commands::system::is_microphone_muted,
            commands::system::get_privacy_access_state,
            commands::system::set_microphone_muted,
            commands::system::get_auto_start_status,
            commands::system::set_auto_start,
            commands::window::set_notch_expanded,
            commands::window::set_notch_region,
            commands::window::set_notch_peek,
            commands::window::set_notch_hover_active,
            commands::window::open_windows_settings,
            commands::window::power_action,
            commands::window::exit_app,
            commands::window::open_settings_window,
            commands::window::broadcast_setting_change,
            services::audio_levels::set_equalizer_active,
            services::pip_attention::get_pip_attention,
        ])
        .on_window_event(|window, event| {
            if window.label() == "settings" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            #[cfg(not(dev))]
            tauri::async_runtime::spawn_blocking(|| {
                if let Err(error) = services::startup::reconcile_auto_start() {
                    eprintln!("[notch] Could not configure auto-start: {error}");
                }
            });
            if let Err(e) = services::tray::setup_tray(app) {
                eprintln!("[notch] Could not setup system tray icon: {e}");
            }

            let window = app.get_webview_window("main").unwrap();

            let mon_res = window.primary_monitor();
            let cur_res = window.current_monitor();
            let app_mon_res = app.primary_monitor();

            let monitor_opt = mon_res
                .ok()
                .flatten()
                .or_else(|| cur_res.ok().flatten())
                .or_else(|| app_mon_res.ok().flatten());

            let (pos_x, pos_y, width, height, scale_factor) = if let Some(monitor) = monitor_opt {
                let size = monitor.size();
                let pos = monitor.position();
                (
                    pos.x,
                    pos.y,
                    size.width as i32,
                    size.height as i32,
                    monitor.scale_factor(),
                )
            } else {
                unsafe {
                    use windows::Win32::UI::WindowsAndMessaging::{
                        GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
                    };
                    let w = GetSystemMetrics(SM_CXSCREEN);
                    let h = GetSystemMetrics(SM_CYSCREEN);
                    let sf = window.scale_factor().unwrap_or(1.0);
                    (0, 0, w, h, sf)
                }
            };

            if let Ok(hwnd) = window.hwnd() {
                let win32_hwnd = windows::Win32::Foundation::HWND(hwnd.0 as _);
                services::window_manager::init_window(
                    win32_hwnd,
                    app.handle().clone(),
                    pos_x,
                    pos_y,
                    width,
                    height,
                    scale_factor,
                );
            }

            services::window_manager::start_hover_watcher(app.handle().clone());
            services::media_host::start_watcher(app.handle().clone());
            services::audio_levels::start(app.handle().clone());
            services::audio_outputs::start(app.handle().clone());
            services::bluetooth::start(app.handle().clone());
            services::system_events::start(app.handle().clone());
            services::fullscreen::start(app.handle().clone());
            services::privacy::start(app.handle().clone());

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Notch");

    app.run(|_app_handle, _event| {});
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_launches_share_the_session_until_the_first_exits() {
        let name = HSTRING::from(format!(r"Local\Notch_Test_{}", std::process::id()));
        let first = acquire_session_mutex(&name).unwrap().unwrap();
        assert!(acquire_session_mutex(&name).unwrap().is_none());
        drop(first);
        assert!(acquire_session_mutex(&name).unwrap().is_some());
    }
}
