//! Windows privacy indicators backed by current consent records and active WASAPI capture sessions.

use std::collections::{BTreeSet, HashMap};
use crate::models::types::PrivacyAccessState;

#[cfg(target_os = "windows")]
const WEBCAM_STORE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam";
#[cfg(target_os = "windows")]
const MIC_STORE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
#[cfg(target_os = "windows")]
const LOCATION_STORE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location";

pub fn is_entry_active(start: u64, stop: u64) -> bool {
    start > stop
}

pub fn nonpackaged_exe_name(subkey: &str) -> Option<String> {
    let segment = subkey.rsplit(['#', '\\', '/']).next()?.trim();
    let lower = segment.to_ascii_lowercase();
    lower.ends_with(".exe").then_some(lower)
}

fn titlecase_token(raw: &str) -> String {
    let mut parts = Vec::new();
    for word in raw.split(['-', '_', '.', ' ']).filter(|part| !part.is_empty()) {
        let mut chars = word.chars();
        if let Some(first) = chars.next() {
            let mut formatted: String = first.to_uppercase().collect();
            formatted.push_str(chars.as_str());
            parts.push(formatted);
        }
    }
    if parts.is_empty() {
        raw.to_string()
    } else {
        parts.join(" ")
    }
}

pub fn friendly_app_name(subkey: &str, packaged: bool) -> String {
    if !packaged {
        let exe = nonpackaged_exe_name(subkey).unwrap_or_else(|| subkey.to_ascii_lowercase());
        let stem = exe.strip_suffix(".exe").unwrap_or(&exe);
        return match stem {
            "chrome" => "Chrome".to_string(),
            "msedge" => "Edge".to_string(),
            "firefox" => "Firefox".to_string(),
            "brave" => "Brave".to_string(),
            "opera" => "Opera".to_string(),
            "vivaldi" => "Vivaldi".to_string(),
            "arc" => "Arc".to_string(),
            "discord" => "Discord".to_string(),
            "zoom" => "Zoom".to_string(),
            "teams" | "ms-teams" => "Teams".to_string(),
            "slack" => "Slack".to_string(),
            "obs64" | "obs32" | "obs" => "OBS Studio".to_string(),
            "code" => "VS Code".to_string(),
            "webex" | "ciscocollabhost" => "Webex".to_string(),
            "whatsapp" => "WhatsApp".to_string(),
            "telegram" => "Telegram".to_string(),
            "skype" => "Skype".to_string(),
            "nvidia broadcast" => "NVIDIA Broadcast".to_string(),
            "audacity" => "Audacity".to_string(),
            "vlc" => "VLC".to_string(),
            "windowscamera" => "Camera".to_string(),
            "soundrecorder" | "voicerecorder" => "Sound Recorder".to_string(),
            "explorer" => "Windows Explorer".to_string(),
            _ => titlecase_token(stem),
        };
    }

    let pkg = subkey.split('_').next().unwrap_or(subkey);
    let lower = pkg.to_ascii_lowercase();
    if lower.contains("windowscamera") {
        return "Camera".to_string();
    }
    if lower.contains("msteams") || lower.ends_with(".teams") {
        return "Teams".to_string();
    }
    if lower.contains("soundrecorder") || lower.contains("voicerecorder") {
        return "Sound Recorder".to_string();
    }
    if lower.contains("bingweather") || lower.ends_with(".weather") {
        return "Weather".to_string();
    }
    if lower.contains("windowsmaps") {
        return "Maps".to_string();
    }
    if lower.contains("webexperience") {
        return "Widgets".to_string();
    }
    if lower.contains("whatsapp") {
        return "WhatsApp".to_string();
    }
    if lower.contains("skype") {
        return "Skype".to_string();
    }
    if lower.contains("xboxgamingoverlay") {
        return "Xbox Game Bar".to_string();
    }
    let tail = pkg.rsplit('.').next().unwrap_or(pkg);
    titlecase_token(tail)
}

