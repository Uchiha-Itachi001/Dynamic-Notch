use crate::models::types::MediaSessionInfo;
use crate::services::media_host;

#[tauri::command(async)]
pub fn media_toggle_play_pause(session_id: Option<String>) -> Result<(), String> {
    media_host::toggle_play_pause(session_id.as_deref())
}

#[tauri::command(async)]
pub fn media_next_track(session_id: Option<String>) -> Result<(), String> {
    media_host::next_track(session_id.as_deref())
}

#[tauri::command(async)]
pub fn media_prev_track(session_id: Option<String>) -> Result<(), String> {
    media_host::prev_track(session_id.as_deref())
}

#[tauri::command]
pub fn media_volume_up() {
    media_host::volume_up();
}

#[tauri::command]
pub fn media_volume_down() {
    media_host::volume_down();
}

#[tauri::command]
pub fn media_volume_mute() {
    media_host::volume_mute();
}

#[tauri::command(async)]
pub fn media_seek(position_sec: f64, session_id: Option<String>) -> Result<(), String> {
    media_host::seek_media(position_sec, session_id.as_deref())
}

#[tauri::command]
pub fn media_focus_app() {
    media_host::focus_media_app();
}

#[tauri::command(async)]
pub fn get_media_session_info() -> Option<MediaSessionInfo> {
    media_host::get_current_media_session()
}
