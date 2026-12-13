use crate::models::types::MediaSessionInfo;
use crate::services::{media_host, ytm_lyrics};

#[tauri::command(async)]
pub fn list_media_players() -> Result<Vec<media_host::PlayerOption>, String> {
    media_host::list_players()
}

#[tauri::command(async)]
pub fn select_media_player(id: u64) -> Result<(), String> {
    media_host::select_player(id)
}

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
pub async fn media_focus_app() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(media_host::focus_media_app)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_media_session_info() -> Option<MediaSessionInfo> {
    media_host::cached_media_session()
}

#[tauri::command]
pub async fn fetch_ytm_lyrics(
    title: String,
    artist: String,
) -> Result<Option<ytm_lyrics::YtmLyricsResult>, String> {
    tauri::async_runtime::spawn_blocking(move || ytm_lyrics::fetch_ytm_lyrics(&title, &artist))
        .await
        .map_err(|error| error.to_string())?
}
