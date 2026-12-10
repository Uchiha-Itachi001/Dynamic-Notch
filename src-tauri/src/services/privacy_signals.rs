//! Current camera streaming and location-in-use signals exposed by Windows.

use std::cell::RefCell;
use std::collections::HashSet;
use std::ffi::c_void;
use std::mem::{size_of, size_of_val};
use std::ptr::{null, null_mut};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Wdk::System::SystemInformation::{NtQuerySystemInformation, SystemProcessInformation};
use windows::Win32::Foundation::{CloseHandle, FILETIME, STATUS_INFO_LENGTH_MISMATCH};
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, SC_HANDLE,
    SC_MANAGER_CONNECT, SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_RUNNING,
    SERVICE_STATUS_PROCESS,
};
use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::System::WindowsProgramming::SYSTEM_PROCESS_INFORMATION;

// The shell's Location In Use state. The payload contains a BOOL, never a position.
const WNF_LFS_STATE: u64 = 0x4195_0821_a3bc_0875;
static LAST_LOCATION_ACCESS: Mutex<Option<Instant>> = Mutex::new(None);
const LOCATION_NOTICE: Duration = Duration::from_secs(2);

type WnfCallback = unsafe extern "system" fn(u64, u32, *const c_void, *mut c_void, *const c_void, u32) -> i32;

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryWnfStateData(
        state: *const u64, type_id: *const c_void, scope: *const c_void,
        stamp: *mut u32, buffer: *mut c_void, size: *mut u32,
    ) -> i32;
    fn RtlSubscribeWnfStateChangeNotification(
        subscription: *mut *mut c_void, state: u64, stamp: u32, callback: WnfCallback,
        context: *mut c_void, type_id: *const c_void, group: u32, flags: u32,
    ) -> i32;
    fn RtlUnsubscribeWnfStateChangeNotification(subscription: *mut c_void) -> i32;
}

fn location_state() -> Option<(bool, u32)> {
    let mut value = 0u32;
    let mut length = size_of::<u32>() as u32;
    let mut stamp = 0;
    let status = unsafe {
        NtQueryWnfStateData(&WNF_LFS_STATE, null(), null(), &mut stamp, (&mut value as *mut u32).cast(), &mut length)
    };
    (status >= 0 && length == size_of::<u32>() as u32 && value <= 1).then_some((value == 1, stamp))
}

unsafe extern "system" fn location_changed(
    _: u64, _: u32, _: *const c_void, _: *mut c_void, data: *const c_void, length: u32,
) -> i32 {
    if length == size_of::<u32>() as u32 && !data.is_null() && unsafe { data.cast::<u32>().read_unaligned() } == 1 {
        if let Ok(mut last) = LAST_LOCATION_ACCESS.lock() { *last = Some(Instant::now()); }
    }
    0
}

pub(super) struct LocationSubscription(*mut c_void);

impl LocationSubscription {
    pub fn start() -> Option<Self> {
        let (_, stamp) = location_state()?;
        let mut subscription = null_mut();
        let status = unsafe {
            RtlSubscribeWnfStateChangeNotification(&mut subscription, WNF_LFS_STATE, stamp, location_changed, null_mut(), null(), 0, 0)
        };
        (status >= 0 && !subscription.is_null()).then(|| Self(subscription))
    }
}

impl Drop for LocationSubscription {
    fn drop(&mut self) {
        unsafe { RtlUnsubscribeWnfStateChangeNotification(self.0) };
    }
}

pub(super) fn location_in_use() -> bool {
    location_state().is_some_and(|(active, _)| active)
        || LAST_LOCATION_ACCESS.lock().is_ok_and(|last| last.is_some_and(|at| at.elapsed() < LOCATION_NOTICE))
}

const EVT_QUERY_CHANNEL: u32 = 1;
const EVT_QUERY_REVERSE: u32 = 512;
const EVT_RENDER_CONTEXT_USER: u32 = 2;
const EVT_RENDER_EVENT_VALUES: u32 = 0;
const EVT_UINT32: u32 = 8;
const EVT_UINT64: u32 = 10;
const STREAM_SCOPE: u64 = 2;
const STREAM_START: u64 = 2;
const STREAM_STOP: u64 = 3;

