use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SystemMetrics {
    pub ram_percent: u8,
    pub total_ram_mb: u64,
    pub used_ram_mb: u64,
    pub cpu_percent: u8,
    pub battery_percent: u8,
    pub is_charging: bool,
    pub has_battery: bool,
    pub net_recv_speed_bps: u64,
    pub net_sent_speed_bps: u64,
    pub net_recv_formatted: String,
    pub net_sent_formatted: String,
    pub net_type: String,
    #[serde(default)]
    pub gpu_percent: Option<u8>,
    #[serde(default)]
    pub storage_used_gb: u32,
    #[serde(default)]
    pub storage_total_gb: u32,
    #[serde(default)]
    pub uptime_seconds: u64,
}

// Several native snapshots may reference the same artwork. Share its bytes while
// keeping the same string shape on the frontend IPC boundary.
#[derive(Debug, Clone)]
pub struct MediaArtwork(Arc<String>);

impl From<String> for MediaArtwork {
    fn from(value: String) -> Self {
        Self(Arc::new(value))
    }
}

impl PartialEq for MediaArtwork {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.0 == other.0
    }
}

impl Serialize for MediaArtwork {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0.as_str())
    }
}

impl<'de> Deserialize<'de> for MediaArtwork {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Self::from)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSessionInfo {
    pub session_id: String,
    pub title: String,
    pub artist: String,
    pub album_title: Option<String>,
    pub is_playing: bool,
    pub playback_state_known: bool,
    pub can_toggle_play_pause: bool,
    pub can_seek: bool,
    pub playback_rate: f64,
    pub sampled_at_ms: u64,
    pub duration_sec: u64,
    pub current_sec: u64,
    pub album_art_base64: Option<MediaArtwork>,
    #[serde(default)]
    pub fallback_art_base64: Option<MediaArtwork>,
    #[serde(default)]
    pub position_ms: Option<u64>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BluetoothDevice {
    pub id: String,
    pub name: String,
    pub connected: bool,
    pub battery_percent: Option<u8>,
    pub device_type: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PrivacyAccessState {
    pub camera_active: bool,
    pub mic_active: bool,
    pub location_active: bool,
    pub camera_apps: Vec<String>,
    pub mic_apps: Vec<String>,
    pub location_apps: Vec<String>,
}

