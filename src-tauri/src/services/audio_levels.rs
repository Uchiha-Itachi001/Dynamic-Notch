use std::{
    collections::VecDeque,
    f32::consts::TAU,
    ptr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use windows::Win32::{
    Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEXTENSIBLE,
        Endpoints::IAudioEndpointVolume,
    },
    System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED},
};

const WINDOW: usize = 2048;
const BANDS: [(f32, f32); 6] = [
    (35., 110.), (110., 260.), (260., 640.), (640., 1600.), (1600., 4200.), (4200., 12000.),
];

struct FftTables {
    hann: [f32; WINDOW],
    twiddles: Vec<(f32, f32)>,
}

static FFT_TABLES: OnceLock<FftTables> = OnceLock::new();
static AUDIO_ACTIVE: AtomicBool = AtomicBool::new(false);
static AUDIO_GATE: OnceLock<(Mutex<()>, Condvar)> = OnceLock::new();

fn gate() -> &'static (Mutex<()>, Condvar) {
    AUDIO_GATE.get_or_init(|| (Mutex::new(()), Condvar::new()))
}

#[tauri::command]
pub fn set_equalizer_active(active: bool) {
    let prev = AUDIO_ACTIVE.swap(active, Ordering::Relaxed);
    if prev != active {
        wake_capture_worker();
    }
}

pub fn wake_capture_worker() {
    let (lock, cvar) = gate();
    let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    cvar.notify_one();
}

fn should_capture() -> bool {
    AUDIO_ACTIVE.load(Ordering::Relaxed) && !super::window_manager::is_fullscreen_suppressed()
}

fn fft_tables() -> &'static FftTables {
    FFT_TABLES.get_or_init(|| {
        let hann = std::array::from_fn(|i| 0.5 - 0.5 * (TAU * i as f32 / (WINDOW - 1) as f32).cos());
        let mut twiddles = Vec::with_capacity(WINDOW - 1);
        let mut size = 2;
        while size <= WINDOW {
            let half = size / 2;
            for k in 0..half {
                twiddles.push((-TAU * k as f32 / size as f32).sin_cos());
            }
            size *= 2;
        }
        FftTables { hann, twiddles }
    })
}

fn spectrum(samples: &VecDeque<[f32; 2]>, rate: f32, stereo: bool) -> [f32; 6] {
    let tables = fft_tables();
    let mut bins = [(0_f32, 0_f32); WINDOW];
    let shift = usize::BITS - WINDOW.ilog2();
    let mut has_signal = false;
    for (i, &[left, right]) in samples.iter().rev().take(WINDOW).enumerate() {
        let index = i.reverse_bits() >> shift;
        let real = left * tables.hann[i];
        let imaginary = if stereo { right * tables.hann[i] } else { 0. };
        bins[index] = (real, imaginary);
        has_signal |= real != 0. || imaginary != 0.;
    }
    if !has_signal { return [0.; 6]; }

    let mut offset = 0;
    let mut size = 2;
    while size <= WINDOW {
        let half = size / 2;
        for k in 0..half {
            let (sin, cos) = tables.twiddles[offset + k];
            for start in (0..WINDOW).step_by(size) {
                let (ar, ai) = bins[start + k];
                let (br, bi) = bins[start + k + half];
                let re = br * cos - bi * sin;
                let im = br * sin + bi * cos;
                bins[start + k] = (ar + re, ai + im);
                bins[start + k + half] = (ar - re, ai - im);
            }
        }
        offset += half;
        size *= 2;
    }

    BANDS.map(|(low, high)| {
        let first = (low * WINDOW as f32 / rate).ceil() as usize;
        let end = ((high * WINDOW as f32 / rate).ceil() as usize).min(WINDOW / 2);
        let peak = (first..end).map(|i| {
            let (re, im) = bins[i];
            if stereo {
                // The conjugate bin separates the two real channels of this one FFT.
                let (mirror_re, mirror_im) = bins[(WINDOW - i) % WINDOW];
                let left_re = (re + mirror_re) * 0.5;
                let left_im = (im - mirror_im) * 0.5;
                let right_re = (im + mirror_im) * 0.5;
                let right_im = (mirror_re - re) * 0.5;
                (left_re * left_re + left_im * left_im).max(right_re * right_re + right_im * right_im)
            } else {
                re * re + im * im
            }
        }).fold(0_f32, f32::max).sqrt() * (4. / WINDOW as f32);
        if peak < 0.0008 { 0. } else { (peak * 4.).sqrt().min(1.) }
    })
}

