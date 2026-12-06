//! Lightweight Windows Camera, Microphone, and Location access monitor combining:
//! - PnP Camera device power state (DEVPKEY_Device_PowerData D0 vs D3) gated with FrameServer
//! - Live WASAPI eCapture audio sessions (IAudioSessionManager2) for microphone activity + PID
//! - CapabilityAccessManager ConsentStore keys + lfsvc CPU tick delta for short location bursts

use std::collections::{BTreeSet, HashMap, HashSet};
use crate::models::types::PrivacyAccessState;

#[cfg(target_os = "windows")]
const WEBCAM_STORE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam";
#[cfg(target_os = "windows")]
const MIC_STORE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
#[cfg(target_os = "windows")]
const LOCATION_STORE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location";

pub fn is_entry_active(start: u64, stop: u64) -> bool {
    start > 0 && stop == 0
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

pub fn should_include_entry(
    subkey: &str,
    packaged: bool,
    start: u64,
    stop: u64,
    running_exes: Option<&HashSet<String>>,
) -> bool {
    if !is_entry_active(start, stop) {
        return false;
    }
    if packaged {
        return true;
    }
    let Some(exe) = nonpackaged_exe_name(subkey) else {
        return false;
    };
    if exe == "notch.exe" {
        return false;
    }
    if let Some(exes) = running_exes {
        if !exes.is_empty() && !exes.contains(&exe) {
            return false;
        }
    }
    true
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CameraHardwarePower {
    pub has_power_managed: bool,
    pub any_d0: bool,
}

pub fn resolve_camera_active(
    reg_camera_apps: &[String],
    frameserver_running: bool,
    power: CameraHardwarePower,
) -> bool {
    if !reg_camera_apps.is_empty() {
        return true;
    }
    if !frameserver_running {
        return false;
    }
    if power.has_power_managed {
        power.any_d0
    } else {
        true
    }
}

pub fn parse_power_state_from_cm_power_data(bytes: &[u8]) -> Option<i32> {
    if bytes.len() < 8 {
        return None;
    }
    Some(i32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]))
}

pub fn merge_privacy_signals(
    reg_camera_apps: Vec<String>,
    reg_mic_apps: Vec<String>,
    reg_location_apps: Vec<String>,
    frameserver_running: bool,
    camera_power: CameraHardwarePower,
    wasapi_mic_apps: Vec<String>,
    camera_process_hints: Vec<String>,
    location_burst_active: bool,
) -> PrivacyAccessState {
    let mut cam_set: BTreeSet<String> = reg_camera_apps.into_iter().collect();
    let camera_active = resolve_camera_active(
        &cam_set.iter().cloned().collect::<Vec<_>>(),
        frameserver_running,
        camera_power,
    );
    if camera_active && cam_set.is_empty() {
        cam_set.extend(camera_process_hints);
    }

    let mut mic_set: BTreeSet<String> = reg_mic_apps.into_iter().collect();
    mic_set.extend(wasapi_mic_apps);

    let mut loc_set: BTreeSet<String> = reg_location_apps.into_iter().collect();
    let location_active = location_burst_active || !loc_set.is_empty();
    if location_active && loc_set.is_empty() {
        loc_set.insert("Windows Location".to_string());
    }

    PrivacyAccessState {
        camera_active,
        mic_active: !mic_set.is_empty(),
        location_active,
        camera_apps: cam_set.into_iter().collect(),
        mic_apps: mic_set.into_iter().collect(),
        location_apps: loc_set.into_iter().collect(),
    }
}

pub fn detect_recent_location_burst(
    seen_starts: &mut HashMap<String, u64>,
    observations: &[(String, String, u64, u64)],
    establish_baseline: bool,
) -> Vec<String> {
    let mut triggered = Vec::new();
    for (id, friendly, start, stop) in observations {
        if *start == 0 {
            continue;
        }
        let prev = seen_starts.insert(id.clone(), *start);
        if establish_baseline {
            continue;
        }
        let active_now = is_entry_active(*start, *stop);
        let advanced = prev.map_or(true, |old| *start > old);
        if active_now || advanced {
            triggered.push(friendly.clone());
        }
    }
    triggered
}

