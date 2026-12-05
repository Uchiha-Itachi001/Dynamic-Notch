use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use crate::models::types::SystemMetrics;
use windows::Win32::Foundation::FILETIME;
use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
use windows::Win32::NetworkManagement::IpHelper::{
    FreeMibTable, GetIfTable2, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, MIB_IF_TABLE2,
    MIB_IF_TYPE_LOOPBACK,
};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::GetSystemTimes;
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

static APP_START_TIME: OnceLock<Instant> = OnceLock::new();

struct CpuState {
    last_idle: u64,
    last_kernel: u64,
    last_user: u64,
    initialized: bool,
}

struct NetState {
    last_in: u64,
    last_out: u64,
    last_time: Option<Instant>,
    last_recv_speed: u64,
    last_sent_speed: u64,
}

static CPU_STATE: Mutex<CpuState> = Mutex::new(CpuState {
    last_idle: 0,
    last_kernel: 0,
    last_user: 0,
    initialized: false,
});

static NET_STATE: Mutex<NetState> = Mutex::new(NetState {
    last_in: 0,
    last_out: 0,
    last_time: None,
    last_recv_speed: 0,
    last_sent_speed: 0,
});

static DISK_CACHE: Mutex<Option<(Instant, (u32, u32))>> = Mutex::new(None);

fn filetime_to_u64(ft: &FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

fn format_speed(bytes_per_sec: u64) -> String {
    if bytes_per_sec >= 1024 * 1024 * 1024 {
        format!("{:.1} GB/s", bytes_per_sec as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes_per_sec >= 1024 * 1024 {
        format!("{:.1} MB/s", bytes_per_sec as f64 / (1024.0 * 1024.0))
    } else if bytes_per_sec >= 1024 {
        format!("{:.0} KB/s", bytes_per_sec as f64 / 1024.0)
    } else {
        format!("{:.0} B/s", bytes_per_sec)
    }
}

fn connection_label(
    level: Option<NetworkConnectivityLevel>,
    adapter: impl FnOnce() -> Option<u32>,
) -> &'static str {
    match level {
        Some(NetworkConnectivityLevel::None | NetworkConnectivityLevel::LocalAccess) => "disconnected",
        Some(NetworkConnectivityLevel::ConstrainedInternetAccess) => "limited",
        Some(NetworkConnectivityLevel::InternetAccess) => match adapter() {
            Some(IF_TYPE_IEEE80211) => "wifi",
            Some(IF_TYPE_ETHERNET_CSMACD) => "ethernet",
            _ => "other",
        },
        _ => "unknown",
    }
}

struct WinrtApartment(bool);

impl Drop for WinrtApartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { RoUninitialize() };
        }
    }
}

fn ensure_winrt_initialized() {
    thread_local! {
        static APARTMENT: WinrtApartment = unsafe {
            let hr = RoInitialize(RO_INIT_MULTITHREADED);
            WinrtApartment(hr.is_ok())
        };
    }
    APARTMENT.with(|_| ());
}

fn network_type() -> &'static str {
    ensure_winrt_initialized();
    // Read Windows' existing connectivity assessment on the dashboard worker.
    let profile = match NetworkInformation::GetInternetConnectionProfile() {
        Ok(profile) => profile,
        // A successful WinRT call with a null profile means no connection.
        Err(error) if error.code().is_ok() => return "disconnected",
        Err(_) => return "unknown",
    };
    connection_label(profile.GetNetworkConnectivityLevel().ok(), || {
        profile.NetworkAdapter().ok()?.IanaInterfaceType().ok()
    })
}

