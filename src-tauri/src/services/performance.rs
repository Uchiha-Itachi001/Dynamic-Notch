use std::{
    collections::HashMap,
    sync::{atomic::{AtomicBool, Ordering}, Mutex, OnceLock},
    time::{Duration, Instant},
};
use windows::{core::{w, PCWSTR}, Win32::System::Performance::*};

// PDH needs two collections on the same query to calculate a utilization rate.
struct GpuQuery(PDH_HQUERY, PDH_HCOUNTER);
// PDH query handles are process-wide. The mutex serializes collection and reads.
unsafe impl Send for GpuQuery {}

pub fn gpu_load() -> Option<u8> {
    static LAST_SAMPLE: Mutex<Option<(Instant, Option<u8>)>> = Mutex::new(None);
    static SAMPLING: AtomicBool = AtomicBool::new(false);
    let cached = *LAST_SAMPLE.lock().ok()?;

    // A stalled driver must not hold the rest of the dashboard telemetry.
    if cached.is_none_or(|(at, _)| at.elapsed() >= Duration::from_secs(1))
        && !SAMPLING.swap(true, Ordering::AcqRel)
    {
        tauri::async_runtime::spawn_blocking(|| {
            let sample = sample_gpu_load();
            if let Ok(mut cached) = LAST_SAMPLE.lock() {
                *cached = Some((Instant::now(), sample));
            }
            SAMPLING.store(false, Ordering::Release);
        });
    }

    cached.filter(|(at, _)| at.elapsed() < Duration::from_secs(6)).and_then(|(_, value)| value)
}

fn sample_gpu_load() -> Option<u8> {
    static QUERY: OnceLock<Option<Mutex<GpuQuery>>> = OnceLock::new();
    unsafe {
        let query = QUERY.get_or_init(|| {
            let mut query = PDH_HQUERY::default();
            let mut counter = PDH_HCOUNTER::default();
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 { return None; }
            if PdhAddEnglishCounterW(query, w!(r"\GPU Engine(*)\Utilization Percentage"), 0, &mut counter) != 0 {
                PdhCloseQuery(query);
                return None;
            }
            Some(Mutex::new(GpuQuery(query, counter)))
        }).as_ref()?.lock().ok()?;
        if PdhCollectQueryData(query.0) != 0 { return None; }
        let (mut size, mut count) = (0, 0);
        PdhGetFormattedCounterArrayW(query.1, PDH_FMT_DOUBLE, &mut size, &mut count, None);
        if size == 0 { return None; }
        let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
        let items = buffer.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if PdhGetFormattedCounterArrayW(query.1, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items)) != 0 { return None; }
        let mut engines = HashMap::<String, f64>::new();
        for item in std::slice::from_raw_parts(items, count as usize) {
            if item.FmtValue.CStatus > 1 { continue; }
            let Ok(name) = item.szName.to_string() else { continue; };
            if let Some((_, engine)) = name.split_once("_luid_") {
                *engines.entry(engine.to_owned()).or_default() += item.FmtValue.Anonymous.doubleValue;
            }
        }
        engines.into_values().reduce(f64::max).map(|v| v.round().clamp(0.0, 100.0) as u8)
    }
}
