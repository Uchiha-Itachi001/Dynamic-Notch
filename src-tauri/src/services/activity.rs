//! Read-only Windows activity detectors for features that do not offer a
//! desktop event stream. The service never controls another application.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};

#[derive(Clone, serde::Serialize)]
struct DownloadPayload {
    active: bool,
    filename: String,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    speed_bps: u64,
    paused: bool,
}

#[derive(Clone)]
struct DownloadSample {
    path: PathBuf,
    filename: String,
    size: u64,
    modified: SystemTime,
}

fn downloads_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|profile| PathBuf::from(profile).join("Downloads"))
}

fn is_partial_download(path: &Path) -> bool {
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("").to_ascii_lowercase();
    [".crdownload", ".part", ".partial", ".download", ".downloading"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
}

fn display_name(path: &Path) -> String {
    let raw = path.file_name().and_then(|name| name.to_str()).unwrap_or("Download");
    for suffix in [".crdownload", ".partial", ".downloading", ".download", ".part"] {
        if let Some(name) = raw.strip_suffix(suffix) {
            return name.to_string();
        }
    }
    raw.to_string()
}

fn newest_partial_download() -> Option<DownloadSample> {
    let directory = downloads_dir()?;
    let mut newest: Option<DownloadSample> = None;

    for entry in fs::read_dir(directory).ok()?.flatten() {
        let path = entry.path();
        if !is_partial_download(&path) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else { continue };
        if !metadata.is_file() { continue; }
        let sample = DownloadSample {
            filename: display_name(&path),
            path,
            size: metadata.len(),
            modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        };
        if newest.as_ref().map(|existing| sample.modified > existing.modified).unwrap_or(true) {
            newest = Some(sample);
        }
    }
    newest
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
        use windows::Win32::Storage::FileSystem::{
            FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification,
            FILE_NOTIFY_CHANGE_FILE_NAME,
        };
        use windows::Win32::System::Threading::WaitForSingleObject;

        struct DirWatch(HANDLE);
        impl Drop for DirWatch {
            fn drop(&mut self) {
                unsafe { let _ = FindCloseChangeNotification(self.0); }
            }
        }

        let open_watch = || downloads_dir().and_then(|dir| {
            let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
            // Idle detection only needs creation and renames. Active downloads already sample size.
            unsafe { FindFirstChangeNotificationW(PCWSTR(wide.as_ptr()), false, FILE_NOTIFY_CHANGE_FILE_NAME).ok() }
                .map(DirWatch)
        });

        let mut dir_watch = open_watch();
        let mut prior_sizes: HashMap<PathBuf, (u64, Instant)> = HashMap::new();
        let mut last_download_path: Option<PathBuf> = None;

        loop {
            let now = Instant::now();

            if let Some(sample) = newest_partial_download() {
                // Keep only recent samples when multiple partial files take turns being newest.
                prior_sizes.retain(|_, (_, at)| now.duration_since(*at) < Duration::from_secs(5));
                let (previous_size, previous_at) = prior_sizes
                    .get(&sample.path)
                    .copied()
                    .unwrap_or((sample.size, now));
                let elapsed = now.duration_since(previous_at).as_secs_f64().max(0.001);
                let speed_bps = sample.size.saturating_sub(previous_size) as f64 / elapsed;
                let paused = sample.size == previous_size && previous_at != now;
                prior_sizes.insert(sample.path.clone(), (sample.size, now));
                last_download_path = Some(sample.path);
                let _ = app.emit("download-updated", DownloadPayload {
                    active: true,
                    filename: sample.filename,
                    downloaded_bytes: sample.size,
                    total_bytes: None,
                    speed_bps: speed_bps.round() as u64,
                    paused,
                });
                std::thread::sleep(Duration::from_millis(600));
            } else {
                if last_download_path.take().is_some() {
                    prior_sizes.clear();
                    let _ = app.emit("download-updated", DownloadPayload {
                        active: false,
                        filename: String::new(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        speed_bps: 0,
                        paused: false,
                    });
                }
                if let Some(ref watch) = dir_watch {
                    let status = unsafe { WaitForSingleObject(watch.0, 60_000) };
                    if status == WAIT_OBJECT_0 {
                        if unsafe { FindNextChangeNotification(watch.0).is_err() } {
                            dir_watch = open_watch();
                        }
                    } else {
                        // Periodically rebind in case Downloads was moved or recreated.
                        dir_watch = open_watch();
                    }
                } else {
                    std::thread::sleep(Duration::from_millis(3000));
                    dir_watch = open_watch();
                }
            }
        }
    });
}
