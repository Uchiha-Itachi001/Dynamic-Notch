use crate::services::window_manager;

#[tauri::command]
pub fn set_notch_region(regions: Vec<crate::services::notch_geometry::NotchRegion>, scale_factor: f64) -> Result<(), String> {
    window_manager::set_regions(regions, scale_factor)
}

#[tauri::command]
pub fn set_notch_expanded(expanded: bool) {
    window_manager::set_expanded(expanded);
}

#[tauri::command]
pub fn set_notch_peek(peek: bool) {
    window_manager::set_peek(peek);
}

#[tauri::command]
pub fn set_notch_hover_active(app: tauri::AppHandle, hovered: bool, peek_key: Option<String>) {
    window_manager::set_hover_active(app, hovered, peek_key.unwrap_or_else(|| "Shift".to_string()));
}

#[link(name = "user32")]
extern "system" {
    fn LockWorkStation() -> windows::core::BOOL;
}

#[tauri::command]
pub fn open_windows_settings() {
    unsafe {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        // Preferred native mechanism: launch ms-settings: protocol directly
        let res = ShellExecuteW(
            None,
            windows::core::w!("open"),
            windows::core::w!("ms-settings:"),
            None,
            None,
            SW_SHOWNORMAL,
        );

        // Fallback to Win+I key simulation only if ShellExecute fails
        if (res.0 as isize) <= 32 {
            use windows::Win32::UI::Input::KeyboardAndMouse::{
                keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
            };
            keybd_event(0x5B, 0, KEYBD_EVENT_FLAGS(0), 0);
            keybd_event(0x49 /* 'I' */, 0, KEYBD_EVENT_FLAGS(0), 0);
            keybd_event(0x49, 0, KEYEVENTF_KEYUP, 0);
            keybd_event(0x5B, 0, KEYEVENTF_KEYUP, 0);
        }
    }
}

#[tauri::command]
pub fn power_action(action: String) -> Result<(), String> {
    match action.trim().to_lowercase().as_str() {
        "lock" => {
            // Direct native API call — no rundll32.exe process spawning
            unsafe {
                let success = LockWorkStation();
                if !success.as_bool() {
                    return Err("LockWorkStation failed".to_string());
                }
            }
            Ok(())
        }
        _ => Err("Invalid or unsupported power action".to_string()),
    }
}

#[tauri::command]
pub fn exit_app(app_handle: tauri::AppHandle) {
    app_handle.exit(0);
}

#[tauri::command]
pub async fn open_settings_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    // Run creation off WebView2's WebMessageReceived thread so WebView2 initializes cleanly.
    tauri::async_runtime::spawn_blocking(move || {
        window_manager::open_settings_window_blocking(&app_handle)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn broadcast_setting_change(
    app_handle: tauri::AppHandle,
    key: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let valid = match key.as_str() {
        "expandOnHover" => value.is_boolean(),
        "peekKey" => matches!(value.as_str(), Some("Shift" | "Control")),
        "mediaBgMode" => matches!(value.as_str(), Some("cover" | "tint" | "plain")),
        "displayStyle" => matches!(value.as_str(), Some("notch" | "island")),
        "islandTheme" => matches!(value.as_str(), Some("ios" | "oneui")),
        "appearance" => {
            matches!(value["position"].as_str(), Some("left" | "center" | "right"))
                && matches!(value["size"].as_u64(), Some(90..=125))
                && matches!(value["opacity"].as_u64(), Some(65..=100))
                && matches!(value["corners"].as_u64(), Some(35..=100))
        }
        "companionDelay" => matches!(value.as_u64(), Some(0 | 15 | 30 | 60 | 120 | 300)),
        _ => false,
    };
    if !valid {
        return Err("Unsupported or malformed setting update.".to_string());
    }

    use tauri::Emitter;
    app_handle.emit("notch-settings-updated", serde_json::json!({
        "key": key,
        "value": value
    })).map_err(|error| error.to_string())
}