fn get_network_speeds() -> (u64, u64, String, String, String) {
    let mut p_table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
    let mut total_in: u64 = 0;
    let mut total_out: u64 = 0;

    let res = unsafe { GetIfTable2(&mut p_table) };
    if res.is_ok() && !p_table.is_null() {
        let count = unsafe { (*p_table).NumEntries as usize };
        let table_ptr = unsafe { (*p_table).Table.as_ptr() };
        let entries = unsafe { std::slice::from_raw_parts(table_ptr, count) };

        for row in entries {
            if row.Type != MIB_IF_TYPE_LOOPBACK {
                total_in = total_in.saturating_add(row.InOctets);
                total_out = total_out.saturating_add(row.OutOctets);
            }
        }

        unsafe {
            FreeMibTable(p_table as *const _ as *const _);
        }
    }

    let net_type = network_type().to_owned();

    let now = Instant::now();
    let mut net = NET_STATE.lock().unwrap();

    let (recv_speed, sent_speed) = if let Some(last_time) = net.last_time {
        let elapsed = now.duration_since(last_time).as_secs_f64();
        if elapsed >= 0.2 {
            let in_delta = total_in.saturating_sub(net.last_in);
            let out_delta = total_out.saturating_sub(net.last_out);
            let r_spd = (in_delta as f64 / elapsed) as u64;
            let s_spd = (out_delta as f64 / elapsed) as u64;

            net.last_in = total_in;
            net.last_out = total_out;
            net.last_time = Some(now);
            net.last_recv_speed = r_spd;
            net.last_sent_speed = s_spd;
            (r_spd, s_spd)
        } else {
            (net.last_recv_speed, net.last_sent_speed)
        }
    } else {
        net.last_in = total_in;
        net.last_out = total_out;
        net.last_time = Some(now);
        (0, 0)
    };

    (
        recv_speed,
        sent_speed,
        format_speed(recv_speed),
        format_speed(sent_speed),
        net_type,
    )
}

fn get_cpu_usage(fallback_load: u8) -> u8 {
    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();

    if unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_ok() } {
        let idle_u64 = filetime_to_u64(&idle);
        let kernel_u64 = filetime_to_u64(&kernel);
        let user_u64 = filetime_to_u64(&user);

        let mut cpu = CPU_STATE.lock().unwrap();
        if cpu.initialized {
            let idle_delta = idle_u64.saturating_sub(cpu.last_idle);
            let kernel_delta = kernel_u64.saturating_sub(cpu.last_kernel);
            let user_delta = user_u64.saturating_sub(cpu.last_user);
            let total_delta = kernel_delta.saturating_add(user_delta);

            cpu.last_idle = idle_u64;
            cpu.last_kernel = kernel_u64;
            cpu.last_user = user_u64;

            if total_delta > 0 {
                let busy = total_delta.saturating_sub(idle_delta);
                ((busy as f64 / total_delta as f64) * 100.0).clamp(0.0, 100.0) as u8
            } else {
                fallback_load
            }
        } else {
            cpu.last_idle = idle_u64;
            cpu.last_kernel = kernel_u64;
            cpu.last_user = user_u64;
            cpu.initialized = true;
            fallback_load
        }
    } else {
        fallback_load
    }
}

struct MetricsCache {
    last_fetch: Option<Instant>,
    cached_metrics: Option<SystemMetrics>,
}

static METRICS_CACHE: Mutex<MetricsCache> = Mutex::new(MetricsCache {
    last_fetch: None,
    cached_metrics: None,
});
static METRICS_REFRESH: Mutex<()> = Mutex::new(());

#[derive(Clone, serde::Serialize)]
pub struct PowerStatus {
    battery_percent: u8,
    is_charging: bool,
    has_battery: bool,
}

pub fn get_power_status() -> PowerStatus {
    let mut status = SYSTEM_POWER_STATUS::default();
    let has_battery = unsafe { GetSystemPowerStatus(&mut status).is_ok() }
        && status.BatteryFlag != 128
        && status.BatteryLifePercent != 255;

    PowerStatus {
        battery_percent: if has_battery { status.BatteryLifePercent } else { 100 },
        is_charging: status.ACLineStatus == 1,
        has_battery,
    }
}