pub fn detect_service_cpu_burst(
    prev_sample: &mut Option<(u32, u64)>,
    current_pid: Option<u32>,
    current_ticks: Option<u64>,
    establish_baseline: bool,
) -> bool {
    let (Some(pid), Some(ticks)) = (current_pid, current_ticks) else {
        *prev_sample = None;
        return false;
    };
    let prev = prev_sample.replace((pid, ticks));
    if establish_baseline {
        return false;
    }
    match prev {
        Some((prev_pid, prev_ticks)) if prev_pid == pid => ticks > prev_ticks,
        Some(_) | None => true,
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use std::cell::OnceCell;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter};
    use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Devices::DeviceAndDriverInstallation::{
        CM_Get_DevNode_PropertyW, CM_Get_Device_ID_ListW, CM_Get_Device_ID_List_SizeW,
        CM_Locate_DevNodeW, CM_GETIDLIST_FILTER_CLASS, CM_GETIDLIST_FILTER_PRESENT,
        CM_LOCATE_DEVNODE_NORMAL, CR_SUCCESS,
    };
    use windows::Win32::Devices::Properties::{DEVPKEY_Device_PowerData, DEVPROPTYPE};
    use windows::Win32::Foundation::{
        CloseHandle, HANDLE, STATUS_INFO_LENGTH_MISMATCH, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows::Win32::Media::Audio::{
        eCapture, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Power::{PowerDeviceD0, PowerDeviceD3};
    use windows::Win32::System::ProcessStatus::EnumProcesses;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
        KEY_READ, REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME,
    };
    use windows::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, SC_HANDLE,
        SC_MANAGER_CONNECT, SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_RUNNING,
        SERVICE_START_PENDING, SERVICE_STATUS_PROCESS,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, OpenProcess, QueryFullProcessImageNameW, WaitForMultipleObjects,
        PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::System::WindowsProgramming::SYSTEM_PROCESS_INFORMATION;
    use windows::Wdk::System::SystemInformation::{
        NtQuerySystemInformation, SystemProcessInformation,
    };
    use winreg::enums::HKEY_CURRENT_USER as REG_HKCU;
    use winreg::RegKey;

    static LAST_STATE: OnceLock<Mutex<PrivacyAccessState>> = OnceLock::new();
    const LOCATION_BURST_HOLD: Duration = Duration::from_secs(4);
    const CAMERA_CLASS_GUID_WIDE: &[u16] = &[
        b'{' as u16, b'c' as u16, b'a' as u16, b'3' as u16, b'e' as u16, b'7' as u16, b'a' as u16,
        b'b' as u16, b'9' as u16, b'-' as u16, b'b' as u16, b'4' as u16, b'c' as u16, b'3' as u16,
        b'-' as u16, b'4' as u16, b'a' as u16, b'e' as u16, b'6' as u16, b'-' as u16, b'8' as u16,
        b'2' as u16, b'5' as u16, b'1' as u16, b'-' as u16, b'5' as u16, b'7' as u16, b'9' as u16,
        b'e' as u16, b'f' as u16, b'9' as u16, b'3' as u16, b'3' as u16, b'8' as u16, b'9' as u16,
        b'0' as u16, b'f' as u16, b'}' as u16, 0,
    ];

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

    struct OwnedScHandle(SC_HANDLE);
    impl Drop for OwnedScHandle {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe { let _ = CloseServiceHandle(self.0); }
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

    fn process_exe_name(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let _guard = OwnedHandle(handle);
        let mut path_buf = [0u16; 520];
        let mut len = path_buf.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_FORMAT(0),
                PWSTR(path_buf.as_mut_ptr()),
                &mut len,
            )
        }
        .ok()?;
        if len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&path_buf[..len as usize]);
        full.rsplit('\\').next().map(|name| name.to_ascii_lowercase())
    }

    fn collect_running_exes() -> HashSet<String> {
        let mut exes = HashSet::new();
        let mut pids = vec![0u32; 2048];
        let mut needed = 0u32;
        let ok = unsafe {
            EnumProcesses(
                pids.as_mut_ptr(),
                (pids.len() * std::mem::size_of::<u32>()) as u32,
                &mut needed,
            )
        }
        .is_ok();
        if !ok || needed == 0 {
            return exes;
        }
        let count = (needed as usize / std::mem::size_of::<u32>()).min(pids.len());
        for &pid in &pids[..count] {
            if let Some(name) = process_exe_name(pid) {
                exes.insert(name);
            }
        }
        exes
    }

    fn collect_camera_devinsts() -> Vec<u32> {
        let filter = PCWSTR(CAMERA_CLASS_GUID_WIDE.as_ptr());
        let flags = CM_GETIDLIST_FILTER_CLASS | CM_GETIDLIST_FILTER_PRESENT;
        let mut len = 0u32;
        if unsafe { CM_Get_Device_ID_List_SizeW(&mut len, filter, flags) } != CR_SUCCESS || len <= 1 {
            return Vec::new();
        }
        let mut buf = vec![0u16; len as usize];
        if unsafe { CM_Get_Device_ID_ListW(filter, &mut buf, flags) } != CR_SUCCESS {
            return Vec::new();
        }
        let mut devinsts = Vec::new();
        for slice in buf.split(|&c| c == 0) {
            if slice.is_empty() {
                continue;
            }
            let mut wide = Vec::with_capacity(slice.len() + 1);
            wide.extend_from_slice(slice);
            wide.push(0);
            let mut devinst = 0u32;
            if unsafe {
                CM_Locate_DevNodeW(&mut devinst, PCWSTR(wide.as_ptr()), CM_LOCATE_DEVNODE_NORMAL)
            } == CR_SUCCESS
            {
                devinsts.push(devinst);
            }
        }
        devinsts
    }

    fn read_camera_hardware_power(devinsts: &[u32]) -> CameraHardwarePower {
        let mut result = CameraHardwarePower::default();
        let mut buf = [0u8; 64];
        for &devinst in devinsts {
            let mut prop_type = DEVPROPTYPE(0);
            let mut size = buf.len() as u32;
            let status = unsafe {
                CM_Get_DevNode_PropertyW(
                    devinst,
                    &DEVPKEY_Device_PowerData,
                    &mut prop_type,
                    Some(buf.as_mut_ptr()),
                    &mut size,
                    0,
                )
            };
            if status != CR_SUCCESS {
                continue;
            }
            if let Some(state) = parse_power_state_from_cm_power_data(&buf[..size as usize]) {
                if state == PowerDeviceD0.0 {
                    result.has_power_managed = true;
                    result.any_d0 = true;
                } else if state == PowerDeviceD3.0 {
                    result.has_power_managed = true;
                }
            }
        }
        result
    }

    fn scan_capability_key(
        store_key: &RegKey,
        packaged: bool,
        running_exes: &OnceCell<HashSet<String>>,
        out_apps: &mut BTreeSet<String>,
        observations: &mut Vec<(String, String, u64, u64)>,
    ) {
        for subkey_name in store_key.enum_keys().flatten() {
            if packaged && subkey_name.eq_ignore_ascii_case("NonPackaged") {
                if let Ok(non_packaged) = store_key.open_subkey(&subkey_name) {
                    scan_capability_key(&non_packaged, false, running_exes, out_apps, observations);
                }
                continue;
            }
            let Ok(app_key) = store_key.open_subkey(&subkey_name) else {
                continue;
            };
            let start = app_key.get_value::<u64, _>("LastUsedTimeStart").unwrap_or(0);
            let stop = app_key.get_value::<u64, _>("LastUsedTimeStop").unwrap_or(0);
            let friendly = friendly_app_name(&subkey_name, packaged);
            if start > 0 {
                observations.push((format!("{packaged}:{subkey_name}"), friendly.clone(), start, stop));
            }
            if !is_entry_active(start, stop) {
                continue;
            }
            let exes = if packaged {
                None
            } else {
                Some(running_exes.get_or_init(collect_running_exes))
            };
            if should_include_entry(&subkey_name, packaged, start, stop, exes) {
                out_apps.insert(friendly);
            }
        }
    }

    fn read_consent_store(
        store_path: &str,
        running_exes: &OnceCell<HashSet<String>>,
    ) -> (Vec<String>, Vec<(String, String, u64, u64)>) {
        let hkcu = RegKey::predef(REG_HKCU);
        let Ok(store) = hkcu.open_subkey(store_path) else {
            return (Vec::new(), Vec::new());
        };
        let mut apps = BTreeSet::new();
        let mut observations = Vec::new();
        scan_capability_key(&store, true, running_exes, &mut apps, &mut observations);
        (apps.into_iter().collect(), observations)
    }

    fn read_wasapi_mic_apps() -> Vec<String> {
        ensure_com_initialized();
        let mut apps = BTreeSet::new();
        let self_pid = std::process::id();
        unsafe {
            let Ok(enumerator): windows::core::Result<IMMDeviceEnumerator> =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)
            else {
                return Vec::new();
            };
            let Ok(collection) = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE) else {
                return Vec::new();
            };
            let count = collection.GetCount().unwrap_or(0);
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
                    if let Some(exe) = process_exe_name(pid) {
                        if exe == "audiodg.exe" || exe == "notch.exe" {
                            continue;
                        }
                        apps.insert(friendly_app_name(&exe, false));
                    }
                }
            }
        }
        apps.into_iter().collect()
    }

    #[derive(Default)]
    struct MonitorContext {
        loc_starts: HashMap<String, u64>,
        loc_hold_until: Option<Instant>,
        loc_hold_apps: Vec<String>,
        prev_lfsvc_cpu: Option<(u32, u64)>,
        sys_info_buf: Vec<u64>,
    }

    fn query_service_process(name: &str) -> Option<SERVICE_STATUS_PROCESS> {
        let scm = unsafe { OpenSCManagerW(None, None, SC_MANAGER_CONNECT) }.ok()?;
        let _scm_guard = OwnedScHandle(scm);
        let service = unsafe { OpenServiceW(scm, &HSTRING::from(name), SERVICE_QUERY_STATUS) }.ok()?;
        let _svc_guard = OwnedScHandle(service);
        let mut buf = [0u8; std::mem::size_of::<SERVICE_STATUS_PROCESS>()];
        let mut needed = 0u32;
        if unsafe { QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, Some(&mut buf), &mut needed) }.is_err() {
            return None;
        }
        Some(unsafe { std::ptr::read_unaligned(buf.as_ptr().cast::<SERVICE_STATUS_PROCESS>()) })
    }

    fn is_service_running(name: &str) -> bool {
        query_service_process(name)
            .is_some_and(|status| matches!(status.dwCurrentState, SERVICE_RUNNING | SERVICE_START_PENDING))
    }

    fn is_camera_service_running() -> bool {
        is_service_running("FrameServer") || is_service_running("FrameServerMonitor")
    }

    pub(super) fn read_process_cpu_ticks(target_pid: u32, buf: &mut Vec<u64>) -> Option<u64> {
        if target_pid == 0 {
            return None;
        }
        const INITIAL_WORDS: usize = (768 * 1024) / 8;
        if buf.len() < INITIAL_WORDS {
            buf.resize(INITIAL_WORDS, 0);
        }

        let mut needed_bytes = 0u32;
        loop {
            let byte_cap = (buf.len() * std::mem::size_of::<u64>()) as u32;
            let status = unsafe {
                NtQuerySystemInformation(
                    SystemProcessInformation,
                    buf.as_mut_ptr().cast(),
                    byte_cap,
                    &mut needed_bytes,
                )
            };
            if status == STATUS_INFO_LENGTH_MISMATCH {
                let next_words = (needed_bytes as usize).saturating_add(65536).div_ceil(8);
                buf.resize(next_words.max(buf.len() * 2), 0);
                continue;
            }
            if status.0 < 0 {
                return None;
            }
            break;
        }

        let valid_bytes = if needed_bytes > 0 {
            (needed_bytes as usize).min(buf.len() * std::mem::size_of::<u64>())
        } else {
            buf.len() * std::mem::size_of::<u64>()
        };
        let entry_size = std::mem::size_of::<SYSTEM_PROCESS_INFORMATION>();
        let base = buf.as_ptr().cast::<u8>();
        let mut offset = 0usize;

        while offset.saturating_add(entry_size) <= valid_bytes {
            let entry = unsafe { std::ptr::read_unaligned(base.add(offset).cast::<SYSTEM_PROCESS_INFORMATION>()) };
            if (entry.UniqueProcessId.0 as usize as u32) == target_pid {
                // NT SYSTEM_PROCESS_INFORMATION stores 64-bit UserTime (0x28) and KernelTime (0x30) in Reserved1[32..48].
                let user = i64::from_le_bytes([
                    entry.Reserved1[32], entry.Reserved1[33], entry.Reserved1[34], entry.Reserved1[35],
                    entry.Reserved1[36], entry.Reserved1[37], entry.Reserved1[38], entry.Reserved1[39],
                ]);
                let kernel = i64::from_le_bytes([
                    entry.Reserved1[40], entry.Reserved1[41], entry.Reserved1[42], entry.Reserved1[43],
                    entry.Reserved1[44], entry.Reserved1[45], entry.Reserved1[46], entry.Reserved1[47],
                ]);
                return Some((user.max(0) as u64).saturating_add(kernel.max(0) as u64));
            }
            if entry.NextEntryOffset == 0 {
                break;
            }
            offset = offset.checked_add(entry.NextEntryOffset as usize)?;
        }
        None
    }

    fn read_state_with_context(
        camera_devinsts: &[u32],
        ctx: &mut MonitorContext,
        establish_baseline: bool,
    ) -> PrivacyAccessState {
        let running_exes = OnceCell::new();
        let (reg_camera_apps, _) = read_consent_store(WEBCAM_STORE, &running_exes);
        let (reg_mic_apps, _) = read_consent_store(MIC_STORE, &running_exes);
        let (mut reg_location_apps, loc_observations) = read_consent_store(LOCATION_STORE, &running_exes);

        let reg_triggered = detect_recent_location_burst(&mut ctx.loc_starts, &loc_observations, establish_baseline);
        let lfsvc_pid = query_service_process("lfsvc")
            .filter(|status| matches!(status.dwCurrentState, SERVICE_RUNNING | SERVICE_START_PENDING) && status.dwProcessId > 0)
            .map(|status| status.dwProcessId);
        let lfsvc_ticks = lfsvc_pid.and_then(|pid| read_process_cpu_ticks(pid, &mut ctx.sys_info_buf));
        let lfsvc_triggered = detect_service_cpu_burst(&mut ctx.prev_lfsvc_cpu, lfsvc_pid, lfsvc_ticks, establish_baseline);

        let now = Instant::now();
        if !reg_triggered.is_empty() || lfsvc_triggered {
            ctx.loc_hold_until = Some(now + LOCATION_BURST_HOLD);
            if !reg_triggered.is_empty() {
                ctx.loc_hold_apps = reg_triggered;
            } else if ctx.loc_hold_apps.is_empty() {
                ctx.loc_hold_apps = vec!["Windows Location".to_string()];
            }
        } else if ctx.loc_hold_until.is_some_and(|until| now >= until) {
            ctx.loc_hold_until = None;
            ctx.loc_hold_apps.clear();
        }
        let burst_active = ctx.loc_hold_until.is_some_and(|until| now < until);
        if burst_active {
            for app in ctx.loc_hold_apps.iter() {
                if app == "Windows Location" && !reg_location_apps.is_empty() {
                    continue;
                }
                if !reg_location_apps.contains(app) {
                    reg_location_apps.push(app.clone());
                }
            }
        }

        let wasapi_mic_apps = read_wasapi_mic_apps();
        let frameserver_running = is_camera_service_running();
        let camera_power = read_camera_hardware_power(camera_devinsts);
        let camera_active = resolve_camera_active(&reg_camera_apps, frameserver_running, camera_power);
        let camera_process_hints = if camera_active && reg_camera_apps.is_empty() {
            let exes = running_exes.get_or_init(collect_running_exes);
            if exes.contains("windowscamera.exe") {
                vec!["Camera".to_string()]
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };

        let state = merge_privacy_signals(
            reg_camera_apps,
            reg_mic_apps,
            reg_location_apps,
            frameserver_running,
            camera_power,
            wasapi_mic_apps,
            camera_process_hints,
            burst_active,
        );
        if let Ok(mut guard) = LAST_STATE.get_or_init(|| Mutex::new(PrivacyAccessState::default())).lock() {
            *guard = state.clone();
        }
        state
    }

    pub fn read_privacy_access_state() -> PrivacyAccessState {
        let devinsts = collect_camera_devinsts();
        let mut ctx = MonitorContext::default();
        read_state_with_context(&devinsts, &mut ctx, true)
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
            let mut camera_devinsts = collect_camera_devinsts();
            let mut last_dev_refresh = Instant::now();
            let mut ctx = MonitorContext::default();
            let mut last = read_state_with_context(&camera_devinsts, &mut ctx, true);
            let _ = app.emit("privacy-access-changed", &last);

            let Ok(cam_event_raw) = (unsafe { CreateEventW(None, false, false, None) }) else {
                return;
            };
            let _cam_event = OwnedHandle(cam_event_raw);
            let Ok(mic_event_raw) = (unsafe { CreateEventW(None, false, false, None) }) else {
                return;
            };
            let _mic_event = OwnedHandle(mic_event_raw);
            let Ok(loc_event_raw) = (unsafe { CreateEventW(None, false, false, None) }) else {
                return;
            };
            let _loc_event = OwnedHandle(loc_event_raw);

            let mut cam_key = open_notify_key(WEBCAM_STORE);
            let mut mic_key = open_notify_key(MIC_STORE);
            let mut loc_key = open_notify_key(LOCATION_STORE);
            let mut cam_armed = cam_key.as_ref().is_some_and(|key| arm_notify(key, cam_event_raw));
            let mut mic_armed = mic_key.as_ref().is_some_and(|key| arm_notify(key, mic_event_raw));
            let mut loc_armed = loc_key.as_ref().is_some_and(|key| arm_notify(key, loc_event_raw));

            loop {
                // Poll faster only while a sensor is active so stopping Camera/Mic clears promptly while keeping idle CPU minimal.
                let active_now = last.camera_active || last.mic_active || last.location_active;
                let wait_ms = if active_now { 250 } else { 900 };

                if !cam_armed && !mic_armed && !loc_armed {
                    std::thread::sleep(Duration::from_millis(wait_ms as u64));
                    cam_key = open_notify_key(WEBCAM_STORE);
                    mic_key = open_notify_key(MIC_STORE);
                    loc_key = open_notify_key(LOCATION_STORE);
                    cam_armed = cam_key.as_ref().is_some_and(|key| arm_notify(key, cam_event_raw));
                    mic_armed = mic_key.as_ref().is_some_and(|key| arm_notify(key, mic_event_raw));
                    loc_armed = loc_key.as_ref().is_some_and(|key| arm_notify(key, loc_event_raw));
                } else {
                    let mut handles = Vec::with_capacity(3);
                    let cam_idx = if cam_armed {
                        handles.push(cam_event_raw);
                        Some(0u32)
                    } else {
                        None
                    };
                    let mic_idx = if mic_armed {
                        let idx = handles.len() as u32;
                        handles.push(mic_event_raw);
                        Some(idx)
                    } else {
                        None
                    };
                    let loc_idx = if loc_armed {
                        let idx = handles.len() as u32;
                        handles.push(loc_event_raw);
                        Some(idx)
                    } else {
                        None
                    };

                    let wait = unsafe { WaitForMultipleObjects(&handles, false, wait_ms) };
                    if cam_idx.is_some_and(|idx| wait.0 == WAIT_OBJECT_0.0 + idx) {
                        cam_armed = cam_key.as_ref().is_some_and(|key| arm_notify(key, cam_event_raw));
                    } else if mic_idx.is_some_and(|idx| wait.0 == WAIT_OBJECT_0.0 + idx) {
                        mic_armed = mic_key.as_ref().is_some_and(|key| arm_notify(key, mic_event_raw));
                    } else if loc_idx.is_some_and(|idx| wait.0 == WAIT_OBJECT_0.0 + idx) {
                        loc_armed = loc_key.as_ref().is_some_and(|key| arm_notify(key, loc_event_raw));
                    } else if wait != WAIT_TIMEOUT {
                        cam_key = open_notify_key(WEBCAM_STORE);
                        mic_key = open_notify_key(MIC_STORE);
                        loc_key = open_notify_key(LOCATION_STORE);
                        cam_armed = cam_key.as_ref().is_some_and(|key| arm_notify(key, cam_event_raw));
                        mic_armed = mic_key.as_ref().is_some_and(|key| arm_notify(key, mic_event_raw));
                        loc_armed = loc_key.as_ref().is_some_and(|key| arm_notify(key, loc_event_raw));
                    }
                }

                if camera_devinsts.is_empty() || last_dev_refresh.elapsed() >= Duration::from_secs(30) {
                    camera_devinsts = collect_camera_devinsts();
                    last_dev_refresh = Instant::now();
                }

                let next = read_state_with_context(&camera_devinsts, &mut ctx, false);
                if next != last {
                    last = next.clone();
                    let _ = app.emit("privacy-access-changed", &last);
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
    fn filters_stopped_notch_and_stale_nonpackaged_entries() {
        let mut running = HashSet::new();
        running.insert("chrome.exe".to_string());

        assert!(should_include_entry(
            r"C:#Program Files#Google#Chrome#Application#chrome.exe",
            false,
            133500000000000000,
            0,
            Some(&running)
        ));
        assert!(!should_include_entry(
            r"C:#Program Files#Google#Chrome#Application#chrome.exe",
            false,
            133500000000000000,
            133500000000000001,
            Some(&running)
        ));
        assert!(!should_include_entry(
            r"C:#Users#user#Zoom.exe",
            false,
            133500000000000000,
            0,
            Some(&running)
        ));
        assert!(!should_include_entry(
            r"C:#Program Files#Notch#notch.exe",
            false,
            133500000000000000,
            0,
            None
        ));
    }

    #[test]
    fn camera_clears_immediately_when_hardware_suspends_to_d3_despite_frameserver_cooldown() {
        let d3_idle = CameraHardwarePower { has_power_managed: true, any_d0: false };
        let d0_streaming = CameraHardwarePower { has_power_managed: true, any_d0: true };
        let no_power = CameraHardwarePower { has_power_managed: false, any_d0: false };

        assert!(resolve_camera_active(&[], true, d0_streaming));
        // FrameServer stays RUNNING during cooldown after Meet turns off camera, hardware enters D3 -> false immediately.
        assert!(!resolve_camera_active(&[], true, d3_idle));
        // Desktop webcam remaining in D0 while idle is ignored when FrameServer is stopped.
        assert!(!resolve_camera_active(&[], false, d0_streaming));
        // Virtual camera with no D0/D3 power data falls back to FrameServer.
        assert!(resolve_camera_active(&[], true, no_power));
        assert_eq!(parse_power_state_from_cm_power_data(&[56, 0, 0, 0, 4, 0, 0, 0]), Some(4));
        assert_eq!(parse_power_state_from_cm_power_data(&[56, 0, 0, 0, 1, 0, 0, 0]), Some(1));
    }

    #[test]
    fn detects_short_location_bursts_only_after_baseline() {
        let mut seen = HashMap::new();
        let initial = vec![("false:edge".to_string(), "Edge".to_string(), 100, 160)];
        assert!(detect_recent_location_burst(&mut seen, &initial, true).is_empty());
        // No change on next tick -> empty.
        assert!(detect_recent_location_burst(&mut seen, &initial, false).is_empty());
        // Short burst advances Start -> detected even though Stop already ran!
        let next = vec![("false:edge".to_string(), "Edge".to_string(), 200, 260)];
        assert_eq!(detect_recent_location_burst(&mut seen, &next, false), vec!["Edge".to_string()]);
    }

    #[test]
    fn detects_lfsvc_cpu_delta_and_on_demand_start_after_baseline() {
        let mut prev = None;
        // Baseline records running PID + ticks without firing.
        assert!(!detect_service_cpu_burst(&mut prev, Some(400), Some(156_250), true));
        // No CPU advance -> stays quiet.
        assert!(!detect_service_cpu_burst(&mut prev, Some(400), Some(156_250), false));
        // Service handles a geolocation query -> CPU ticks advance -> fires once.
        assert!(detect_service_cpu_burst(&mut prev, Some(400), Some(312_500), false));
        assert!(!detect_service_cpu_burst(&mut prev, Some(400), Some(312_500), false));
        // Stopped -> clears baseline; subsequent on-demand start -> fires immediately.
        assert!(!detect_service_cpu_burst(&mut prev, None, None, false));
        assert!(detect_service_cpu_burst(&mut prev, Some(900), Some(0), false));
    }

    #[test]
    fn merges_camera_mic_and_location_signals() {
        let merged = merge_privacy_signals(
            vec![],
            vec![],
            vec![],
            true,
            CameraHardwarePower { has_power_managed: true, any_d0: true },
            vec!["Edge".to_string()],
            vec![],
            true,
        );
        assert_eq!(
            merged,
            PrivacyAccessState {
                camera_active: true,
                mic_active: true,
                location_active: true,
                camera_apps: vec![],
                mic_apps: vec!["Edge".to_string()],
                location_apps: vec!["Windows Location".to_string()],
            }
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn live_windows_service_pnp_and_wasapi_queries_execute_safely() {
        let mut buf = Vec::new();
        let pid = std::process::id();
        let ticks = imp::read_process_cpu_ticks(pid, &mut buf)
            .expect("NtQuerySystemInformation must locate current process CPU ticks");
        // Cross-check Reserved1[32..48] offsets live against Win32 GetProcessTimes on current process.
        use windows::Win32::Foundation::FILETIME;
        use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let (mut created, mut exited, mut kernel, mut user) =
            (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        unsafe { GetProcessTimes(GetCurrentProcess(), &mut created, &mut exited, &mut kernel, &mut user) }.unwrap();
        let to_u64 = |ft: FILETIME| ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
        let expected_ticks = to_u64(kernel) + to_u64(user);
        assert!(
            ticks.abs_diff(expected_ticks) <= 500_000,
            "NtQuerySystemInformation CPU ticks ({ticks}) diverged from GetProcessTimes ({expected_ticks})"
        );
        let _state = read_privacy_access_state();
    }
}
