import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { SystemMetrics, MediaSessionInfo, BluetoothDevice, PrivacyAccessState } from "../types";

export interface NotchRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  topRadius: number;
  bottomRadius: number;
  earSize: number;
}

export interface DesktopPoint { x: number; y: number }
export interface PlayerOption { id: number; name: string; title: string; playing: boolean; selected: boolean }
export interface AudioOutput { id: string; name: string; selected: boolean }

export type PowerStatus = Pick<SystemMetrics, "battery_percent" | "is_charging" | "has_battery">;

export interface PipAttentionSample {
  pointer: DesktopPoint;
  pointerIdleMs?: number;
  caret: DesktopPoint | null;
  origin: DesktopPoint;
}

export interface YtmLyricsPayload {
  track_name: string;
  artist_name: string;
  plain_lyrics: string;
  synced_lines: Array<{ time_sec: number; end_sec?: number | null; text: string }>;
}

export const tauriBridge = {
  getPipAttention: (includeCaret: boolean): Promise<PipAttentionSample | null> =>
    invoke<PipAttentionSample | null>("get_pip_attention", { includeCaret }),
  onAudioOutputBands: (callback: (levels: number[]) => void): Promise<UnlistenFn> =>
    listen<number[]>("audio-output-bands", (event) => callback(event.payload)),

  // Media controls
  listPlayers: (): Promise<PlayerOption[]> => invoke("list_media_players"),
  selectPlayer: (id: number): Promise<void> => invoke("select_media_player", { id }),
  listAudioOutputs: (): Promise<AudioOutput[]> => invoke("list_audio_outputs"),
  selectAudioOutput: (id: string): Promise<void> => invoke("select_audio_output", { id }),
  setAudioOutputsWatching: (active: boolean): Promise<void> =>
    invoke("set_audio_outputs_watching", { active }),
  onAudioOutputsUpdated: (callback: (outputs: AudioOutput[]) => void): Promise<UnlistenFn> =>
    listen<AudioOutput[]>("audio-outputs-updated", (event) => callback(event.payload)),
  getMediaSessionInfo: (): Promise<MediaSessionInfo | null> =>
    invoke("get_media_session_info"),

  onMediaSessionUpdated: (callback: (session: MediaSessionInfo | null) => void): Promise<UnlistenFn> => {
    return listen<MediaSessionInfo | null>("media-session-updated", (event) => {
      callback(event.payload);
    });
  },

  toggleMediaPlayPause: (sessionId?: string): Promise<void> =>
    invoke("media_toggle_play_pause", { sessionId }),

  mediaNextTrack: (sessionId?: string): Promise<void> =>
    invoke("media_next_track", { sessionId }),

  mediaPrevTrack: (sessionId?: string): Promise<void> =>
    invoke("media_prev_track", { sessionId }),

  mediaVolumeUp: async (): Promise<void> => {
    try {
      await invoke("media_volume_up");
    } catch (e) {
      console.error("mediaVolumeUp error:", e);
    }
  },

  mediaVolumeDown: async (): Promise<void> => {
    try {
      await invoke("media_volume_down");
    } catch (e) {
      console.error("mediaVolumeDown error:", e);
    }
  },

  mediaVolumeMute: async (): Promise<void> => {
    try {
      await invoke("media_volume_mute");
    } catch (e) {
      console.error("mediaVolumeMute error:", e);
    }
  },

  mediaSeek: (positionSec: number, sessionId?: string): Promise<void> =>
    invoke("media_seek", { positionSec, sessionId }),

  focusMediaApp: async (): Promise<void> => {
    try {
      await invoke("media_focus_app");
    } catch (e) {
      console.error("focusMediaApp error:", e);
    }
  },

  fetchYtmLyrics: async (title: string, artist: string): Promise<YtmLyricsPayload | null> => {
    if (!isTauri()) return null;
    try {
      return await invoke<YtmLyricsPayload | null>("fetch_ytm_lyrics", { title, artist });
    } catch {
      return null;
    }
  },

  // System metrics
  getPowerStatus: (): Promise<PowerStatus> => invoke("get_power_status"),
  onPowerStatusChanged: (callback: (status: PowerStatus) => void): Promise<UnlistenFn> =>
    listen<PowerStatus>("power-status-changed", (event) => callback(event.payload)),

  getSystemMetrics: async (): Promise<SystemMetrics> => {
    try {
      return await invoke<SystemMetrics>("get_system_metrics");
    } catch (e) {
      if (isTauri()) throw e;
      return {
        ram_percent: 45,
        total_ram_mb: 16384,
        used_ram_mb: 7372,
        cpu_percent: 12,
        battery_percent: 100,
        is_charging: true,
        has_battery: true,
        net_recv_speed_bps: 0,
        net_sent_speed_bps: 0,
        net_recv_formatted: "0 B/s",
        net_sent_formatted: "0 B/s",
        net_type: navigator.onLine ? "unknown" : "disconnected",
        gpu_percent: null,
        storage_used_gb: 220,
        storage_total_gb: 512,
      };
    }
  },

  getBluetoothDevices: (): Promise<BluetoothDevice[]> =>
    invoke<BluetoothDevice[]>("get_bluetooth_devices"),

  onBluetoothDevicesUpdated: (callback: (devices: BluetoothDevice[]) => void): Promise<UnlistenFn> =>
    listen<BluetoothDevice[]>("bluetooth-devices-updated", (event) => callback(event.payload)),

  // Microphone


  isSpeakerMuted: async (): Promise<boolean> => {
    try {
      return await invoke<boolean>("is_speaker_muted");
    } catch {
      return false;
    }
  },

  isMicrophoneMuted: async (): Promise<boolean> => {
    try {
      return await invoke<boolean>("is_microphone_muted");
    } catch {
      return false;
    }
  },

  getPrivacyAccessState: async (): Promise<PrivacyAccessState> => {
    try {
      return await invoke<PrivacyAccessState>("get_privacy_access_state");
    } catch {
      return {
        camera_active: false,
        mic_active: false,
        location_active: false,
        camera_apps: [],
        mic_apps: [],
        location_apps: [],
      };
    }
  },

  onPrivacyAccessChanged: (callback: (state: PrivacyAccessState) => void): Promise<UnlistenFn> =>
    listen<PrivacyAccessState>("privacy-access-changed", (event) => callback(event.payload)),

  setMicrophoneMuted: async (muted: boolean): Promise<boolean> => {
    try {
      await invoke("set_microphone_muted", { muted });
      return true;
    } catch (e) {
      console.error("setMicrophoneMuted error:", e);
      return false;
    }
  },

  // Dynamic notch window expansion & peek
  setNotchRegion: async (regions: NotchRegion[], scaleFactor: number): Promise<void> => {
    await invoke("set_notch_region", { regions, scaleFactor });
  },

  onNotchOutsidePointerDown: (callback: () => void): Promise<UnlistenFn> => {
    return listen("notch-outside-pointer-down", callback);
  },

  setNotchExpanded: async (expanded: boolean): Promise<void> => {
    try {
      await invoke("set_notch_expanded", { expanded });
    } catch (e) {
      console.error("setNotchExpanded error:", e);
    }
  },

  setNotchPeek: async (peek: boolean): Promise<void> => {
    try {
      await invoke("set_notch_peek", { peek });
    } catch (e) {
      console.error("setNotchPeek error:", e);
    }
  },

  setNotchHoverActive: async (hovered: boolean, peekKey?: string): Promise<void> => {
    try {
      await invoke("set_notch_hover_active", { hovered, peekKey });
    } catch (e) {
      console.error("setNotchHoverActive error:", e);
    }
  },


  openWindowsSettings: async (): Promise<void> => {
    try {
      await invoke("open_windows_settings");
    } catch (e) {
      console.error("openWindowsSettings error:", e);
    }
  },

  openSettingsWindow: async (): Promise<void> => {
    try {
      await invoke("open_settings_window");
    } catch (e) {
      console.error("openSettingsWindow error:", e);
    }
  },

  powerAction: async (action: "lock" | "sleep" | "restart" | "shutdown"): Promise<void> => {
    try {
      await invoke("power_action", { action });
    } catch (e) {
      console.error("powerAction error:", e);
    }
  },

  exitApp: async (): Promise<void> => {
    try {
      await invoke("exit_app");
    } catch (e) {
      console.error("exitApp error:", e);
      window.close();
    }
  },

  getAutoStartStatus: () => invoke<boolean>("get_auto_start_status"),
  setAutoStart: (enabled: boolean) => invoke<void>("set_auto_start", { enabled }),

  broadcastSettingChange: async (key: string, value: unknown): Promise<void> => {
    try {
      await invoke("broadcast_setting_change", { key, value });
    } catch (e) {
      console.error("broadcastSettingChange error:", e);
    }
  },

  // System event listeners (Rust → Frontend)
  onVolumeChanged: (callback: (payload: { volume_pct: number; muted: boolean }) => void): Promise<UnlistenFn> => {
    return listen<{ volume_pct: number; muted: boolean }>("volume-changed", (event) => {
      callback(event.payload);
    });
  },

  onMicStatusChanged: (callback: (payload: { muted: boolean }) => void): Promise<UnlistenFn> => {
    return listen<{ muted: boolean }>("mic-status-changed", (event) => {
      callback(event.payload);
    });
  },

  onNotchPeekChanged: (callback: (peek: boolean) => void): Promise<UnlistenFn> => {
    return listen<boolean>("notch-peek-changed", (event) => {
      callback(event.payload);
    });
  },

  onNotchHoverState: (callback: (hovered: boolean) => void): Promise<UnlistenFn> => {
    return listen<boolean>("notch-hover-state", (event) => {
      callback(event.payload);
    });
  },
};
