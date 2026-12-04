use crate::models::types::SystemMetrics;
use crate::services::system_metrics;

#[tauri::command]
pub async fn get_system_metrics() -> Result<SystemMetrics, String> {
    tauri::async_runtime::spawn_blocking(system_metrics::get_system_metrics)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_power_status() -> system_metrics::PowerStatus {
    system_metrics::get_power_status()
}