fn should_include_entry(
    subkey: &str,
    packaged: bool,
    start: u64,
    stop: u64,
    running_apps: &HashMap<String, u64>,
) -> bool {
    if !is_entry_active(start, stop) {
        return false;
    }
    if !packaged && nonpackaged_exe_name(subkey).is_none_or(|exe| exe == "notch.exe") {
        return false;
    }
    let identity = subkey.replace('#', "\\").to_lowercase();
    running_apps.get(&identity).is_some_and(|created| *created <= start)
}

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use crate::services::privacy_signals;
    use std::cell::OnceCell;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter};
    use windows::core::{Interface, HSTRING, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows::Win32::Media::Audio::{
        eCapture, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::ProcessStatus::EnumProcesses;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
        KEY_READ, REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, WaitForMultipleObjects,
        PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use winreg::enums::HKEY_CURRENT_USER as REG_HKCU;
    use winreg::RegKey;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetPackageFamilyName(process: HANDLE, length: *mut u32, name: PWSTR) -> i32;
    }

    static LAST_STATE: OnceLock<Mutex<Option<PrivacyAccessState>>> = OnceLock::new();

    struct OwnedHandle(HANDLE);
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe { let _ = CloseHandle(self.0); }
            }
        }
    }

    struct OwnedRegKey(HKEY);
    impl Drop for OwnedRegKey {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe { let _ = RegCloseKey(self.0); }
            }
        }
    }

    struct ComApartment(bool);
    impl Drop for ComApartment {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn ensure_com_initialized() {
        thread_local! {
            static APARTMENT: ComApartment = unsafe {
                ComApartment(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok())
            };
        }
        APARTMENT.with(|_| ());
    }

    fn process_image_path(handle: HANDLE) -> Option<String> {
        let mut path_buf = [0u16; 1024];
        let mut len = path_buf.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_FORMAT(0),
                PWSTR(path_buf.as_mut_ptr()),
                &mut len,
            )
        }.ok()?;
        (len > 0).then(|| String::from_utf16_lossy(&path_buf[..len as usize]))
    }

    fn collect_running_apps() -> HashMap<String, u64> {
        let mut apps = HashMap::<String, u64>::new();
        let mut pids = vec![0u32; 1024];
        loop {
            let capacity = (pids.len() * std::mem::size_of::<u32>()) as u32;
            let mut returned = 0;
            if unsafe { EnumProcesses(pids.as_mut_ptr(), capacity, &mut returned) }.is_err() {
                return apps;
            }
            if returned < capacity {
                pids.truncate(returned as usize / std::mem::size_of::<u32>());
                break;
            }
            pids.resize(pids.len() * 2, 0);
        }

        for pid in pids {
            let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else { continue };
            let _process = OwnedHandle(handle);
            let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
            if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }.is_err() {
                continue;
            }
            let created = ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64;
            let path = process_image_path(handle);
            let mut family = [0u16; 128];
            let mut family_len = family.len() as u32;
            let family_result = unsafe { GetPackageFamilyName(handle, &mut family_len, PWSTR(family.as_mut_ptr())) };
            let package = (family_result == 0 && (1..=family.len()).contains(&(family_len as usize)))
                .then(|| String::from_utf16_lossy(&family[..family_len as usize - 1]));
            for identity in path.into_iter().chain(package) {
                apps.entry(identity.to_lowercase())
                    .and_modify(|old| *old = (*old).min(created))
                    .or_insert(created);
            }
        }
        apps
    }

    struct ConsentEntry {
        subkey: String,
        packaged: bool,
        start: u64,
        stop: u64,
    }

    fn scan_capability_key(
        store_key: &RegKey,
        packaged: bool,
        entries: &mut Vec<ConsentEntry>,
    ) {
        for subkey_name in store_key.enum_keys().flatten() {
            let Ok(app_key) = store_key.open_subkey(&subkey_name) else { continue };
            if packaged && subkey_name.eq_ignore_ascii_case("NonPackaged") {
                scan_capability_key(&app_key, false, entries);
                continue;
            }
            let (Ok(start), Ok(stop)) = (
                app_key.get_value::<u64, _>("LastUsedTimeStart"),
                app_key.get_value::<u64, _>("LastUsedTimeStop"),
            ) else { continue };
            if is_entry_active(start, stop) {
                entries.push(ConsentEntry { subkey: subkey_name, packaged, start, stop });
            }
        }
    }

    type ConsentRecords = [OnceCell<Vec<ConsentEntry>>; 3];
    const STORES: [&str; 3] = [WEBCAM_STORE, MIC_STORE, LOCATION_STORE];

    fn consent_apps(records: &ConsentRecords, index: usize, running_apps: &OnceCell<HashMap<String, u64>>) -> Vec<String> {
        let entries = records[index].get_or_init(|| {
            let mut entries = Vec::new();
            if let Ok(store) = RegKey::predef(REG_HKCU).open_subkey(STORES[index]) {
                scan_capability_key(&store, true, &mut entries);
            }
            entries
        });
        entries.iter().filter(|entry| {
            should_include_entry(&entry.subkey, entry.packaged, entry.start, entry.stop, running_apps.get_or_init(collect_running_apps))
        }).map(|entry| friendly_app_name(&entry.subkey, entry.packaged))
            .collect::<BTreeSet<_>>().into_iter().collect()
    }

    fn read_wasapi_mic_apps(enumerator: &mut Option<IMMDeviceEnumerator>) -> Option<Vec<String>> {
        ensure_com_initialized();
        let mut apps = BTreeSet::new();
        let self_pid = std::process::id();
        unsafe {
            if enumerator.is_none() {
                *enumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER).ok();
            }
            let collection = match enumerator.as_ref()?.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE) {
                Ok(collection) => collection,
                Err(_) => {
                    *enumerator = None;
                    return None;
                }
            };
            let count = collection.GetCount().ok()?;
            for i in 0..count {
                let Ok(device) = collection.Item(i) else { continue };
                let Ok(manager): windows::core::Result<IAudioSessionManager2> =
                    device.Activate(CLSCTX_INPROC_SERVER, None)
                else {
                    continue;
                };
                let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
                let session_count = sessions.GetCount().unwrap_or(0);
                for j in 0..session_count {
                    let Ok(control) = sessions.GetSession(j) else { continue };
                    if control.GetState() != Ok(AudioSessionStateActive) {
                        continue;
                    }
                    let Ok(control2) = control.cast::<IAudioSessionControl2>() else { continue };
                    let Ok(pid) = control2.GetProcessId() else { continue };
                    if pid == 0 || pid == self_pid {
                        continue;
                    }
                    let app = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok().and_then(|handle| {
                        let _process = OwnedHandle(handle);
                        process_image_path(handle)
                    });
                    match app.as_deref().and_then(nonpackaged_exe_name).as_deref() {
                        Some("audiodg.exe" | "notch.exe") => continue,
                        Some(exe) => apps.insert(friendly_app_name(exe, false)),
                        None => apps.insert("Unknown app".to_string()),
                    };
                }
            }
        }
        Some(apps.into_iter().collect())
    }

    fn read_current_privacy(records: &ConsentRecords, enumerator: &mut Option<IMMDeviceEnumerator>) -> PrivacyAccessState {
        let running_apps = OnceCell::new();
        let camera_apps = consent_apps(records, 0, &running_apps);
        let mic_apps = read_wasapi_mic_apps(enumerator).unwrap_or_else(|| consent_apps(records, 1, &running_apps));
        let location_apps = consent_apps(records, 2, &running_apps);
        PrivacyAccessState {
            camera_active: !camera_apps.is_empty() || privacy_signals::camera_streaming(),
            mic_active: !mic_apps.is_empty(),
            location_active: !location_apps.is_empty() || privacy_signals::location_in_use(),
            camera_apps,
            mic_apps,
            location_apps,
        }
    }

    pub fn read_privacy_access_state() -> PrivacyAccessState {
        LAST_STATE.get().and_then(|state| state.lock().ok()?.clone())
            .unwrap_or_else(|| read_current_privacy(&ConsentRecords::default(), &mut None))
    }

    fn publish_state(app: &AppHandle, state: &PrivacyAccessState) {
        if let Ok(mut latest) = LAST_STATE.get_or_init(|| Mutex::new(None)).lock() {
            *latest = Some(state.clone());
        }
        let _ = app.emit("privacy-access-changed", state);
    }

    fn open_notify_key(path: &str) -> Option<OwnedRegKey> {
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(path),
                None,
                KEY_READ | KEY_NOTIFY,
                &mut hkey,
            )
        };
        if status.is_ok() {
            Some(OwnedRegKey(hkey))
        } else {
            None
        }
    }

    fn arm_notify(key: &OwnedRegKey, event: HANDLE) -> bool {
        unsafe {
            RegNotifyChangeKeyValue(
                key.0,
                true,
                REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
                Some(event),
                true,
            )
        }
        .is_ok()
    }

    #[cfg(not(test))]
    pub fn start(app: AppHandle) {
        std::thread::spawn(move || {
            ensure_com_initialized();
            let _location_notifications = privacy_signals::LocationSubscription::start();
            let events = STORES.map(|_| unsafe { CreateEventW(None, false, false, None) }.ok().map(OwnedHandle));
            let mut keys: [Option<OwnedRegKey>; 3] = Default::default();
            let mut records = ConsentRecords::default();
            let mut enumerator = None;
            let mut last = None;
            let mut last_rescan = Instant::now();
            loop {
                // Reconcile transient read failures even when no registry notification follows.
                if last_rescan.elapsed() >= Duration::from_secs(30) {
                    records = ConsentRecords::default();
                    last_rescan = Instant::now();
                }
                let mut handles = [HANDLE::default(); 3];
                let mut indices = [0; 3];
                let mut count = 0;
                for i in 0..STORES.len() {
                    if keys[i].is_none() {
                        records[i].take();
                        if let Some(event) = &events[i] {
                            keys[i] = open_notify_key(STORES[i]).filter(|key| arm_notify(key, event.0));
                        }
                    }
                    if let (Some(_), Some(event)) = (&keys[i], &events[i]) {
                        indices[count] = i;
                        handles[count] = event.0;
                        count += 1;
                    }
                }

                let next = read_current_privacy(&records, &mut enumerator);
                let active = next.camera_active || next.mic_active || next.location_active;
                let wait_ms = if active { 250 } else { 900 };
                if last.as_ref() != Some(&next) {
                    publish_state(&app, &next);
                    last = Some(next);
                }

                if count == 0 {
                    std::thread::sleep(Duration::from_millis(wait_ms as u64));
                    continue;
                }

                let wait = unsafe { WaitForMultipleObjects(&handles[..count], false, wait_ms) };
                if wait == WAIT_TIMEOUT {
                    continue;
                }
                if let Some(&index) = indices[..count].get(wait.0.wrapping_sub(WAIT_OBJECT_0.0) as usize) {
                    // Reopen and arm before reading so a concurrent update cannot be missed.
                    keys[index] = None;
                } else {
                    keys = Default::default();
                    std::thread::sleep(Duration::from_millis(wait_ms as u64));
                }
            }
        });
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::*;
    use tauri::AppHandle;

    pub fn read_privacy_access_state() -> PrivacyAccessState {
        PrivacyAccessState::default()
    }

    #[cfg(not(test))]
    pub fn start(_app: AppHandle) {}
}

