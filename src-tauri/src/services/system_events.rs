/// System Events Service
/// Polls Windows audio volume, mic mute state, and emits Tauri events.
/// Runs in a background thread every 300ms and only emits events on change.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

static REBIND_AUDIO: AtomicBool = AtomicBool::new(false);

pub fn request_rebind() {
    REBIND_AUDIO.store(true, Ordering::Release);
}

#[derive(Clone, serde::Serialize)]
pub struct VolumeChangedPayload {
    pub volume_pct: u8,   // 0-100
    pub muted: bool,
}

#[derive(Clone, serde::Serialize)]
pub struct MicStatusPayload {
    pub muted: bool,
}

#[cfg(target_os = "windows")]
fn open_endpoint_volume(
    enumerator: &windows::Win32::Media::Audio::IMMDeviceEnumerator,
    flow: windows::Win32::Media::Audio::EDataFlow,
) -> Option<windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume> {
    use windows::Win32::Media::Audio::eConsole;
    use windows::Win32::System::Com::CLSCTX_INPROC_SERVER;

    unsafe {
        let device = enumerator.GetDefaultAudioEndpoint(flow, eConsole).ok()?;
        device.Activate(CLSCTX_INPROC_SERVER, None).ok()
    }
}

#[cfg(target_os = "windows")]
fn read_speaker_volume(
    endpoint: &windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume,
) -> Option<(u8, bool)> {
    unsafe {
        let scalar = endpoint.GetMasterVolumeLevelScalar().ok()?;
        let muted = endpoint.GetMute().ok()?.as_bool();
        let pct = (scalar * 100.0).round().clamp(0.0, 100.0) as u8;
        Some((pct, muted))
    }
}

#[cfg(target_os = "windows")]
fn read_mic_muted(
    endpoint: &windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume,
) -> Option<bool> {
    unsafe { endpoint.GetMute().ok().map(|b| b.as_bool()) }
}

#[cfg(target_os = "windows")]
fn with_default_endpoint_volume<T>(
    flow: windows::Win32::Media::Audio::EDataFlow,
    action: impl FnOnce(&windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume) -> Result<T, String>,
) -> Result<T, String> {
    use windows::Win32::Media::Audio::{
        eConsole, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };

    struct AudioApartment;
    impl Drop for AudioApartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    unsafe {
        let _apartment = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok().then(|| AudioApartment);
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(
            &MMDeviceEnumerator,
            None,
            CLSCTX_INPROC_SERVER,
        ).map_err(|_| "Windows could not open audio controls.".to_string())?;
        let device = enumerator.GetDefaultAudioEndpoint(flow, eConsole)
            .map_err(|_| "No default audio device is available.".to_string())?;
        let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_INPROC_SERVER, None)
            .map_err(|_| "Windows could not access audio endpoint.".to_string())?;
        action(&endpoint)
    }
}

