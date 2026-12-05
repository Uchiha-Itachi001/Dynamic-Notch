use crate::services::{startup, system_events};

#[tauri::command]
pub async fn is_speaker_muted() -> bool {
    tauri::async_runtime::spawn_blocking(system_events::is_speaker_muted).await.unwrap_or(false)
}

#[tauri::command]
pub async fn set_microphone_muted(muted: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || system_events::set_microphone_muted(muted))
        .await.map_err(|err| err.to_string())?
}

#[tauri::command(async)]
pub fn get_auto_start_status() -> Result<bool, String> {
    startup::is_auto_start_enabled()
}

#[tauri::command(async)]
pub fn set_auto_start(enabled: bool) -> Result<(), String> {
    if enabled {
        startup::enable_auto_start()
    } else {
        startup::disable_auto_start()
    }
}
