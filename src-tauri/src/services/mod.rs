pub mod bluetooth;
pub mod media_host;
mod playback_stack;
pub mod ytm_lyrics;
mod vlc;
pub mod audio_levels;
pub mod audio_outputs;
pub mod pip_attention;
pub mod system_metrics;
pub mod system_events;
pub mod startup;
pub mod window_manager;
pub mod notch_geometry;
pub mod fullscreen;
pub mod performance;
pub mod tray;
pub mod privacy;
#[cfg(target_os = "windows")]
mod privacy_signals;