// Only integer event properties are requested. The EVT_VARIANT data union is 8 bytes.
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct EventValue {
    value: u64,
    count: u32,
    kind: u32,
}

#[link(name = "wevtapi")]
extern "system" {
    fn EvtQuery(session: isize, channel: PCWSTR, query: PCWSTR, flags: u32) -> isize;
    fn EvtNext(query: isize, count: u32, events: *mut isize, timeout: u32, flags: u32, returned: *mut u32) -> i32;
    fn EvtCreateRenderContext(count: u32, paths: *const PCWSTR, flags: u32) -> isize;
    fn EvtRender(context: isize, event: isize, flags: u32, size: u32, buffer: *mut c_void, used: *mut u32, count: *mut u32) -> i32;
    fn EvtClose(handle: isize) -> i32;
}

struct EventHandle(isize);

impl EventHandle {
    fn new(handle: isize) -> Option<Self> { (handle != 0).then_some(Self(handle)) }
}

impl Drop for EventHandle {
    fn drop(&mut self) { unsafe { EvtClose(self.0) }; }
}

struct ServiceHandle(SC_HANDLE);

impl Drop for ServiceHandle {
    fn drop(&mut self) { let _ = unsafe { CloseServiceHandle(self.0) }; }
}

fn process_start_from_handle(pid: u32) -> Option<u64> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    let times = unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) };
    let _ = unsafe { CloseHandle(process) };
    times.ok()?;
    Some(((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64)
}

fn process_start_from_snapshot(pid: u32) -> Option<u64> {
    thread_local! {
        static PROCESS_SNAPSHOT: RefCell<Vec<u64>> = RefCell::new(vec![0; 64 * 1024 / size_of::<u64>()]);
    }

    PROCESS_SNAPSHOT.with(|buffer| {
        let mut buffer = buffer.borrow_mut();
        let valid_bytes = loop {
            let capacity = u32::try_from(size_of_val(buffer.as_slice())).ok()?;
            let mut used = 0u32;
            let status = unsafe {
                NtQuerySystemInformation(SystemProcessInformation, buffer.as_mut_ptr().cast(), capacity, &mut used)
            };
            if status == STATUS_INFO_LENGTH_MISMATCH {
                let next_capacity = capacity.saturating_mul(2).max(used.saturating_add(64 * 1024));
                if next_capacity > 16 * 1024 * 1024 { return None; }
                buffer.resize((next_capacity as usize).div_ceil(size_of::<u64>()), 0);
                continue;
            }
            if status.is_err() || used > capacity { return None; }
            break used as usize;
        };

        let record_size = size_of::<SYSTEM_PROCESS_INFORMATION>();
        let mut offset = 0usize;
        while offset.checked_add(record_size)? <= valid_bytes {
            let record = unsafe {
                buffer.as_ptr().cast::<u8>().add(offset).cast::<SYSTEM_PROCESS_INFORMATION>().read_unaligned()
            };
            if record.UniqueProcessId.0 as usize == pid as usize {
                // The SDK reserves this field. CreateTime is at byte 32 of the record.
                let created = u64::from_le_bytes(record.Reserved1[24..32].try_into().ok()?);
                return (created != 0).then_some(created);
            }
            let next = record.NextEntryOffset as usize;
            if next < record_size { break; }
            offset = offset.checked_add(next)?;
        }
        None
    })
}

fn current_frame_server() -> Option<(u32, u64)> {
    let manager = ServiceHandle(unsafe { OpenSCManagerW(None, None, SC_MANAGER_CONNECT) }.ok()?);
    let service = ServiceHandle(unsafe { OpenServiceW(manager.0, w!("FrameServer"), SERVICE_QUERY_STATUS) }.ok()?);
    let mut bytes = [0; size_of::<SERVICE_STATUS_PROCESS>()];
    let mut returned = 0;
    unsafe { QueryServiceStatusEx(service.0, SC_STATUS_PROCESS_INFO, Some(&mut bytes), &mut returned) }.ok()?;
    let status = unsafe { bytes.as_ptr().cast::<SERVICE_STATUS_PROCESS>().read_unaligned() };
    if status.dwCurrentState != SERVICE_RUNNING || status.dwProcessId == 0 { return None; }

    let pid = status.dwProcessId;
    // Frame Server runs as a service, so Windows can deny a direct process handle.
    let created_ms = process_start_from_handle(pid).or_else(|| process_start_from_snapshot(pid))? / 10_000;
    let now_ms = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis() as u64 + 11_644_473_600_000;
    Some((pid, now_ms.saturating_sub(created_ms)))
}

fn stream_operation(context: &EventHandle, event: &EventHandle) -> Option<(u64, u64)> {
    let mut values = [EventValue::default(); 4];
    let (mut used, mut count) = (0, 0);
    let result = unsafe {
        EvtRender(context.0, event.0, EVT_RENDER_EVENT_VALUES,
            size_of_val(&values) as u32, values.as_mut_ptr().cast(), &mut used, &mut count)
    };
    let [scope, stream, operation, _] = values;
    (result != 0 && count == 4 && scope.kind == EVT_UINT32 && scope.value as u32 as u64 == STREAM_SCOPE
        && stream.kind == EVT_UINT64 && operation.kind == EVT_UINT32)
        .then_some((stream.value, operation.value as u32 as u64))
}

fn streams_active(operations: impl Iterator<Item = (u64, u64)>) -> bool {
    // Records arrive newest first. A newer Stop takes precedence over an earlier Start.
    let mut seen = HashSet::new();
    operations.filter(|(_, op)| matches!(*op, STREAM_START | STREAM_STOP))
        .any(|(stream, operation)| seen.insert(stream) && operation == STREAM_START)
}

pub(super) fn camera_streaming() -> bool {
    let Some((pid, age_ms)) = current_frame_server() else { return false };
    let filter = HSTRING::from(format!(
        "*[System[EventID=12 and Execution[@ProcessID={pid}] and TimeCreated[timediff(@SystemTime) <= {age_ms}]]]"
    ));
    let Some(query) = EventHandle::new(unsafe {
        EvtQuery(0, w!("Microsoft-Windows-MF-FrameServer/Camera_FrameServer"), PCWSTR(filter.as_ptr()), EVT_QUERY_CHANNEL | EVT_QUERY_REVERSE)
    }) else { return false };
    let Some(context) = EventHandle::new(unsafe { EvtCreateRenderContext(0, null(), EVT_RENDER_CONTEXT_USER) }) else { return false };
    let events = std::iter::from_fn(|| {
        let (mut event, mut returned) = (0, 0);
        let next = unsafe { EvtNext(query.0, 1, &mut event, 0, 0, &mut returned) };
        if next == 0 || returned == 0 { return None; }
        EventHandle::new(event)
    });
    streams_active(events.filter_map(|event| stream_operation(&context, &event)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camera_start_is_cleared_by_a_newer_stop_for_the_same_stream() {
        assert!(streams_active([(17, STREAM_START)].into_iter()));
        assert!(!streams_active([(17, STREAM_STOP), (17, STREAM_START)].into_iter()));
        assert!(streams_active([(17, STREAM_STOP), (18, STREAM_START), (17, STREAM_START)].into_iter()));
        assert!(!streams_active([(17, 4)].into_iter()));
    }

    #[test]
    fn system_snapshot_returns_the_process_creation_time_without_a_handle() {
        let pid = std::process::id();
        let expected = process_start_from_handle(pid).expect("current process start time");
        assert_eq!(process_start_from_snapshot(pid), Some(expected));
    }

    #[test]
    #[ignore = "requires a camera stream that is already active through Windows Frame Server"]
    fn detects_a_live_camera_stream() {
        assert!(camera_streaming(), "expected a running camera stream");
    }
}