#[cfg(target_os = "windows")]
pub fn is_speaker_muted() -> bool {
    with_default_endpoint_volume(windows::Win32::Media::Audio::eRender, |endpoint| {
        Ok(read_speaker_volume(endpoint).map(|(_, muted)| muted).unwrap_or(false))
    }).unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
pub fn is_speaker_muted() -> bool {
    false
}

#[cfg(target_os = "windows")]
pub fn is_microphone_muted() -> bool {
    with_default_endpoint_volume(windows::Win32::Media::Audio::eCapture, |endpoint| {
        Ok(read_mic_muted(endpoint).unwrap_or(false))
    }).unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
pub fn is_microphone_muted() -> bool {
    false
}

/// Sets the default capture endpoint's mute state without shelling out. The
/// IPC surface is boolean-only, avoiding device names or command strings.
#[cfg(target_os = "windows")]
pub fn set_microphone_muted(muted: bool) -> Result<(), String> {
    with_default_endpoint_volume(windows::Win32::Media::Audio::eCapture, |endpoint| {
        unsafe {
            endpoint.SetMute(muted, std::ptr::null())
                .map_err(|_| "Windows could not change microphone mute.".to_string())
        }
    })
}

#[cfg(not(target_os = "windows"))]
pub fn set_microphone_muted(_muted: bool) -> Result<(), String> {
    Err("Microphone controls are only available on Windows.".to_string())
}

pub fn start(app: AppHandle) {
    let last_vol = Arc::new(AtomicU8::new(255)); // sentinel: uninitialized
    let last_muted = Arc::new(AtomicU8::new(255)); // sentinel: uninitialized
    let last_mic_muted = Arc::new(AtomicU8::new(255)); // sentinel: uninitialized

    std::thread::spawn(move || {
        #[cfg(target_os = "windows")]
        use windows::Win32::{
            Media::Audio::{eCapture, eRender, IMMDeviceEnumerator, MMDeviceEnumerator},
            System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED},
        };
        #[cfg(target_os = "windows")]
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        #[cfg(target_os = "windows")]
        let mut enumerator: Option<IMMDeviceEnumerator> = None;
        #[cfg(target_os = "windows")]
        let mut speaker_ep: Option<windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume> = None;
        #[cfg(target_os = "windows")]
        let mut mic_ep: Option<windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume> = None;
        #[cfg(target_os = "windows")]
        let mut ticks_since_rebind: u8 = 10;

        loop {
            std::thread::sleep(std::time::Duration::from_millis(500));

            #[cfg(target_os = "windows")]
            {
                // Windows Audio can become available after sign-in or restart during the session.
                if ticks_since_rebind >= 10
                    || (REBIND_AUDIO.load(Ordering::Acquire) && REBIND_AUDIO.swap(false, Ordering::AcqRel))
                {
                    enumerator = unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER) }.ok();
                    speaker_ep = enumerator.as_ref().and_then(|e| open_endpoint_volume(e, eRender));
                    mic_ep = enumerator.as_ref().and_then(|e| open_endpoint_volume(e, eCapture));
                    ticks_since_rebind = 0;
                }
                ticks_since_rebind += 1;
                let Some(ref enum_ref) = enumerator else { continue };

                let speaker_val = speaker_ep.as_ref().and_then(read_speaker_volume).or_else(|| {
                    speaker_ep = open_endpoint_volume(enum_ref, eRender);
                    speaker_ep.as_ref().and_then(read_speaker_volume)
                });
                if let Some((pct, muted)) = speaker_val {
                    let prev_vol = last_vol.load(Ordering::Relaxed);
                    let prev_muted = last_muted.load(Ordering::Relaxed);

                    if prev_vol == 255 {
                        last_vol.store(pct, Ordering::Relaxed);
                        last_muted.store(u8::from(muted), Ordering::Relaxed);
                    } else if prev_vol != pct || prev_muted != u8::from(muted) {
                        last_vol.store(pct, Ordering::Relaxed);
                        last_muted.store(u8::from(muted), Ordering::Relaxed);

                        let _ = app.emit("volume-changed", VolumeChangedPayload {
                            volume_pct: pct,
                            muted,
                        });
                    }
                }

                let mic_val = mic_ep.as_ref().and_then(read_mic_muted).or_else(|| {
                    mic_ep = open_endpoint_volume(enum_ref, eCapture);
                    mic_ep.as_ref().and_then(read_mic_muted)
                });
                if let Some(mic_muted) = mic_val {
                    let prev = last_mic_muted.load(Ordering::Relaxed);
                    if prev == 255 {
                        last_mic_muted.store(u8::from(mic_muted), Ordering::Relaxed);
                    } else if prev != u8::from(mic_muted) {
                        last_mic_muted.store(u8::from(mic_muted), Ordering::Relaxed);
                        let _ = app.emit("mic-status-changed", MicStatusPayload { muted: mic_muted });
                    }
                }
            }
        }
    });
}
