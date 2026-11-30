//! Live output peaks for the media waveform. No audio is recorded or retained.
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::Win32::Media::Audio::{
    eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    Endpoints::{IAudioEndpointVolume, IAudioMeterInformation},
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};

pub fn start(app: AppHandle) {
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
        let mut output: Option<(IAudioMeterInformation, IAudioEndpointVolume)> = None;
        let mut refresh_at = Instant::now();
        let mut previous = -1.0_f32;
        loop {
            if Instant::now() >= refresh_at {
                // Re-resolve the default device, including headphone/Bluetooth switches.
                output = (|| -> windows::core::Result<_> {
                    let enumerator: IMMDeviceEnumerator =
                        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
                    let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
                    Ok((device.Activate(CLSCTX_INPROC_SERVER, None)?,
                        device.Activate(CLSCTX_INPROC_SERVER, None)?))
                })().ok();
                refresh_at = Instant::now() + Duration::from_secs(1);
            }

            let reading = output.as_ref().and_then(|(meter, volume)| {
                let muted = volume.GetMute().ok()?.as_bool();
                let gain = volume.GetMasterVolumeLevelScalar().ok()?;
                let peak = meter.GetPeakValue().ok()?;
                Some(if muted || gain <= 0.0 { 0.0 } else { peak })
            });
            if reading.is_none() {
                output = None;
            }
            let peak = reading.filter(|value| value.is_finite()).unwrap_or(0.0).clamp(0.0, 1.0);
            // Send live samples even at a steady non-zero level, but leave silence idle.
            if peak > 0.0 || previous != peak {
                let _ = app.emit_to("main", "audio-output-level", peak);
                previous = peak;
            }
            std::thread::sleep(Duration::from_millis(33));
        }
    });
}