pub use imp::read_privacy_access_state;
#[cfg(not(test))]
pub use imp::start;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_packaged_and_desktop_app_names_cleanly() {
        assert_eq!(
            friendly_app_name(r"C:#Program Files#Google#Chrome#Application#chrome.exe", false),
            "Chrome"
        );
        assert_eq!(
            friendly_app_name(r"C:#Users#user#AppData#Local#Discord#app-1.0#Discord.exe", false),
            "Discord"
        );
        assert_eq!(
            friendly_app_name("Microsoft.WindowsCamera_8wekyb3d8bbwe", true),
            "Camera"
        );
        assert_eq!(
            friendly_app_name("Microsoft.BingWeather_8wekyb3d8bbwe", true),
            "Weather"
        );
        assert_eq!(
            friendly_app_name("MSTeams_8wekyb3d8bbwe", true),
            "Teams"
        );
        assert_eq!(
            friendly_app_name(r"C:#Tools#my-video_app.exe", false),
            "My Video App"
        );
    }

    #[test]
    fn consent_records_require_an_active_session_in_the_current_process_lifetime() {
        const START: u64 = 133500000000000000;
        let running = HashMap::from([
            (r"c:\apps\chrome.exe".to_string(), START - 10),
            (r"c:\apps\notch.exe".to_string(), START - 10),
            ("microsoft.windowscamera_8wekyb3d8bbwe".to_string(), START - 20),
            ("microsoft.bingweather_8wekyb3d8bbwe".to_string(), START + 10),
        ]);

        assert!(should_include_entry(r"C:#Apps#Chrome.exe", false, START, 0, &running));
        assert!(should_include_entry(r"C:#Apps#Chrome.exe", false, START, START - 1, &running));
        assert!(!should_include_entry(r"C:#Apps#Chrome.exe", false, START, START + 1, &running));
        assert!(!should_include_entry(r"C:#Other#Chrome.exe", false, START, 0, &running));
        assert!(!should_include_entry(r"C:#Apps#Notch.exe", false, START, 0, &running));
        assert!(should_include_entry("Microsoft.WindowsCamera_8wekyb3d8bbwe", true, START, 0, &running));
        assert!(!should_include_entry("Microsoft.BingWeather_8wekyb3d8bbwe", true, START, 0, &running));
        assert!(!should_include_entry("Microsoft.WindowsMaps_8wekyb3d8bbwe", true, START, 0, &running));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn live_windows_privacy_queries_execute_safely() {
        let state = read_privacy_access_state();
        assert!(state.camera_active || state.camera_apps.is_empty());
        assert_eq!(state.mic_active, !state.mic_apps.is_empty());
        assert!(state.location_active || state.location_apps.is_empty());
    }
}