unsafe fn watch(app: &AppHandle, enumerator: &IMMDeviceEnumerator, device: IMMDevice) -> windows::core::Result<()> {
    let volume: IAudioEndpointVolume = device.Activate(CLSCTX_INPROC_SERVER, None)?;
    let client: IAudioClient = device.Activate(CLSCTX_INPROC_SERVER, None)?;
    let format = client.GetMixFormat()?;
    let rate = (*format).nSamplesPerSec as f32;
    let stride = (*format).nBlockAlign as usize;
    let channels = (*format).nChannels as usize;
    let bits = (*format).wBitsPerSample;
    let tag = if (*format).wFormatTag == 0xfffe && (*format).cbSize >= 22 {
        ptr::addr_of!((*format.cast::<WAVEFORMATEXTENSIBLE>()).SubFormat).read_unaligned().data1
    } else {
        (*format).wFormatTag as u32
    };
    let initialized = client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 0, 0, format, None);
    CoTaskMemFree(Some(format.cast()));
    initialized?;
    let capture: IAudioCaptureClient = client.GetService()?;
    client.Start()?;

    let mut samples = VecDeque::with_capacity(WINDOW);
    let mut previous = [0.; 6];
    let device_id = endpoint_id(&device)?;
    let mut check_device = Instant::now() + Duration::from_secs(1);
    loop {
        if !should_capture() {
            let _ = client.Stop();
            return Ok(());
        }
        if Instant::now() >= check_device {
            // Compare immutable endpoint IDs; enumeration may return a new COM object.
            let current = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
            if endpoint_id(&current)? != device_id {
                return Ok(());
            }
            check_device = Instant::now() + Duration::from_secs(1);
        }
        let mut packet_size = capture.GetNextPacketSize()?;
        let audible = packet_size > 0 && !volume.GetMute()?.as_bool() && volume.GetMasterVolumeLevelScalar()? > 0.;
        while packet_size > 0 {
            let (mut data, mut frames, mut flags) = (ptr::null_mut(), 0, 0);
            capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
            if frames == 0 {
                capture.ReleaseBuffer(0)?;
                break;
            }
            if !audible {
                capture.ReleaseBuffer(frames)?;
                packet_size = capture.GetNextPacketSize()?;
                continue;
            }
            let silent = data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            // Use the first two channels without cancelling opposite stereo phases.
            for frame in frames.saturating_sub(WINDOW as u32)..frames {
                let channel = |index: usize| {
                    let offset = index * (bits as usize / 8);
                    if silent || offset + bits as usize / 8 > stride { return 0.; }
                    let p = data.add(frame as usize * stride + offset);
                    let value = match (tag, bits) {
                        (3, 32) => p.cast::<f32>().read_unaligned(),
                        (1, 16) => p.cast::<i16>().read_unaligned() as f32 / 32768.,
                        (1, 24) => (i32::from_le_bytes([0, *p, *p.add(1), *p.add(2)]) as f32) / 2147483648.,
                        (1, 32) => p.cast::<i32>().read_unaligned() as f32 / 2147483648.,
                        _ => 0.,
                    };
                    if value.is_finite() { value.clamp(-1., 1.) } else { 0. }
                };
                if samples.len() == WINDOW { samples.pop_front(); }
                samples.push_back([channel(0), channel(usize::from(channels > 1))]);
            }
            capture.ReleaseBuffer(frames)?;
            packet_size = capture.GetNextPacketSize()?;
        }
        let bands = if !audible {
            samples.clear();
            [0.; 6]
        } else {
            spectrum(&samples, rate, channels > 1)
        };
        if bands != previous || bands != [0.; 6] {
            let _ = app.emit_to("main", "audio-output-bands", bands);
            previous = bands;
        }
        thread::sleep(Duration::from_millis(30));
    }
}

pub(super) unsafe fn endpoint_id(device: &IMMDevice) -> windows::core::Result<String> {
    let id = device.GetId()?;
    let value = id.to_string();
    CoTaskMemFree(Some(id.0.cast()));
    Ok(value?)
}

pub fn start(app: AppHandle) {
    thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() { return; }
        loop {
            {
                let (lock, cvar) = gate();
                let guard = lock.lock().unwrap_or_else(|p| p.into_inner());
                drop(cvar.wait_while(guard, |_| !should_capture()).unwrap_or_else(|p| p.into_inner()));
            }
            let result = (|| -> windows::core::Result<()> {
                let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
                let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
                watch(&app, &enumerator, device)
            })();
            let _ = app.emit_to("main", "audio-output-bands", [0_f32; 6]);
            if result.is_err() && should_capture() {
                thread::sleep(Duration::from_secs(1));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_fft_matches_the_peak_of_each_channel() {
        for rate in [44_100., 48_000., 96_000.] {
            let samples: VecDeque<_> = (0..WINDOW).map(|i| {
                let time = i as f32 / rate;
                let tone = |hz: f32| (TAU * hz * time).sin();
                [0.13 * tone(90.) + 0.24 * tone(1160.) - 0.15 * tone(3060.),
                    0.2 * tone(220.) - 0.31 * tone(1160.) + 0.18 * tone(6200.)]
            }).collect();
            let right: VecDeque<_> = samples.iter().map(|&[_, right]| [right, 0.]).collect();
            let left_bands = spectrum(&samples, rate, false);
            let right_bands = spectrum(&right, rate, false);
            let stereo_bands = spectrum(&samples, rate, true);
            for i in 0..BANDS.len() {
                assert!((stereo_bands[i] - left_bands[i].max(right_bands[i])).abs() < 1e-5);
            }
        }
        assert_eq!(spectrum(&VecDeque::from(vec![[0.; 2]; WINDOW]), 48_000., true), [0.; 6]);
    }
}
