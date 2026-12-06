export interface SystemMetrics {
  ram_percent: number;
  total_ram_mb: number;
  used_ram_mb: number;
  cpu_percent: number;
  battery_percent: number;
  is_charging: boolean;
  has_battery: boolean;
  net_recv_speed_bps: number;
  net_sent_speed_bps: number;
  net_recv_formatted: string;
  net_sent_formatted: string;
  net_type: string;
  gpu_percent?: number | null;
  storage_used_gb?: number;
  storage_total_gb?: number;
  uptime_seconds?: number;
}

export interface MediaSessionInfo {
  session_id?: string;
  title: string;
  artist: string;
  album_title?: string;
  is_playing: boolean;
  duration_sec: number;
  current_sec: number;
  album_art_base64?: string;
  fallback_art_base64?: string;
  position_ms?: number | null;
  duration_ms?: number | null;
  can_toggle_play_pause?: boolean;
  playback_state_known?: boolean;
  can_seek?: boolean;
  playback_rate?: number;
  sampled_at_ms?: number;
}

export interface TrackColorTheme {
  waveColor: string;
  waveGradient: string;
  waveGradientTop: string;
  waveGradientBottom: string;
  glowColor: string;
}

export interface BluetoothDevice {
  id: string;
  name: string;
  connected: boolean;
  battery_percent?: number | null;
  device_type?: "audio" | "peripheral" | "phone" | "other" | string;
}

export interface PrivacyAccessState {
  camera_active: boolean;
  mic_active: boolean;
  location_active: boolean;
  camera_apps: string[];
  mic_apps: string[];
  location_apps: string[];
}