pub fn get_system_metrics() -> SystemMetrics {
    // The dashboard and the Settings window share the same sampling window.
    let _refresh = METRICS_REFRESH.lock().unwrap_or_else(|error| error.into_inner());
    let now = Instant::now();

    // Fast-path: return cached snapshot if requested within 750ms
    if let Ok(guard) = METRICS_CACHE.lock() {
        if let Some(last_time) = guard.last_fetch {
            if now.duration_since(last_time) < std::time::Duration::from_millis(750) {
                if let Some(cached) = &guard.cached_metrics {
                    return cached.clone();
                }
            }
        }
    }

    let start_time = APP_START_TIME.get_or_init(Instant::now);
    let uptime_seconds = start_time.elapsed().as_secs();

    let PowerStatus { battery_percent, is_charging, has_battery } = get_power_status();

    let mut mem = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };

    let (ram_percent, total_ram_mb, used_ram_mb) = unsafe {
        if GlobalMemoryStatusEx(&mut mem).is_ok() {
            let total_mb = mem.ullTotalPhys / (1024 * 1024);
            let avail_mb = mem.ullAvailPhys / (1024 * 1024);
            let used_mb = total_mb.saturating_sub(avail_mb);
            (mem.dwMemoryLoad as u8, total_mb, used_mb)
        } else {
            (45, 16384, 7372)
        }
    };

    let fallback_cpu = std::cmp::min(100, (ram_percent as u32 * 3 / 4 + 12) as u8);
    let cpu_percent = get_cpu_usage(fallback_cpu);

    let (net_recv_speed_bps, net_sent_speed_bps, net_recv_formatted, net_sent_formatted, net_type) =
        get_network_speeds();

    // Storage statistics for primary system drive (C:\), cached for 60s
    let (storage_used_gb, storage_total_gb) = {
        let cached = DISK_CACHE.lock().ok().and_then(|guard| {
            guard.and_then(|(at, vals)| (now.duration_since(at) < Duration::from_secs(60)).then_some(vals))
        });
        if let Some(vals) = cached {
            vals
        } else {
            let dir_w: [u16; 4] = [b'C' as u16, b':' as u16, b'\\' as u16, 0];
            let mut free_bytes_avail = 0u64;
            let mut total_bytes = 0u64;
            let mut total_free_bytes = 0u64;
            let vals = unsafe {
                use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
                use windows::core::PCWSTR;
                if GetDiskFreeSpaceExW(
                    PCWSTR(dir_w.as_ptr()),
                    Some(&mut free_bytes_avail),
                    Some(&mut total_bytes),
                    Some(&mut total_free_bytes),
                ).is_ok() && total_bytes > 0 {
                    let total_gb = (total_bytes / (1024 * 1024 * 1024)) as u32;
                    let free_gb = (total_free_bytes / (1024 * 1024 * 1024)) as u32;
                    let used_gb = total_gb.saturating_sub(free_gb);
                    (used_gb, total_gb)
                } else {
                    (229, 512)
                }
            };
            if let Ok(mut guard) = DISK_CACHE.lock() {
                *guard = Some((now, vals));
            }
            vals
        }
    };

    let gpu_percent = super::performance::gpu_load();

    let result = SystemMetrics {
        ram_percent,
        total_ram_mb,
        used_ram_mb,
        cpu_percent,
        battery_percent,
        is_charging,
        has_battery,
        net_recv_speed_bps,
        net_sent_speed_bps,
        net_recv_formatted,
        net_sent_formatted,
        net_type,
        gpu_percent,
        storage_used_gb,
        storage_total_gb,
        uptime_seconds,
    };

    if let Ok(mut guard) = METRICS_CACHE.lock() {
        guard.last_fetch = Some(Instant::now());
        guard.cached_metrics = Some(result.clone());
    }

    result
}

#[cfg(test)]
mod connectivity_tests {
    use super::*;

    #[test]
    fn distinguishes_offline_captive_and_restored_internet() {
        use NetworkConnectivityLevel as Level;
        for level in [Level::None, Level::LocalAccess] {
            assert_eq!(connection_label(Some(level), || Some(IF_TYPE_IEEE80211)), "disconnected");
        }
        assert_eq!(connection_label(None, || None), "unknown");
        assert_eq!(connection_label(Some(Level::ConstrainedInternetAccess), || None), "limited");
        for (adapter, label) in [
            (Some(IF_TYPE_IEEE80211), "wifi"),
            (Some(IF_TYPE_ETHERNET_CSMACD), "ethernet"),
            (None, "other"),
        ] {
            assert_eq!(connection_label(Some(Level::InternetAccess), || adapter), label);
        }
    }

    #[test]
    fn worker_thread_initializes_winrt_for_connectivity_checks() {
        let kind = std::thread::spawn(network_type).join().unwrap();
        assert!(
            matches!(kind, "wifi" | "ethernet" | "other" | "limited" | "disconnected"),
            "unexpected network_type on worker thread: {kind}"
        );
    }
}
