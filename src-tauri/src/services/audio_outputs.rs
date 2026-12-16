use super::{audio_levels::endpoint_id, media_host::init_media_apartment, system_events};
use std::{
    collections::HashSet,
    ffi::c_void,
    ptr,
    sync::{
        atomic::{fence, AtomicBool, AtomicU32, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use windows::{
    core::{IUnknown, IUnknown_Vtbl, Interface, GUID, HRESULT, HSTRING, PCWSTR},
    Devices::Enumeration::{DeviceClass, DeviceInformation},
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Foundation::{E_NOINTERFACE, E_POINTER, PROPERTYKEY, S_OK},
        Media::Audio::{
            eConsole, eMultimedia, eRender, EDataFlow, ERole, IMMDevice, IMMDeviceEnumerator,
            IMMNotificationClient, IMMNotificationClient_Vtbl, MMDeviceEnumerator,
            PKEY_AudioEndpoint_FormFactor, DEVICE_STATE, DEVICE_STATE_ACTIVE,
        },
        System::{
            Com::{
                CoCreateInstance, StructuredStorage::{PropVariantClear, PROPVARIANT},
                CLSCTX_INPROC_SERVER, STGM_READ,
            },
            Variant::{VT_CLSID, VT_LPWSTR, VT_UI4},
        },
    },
};

const STEREO_SETTLE_DELAY: Duration = Duration::from_millis(300);
const HFP_SETTLE_DELAY: Duration = Duration::from_millis(1000);
const RETRY_DELAY: Duration = Duration::from_millis(350);
const MAX_SWITCH_RETRIES: u8 = 2;
static OUTPUTS_WATCHING: AtomicBool = AtomicBool::new(false);

const PKEY_CONTAINER_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x8c7ed206_3f8a_4827_b3ab_ae9e1faefc6c),
    pid: 2,
};

// Windows desktop policy interface. Only bind SetDefaultEndpoint, after the ten
// format, period, sharing and property methods in the IPolicyConfig ABI.
#[repr(transparent)]
#[derive(Clone)]
struct IPolicyConfig(windows::core::IUnknown);
unsafe impl Interface for IPolicyConfig {
    type Vtable = PolicyVtable;
    const IID: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
}
const POLICY_CLIENT: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

#[repr(C)]
struct PolicyVtable {
    base: windows::core::IUnknown_Vtbl,
    unused: [usize; 10],
    set_default: unsafe extern "system" fn(*mut std::ffi::c_void, PCWSTR, ERole) -> HRESULT,
}

#[derive(Clone, PartialEq, Eq, serde::Serialize)]
pub struct AudioOutput {
    id: String,
    name: String,
    selected: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EndpointFormKind {
    Headphones,
    Headset,
    LineLevel,
    Speakers,
    Display,
    Handset,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum OutputKind {
    Headphones,
    External,
    Display,
    Builtin,
    HandsFree,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EndpointInfo {
    pub id: String,
    pub name: String,
    pub kind: OutputKind,
    pub container_id: Option<String>,
}

pub(crate) fn classify_output(name: &str, form_kind: EndpointFormKind) -> OutputKind {
    let lower = name.to_ascii_lowercase();
    if lower.contains("hands-free") || lower.contains("ag audio") || form_kind == EndpointFormKind::Handset {
        return OutputKind::HandsFree;
    }
    if matches!(
        form_kind,
        EndpointFormKind::Headphones | EndpointFormKind::Headset | EndpointFormKind::LineLevel
    ) || ["headphone", "headset", "earbud", "earphone", "airpods"]
        .iter()
        .any(|kw| lower.contains(kw))
    {
        return OutputKind::Headphones;
    }
    if form_kind == EndpointFormKind::Display
        || ["hdmi", "display audio", "displayport", "nvidia", "amd high definition"]
            .iter()
            .any(|kw| lower.contains(kw))
    {
        return OutputKind::Display;
    }
    if lower.contains("usb") || lower.contains("bluetooth") {
        return OutputKind::External;
    }
    if [
        "realtek",
        "conexant",
        "cirrus",
        "idt ",
        "(idt",
        "senary",
        "intel(r) smart sound",
        "intel smart sound",
        "high definition audio device",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
    {
        return OutputKind::Builtin;
    }
    OutputKind::External
}

pub(crate) fn device_stem(name: &str) -> String {
    let inner = match (name.find('('), name.rfind(')')) {
        (Some(start), Some(end)) if start + 1 < end => &name[start + 1..end],
        _ => name,
    };
    let mut normalized = inner.trim().to_ascii_lowercase();
    if let Some((prefix, rest)) = normalized.split_once("- ") {
        if !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_digit()) {
            normalized = rest.trim().to_string();
        }
    }
    loop {
        let trimmed = normalized
            .trim()
            .trim_end_matches("hands-free ag audio")
            .trim_end_matches("hands-free")
            .trim_end_matches("ag audio")
            .trim_end_matches("stereo")
            .trim_end_matches("avrcp")
            .trim();
        if trimmed.len() == normalized.len() {
            return trimmed.to_string();
        }
        normalized = trimmed.to_string();
    }
}

fn same_physical_device(a: &EndpointInfo, b: &EndpointInfo) -> bool {
    if let (Some(ca), Some(cb)) = (&a.container_id, &b.container_id) {
        if ca == cb {
            return true;
        }
    }
    let stem_a = device_stem(&a.name);
    let stem_b = device_stem(&b.name);
    !stem_a.is_empty() && stem_a == stem_b
}

pub(crate) struct AutoSwitchPlanner {
    known_active: HashSet<String>,
    pending: Vec<EndpointInfo>,
    settle_deadline: Option<Instant>,
}

impl AutoSwitchPlanner {
    pub(crate) fn new(initial: &[EndpointInfo]) -> Self {
        Self {
            known_active: initial.iter().map(|ep| ep.id.clone()).collect(),
            pending: Vec::new(),
            settle_deadline: None,
        }
    }

    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        self.settle_deadline
    }

    pub(crate) fn reconcile(
        &mut self,
        now: Instant,
        active: &[EndpointInfo],
        current_console: Option<&str>,
        current_multimedia: Option<&str>,
    ) -> Option<String> {
        let active_ids: HashSet<&str> = active.iter().map(|ep| ep.id.as_str()).collect();
        self.known_active.retain(|id| active_ids.contains(id.as_str()));

        // Refresh pending entries with latest metadata and drop disconnected ones.
        self.pending.retain(|ep| active_ids.contains(ep.id.as_str()));
        for entry in &mut self.pending {
            if let Some(fresh) = active.iter().find(|ep| ep.id == entry.id) {
                *entry = fresh.clone();
            }
        }
        if self.pending.is_empty() {
            self.settle_deadline = None;
        }

        for ep in active {
            if !self.known_active.contains(&ep.id)
                && !self.pending.iter().any(|p| p.id == ep.id)
            {
                self.pending.push(ep.clone());
                let delay = if ep.kind == OutputKind::HandsFree {
                    HFP_SETTLE_DELAY
                } else {
                    STEREO_SETTLE_DELAY
                };
                let target = now + delay;
                self.settle_deadline = Some(match self.settle_deadline {
                    Some(existing) if ep.kind != OutputKind::HandsFree => existing.min(target),
                    Some(existing) => existing.max(target),
                    None => target,
                });
            }
        }

        if !self.settle_deadline.is_some_and(|deadline| now >= deadline) {
            return None;
        }

        self.settle_deadline = None;
        let batch = std::mem::take(&mut self.pending);
        for ep in &batch {
            self.known_active.insert(ep.id.clone());
        }

        let current_id = current_multimedia.or(current_console);
        let current_kind = current_id
            .and_then(|id| active.iter().find(|ep| ep.id == id))
            .map(|ep| ep.kind);

        let winner = batch
            .into_iter()
            .filter(|candidate| can_switch_to(candidate, active, current_kind))
            .enumerate()
            .min_by_key(|(idx, candidate)| (candidate.kind, std::cmp::Reverse(*idx)))
            .map(|(_, candidate)| candidate)?;

        if current_console == Some(winner.id.as_str())
            && current_multimedia == Some(winner.id.as_str())
        {
            return None;
        }
        Some(winner.id)
    }
}

fn can_switch_to(
    candidate: &EndpointInfo,
    active: &[EndpointInfo],
    current_kind: Option<OutputKind>,
) -> bool {
    match candidate.kind {
        OutputKind::Headphones | OutputKind::External => true,
        OutputKind::Display => !matches!(
            current_kind,
            Some(OutputKind::Headphones | OutputKind::External)
        ),
        OutputKind::HandsFree => {
            let has_stereo_sibling = active.iter().any(|other| {
                other.kind != OutputKind::HandsFree && same_physical_device(candidate, other)
            });
            !has_stereo_sibling
                && matches!(
                    current_kind,
                    None | Some(OutputKind::Builtin | OutputKind::HandsFree)
                )
        }
        OutputKind::Builtin => current_kind.is_none(),
    }
}

struct PropVariantGuard(PROPVARIANT);
impl Drop for PropVariantGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = PropVariantClear(&mut self.0);
        }
    }
}

fn enumerator() -> Result<IMMDeviceEnumerator, String> {
    init_media_apartment();
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER) }
        .map_err(|e| e.to_string())
}

fn default_id(devices: &IMMDeviceEnumerator, role: ERole) -> Option<String> {
    unsafe { endpoint_id(&devices.GetDefaultAudioEndpoint(eRender, role).ok()?).ok() }
}

fn active_ids(devices: &IMMDeviceEnumerator) -> windows::core::Result<Vec<String>> {
    unsafe {
        let outputs = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        Ok((0..outputs.GetCount()?)
            .filter_map(|i| endpoint_id(&outputs.Item(i).ok()?).ok())
            .collect())
    }
}

fn read_device_properties(device: &IMMDevice) -> (Option<String>, EndpointFormKind, Option<String>) {
    let Ok(store) = (unsafe { device.OpenPropertyStore(STGM_READ) }) else {
        return (None, EndpointFormKind::Other, None);
    };

    let name = unsafe { store.GetValue(&PKEY_Device_FriendlyName) }
        .ok()
        .map(PropVariantGuard)
        .and_then(|guard| unsafe {
            let inner = &guard.0.Anonymous.Anonymous;
            if inner.vt == VT_LPWSTR && !inner.Anonymous.pwszVal.is_null() {
                inner.Anonymous.pwszVal.to_string().ok()
            } else {
                None
            }
        });

    let form_kind = unsafe { store.GetValue(&PKEY_AudioEndpoint_FormFactor) }
        .ok()
        .map(PropVariantGuard)
        .and_then(|guard| unsafe {
            let inner = &guard.0.Anonymous.Anonymous;
            (inner.vt == VT_UI4).then_some(inner.Anonymous.ulVal)
        })
        .map(|val| match val {
            1 => EndpointFormKind::Speakers,
            2 => EndpointFormKind::LineLevel,
            3 => EndpointFormKind::Headphones,
            5 => EndpointFormKind::Headset,
            6 => EndpointFormKind::Handset,
            9 => EndpointFormKind::Display,
            _ => EndpointFormKind::Other,
        })
        .unwrap_or(EndpointFormKind::Other);

    let container_id = unsafe { store.GetValue(&PKEY_CONTAINER_ID) }
        .ok()
        .map(PropVariantGuard)
        .and_then(|guard| unsafe {
            let inner = &guard.0.Anonymous.Anonymous;
            if inner.vt == VT_CLSID && !inner.Anonymous.puuid.is_null() {
                let guid = *inner.Anonymous.puuid;
                (guid != GUID::zeroed()).then(|| format!("{guid:?}"))
            } else {
                None
            }
        });

    (name, form_kind, container_id)
}

fn read_winrt_names() -> Vec<(String, String)> {
    DeviceInformation::FindAllAsyncDeviceClass(DeviceClass::AudioRender)
        .and_then(|op| op.get())
        .map(|list| {
            list.into_iter()
                .filter_map(|device| {
                    Some((
                        device.Id().ok()?.to_string().to_ascii_lowercase(),
                        device.Name().ok()?.to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn active_endpoints(devices: &IMMDeviceEnumerator) -> Result<Vec<EndpointInfo>, String> {
    let collection = unsafe { devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) }
        .map_err(|e| e.to_string())?;
    let count = unsafe { collection.GetCount() }.map_err(|e| e.to_string())?;
    let mut winrt_names: Option<Vec<(String, String)>> = None;
    let mut result = Vec::with_capacity(count as usize);

    for index in 0..count {
        let Ok(device) = (unsafe { collection.Item(index) }) else { continue };
        let Ok(id) = (unsafe { endpoint_id(&device) }) else { continue };
        let (prop_name, form_kind, container_id) = read_device_properties(&device);
        let name = prop_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let names = winrt_names.get_or_insert_with(read_winrt_names);
                let suffix = id.to_ascii_lowercase();
                // WinRT can append an interface class GUID after the MMDevice id.
                names
                    .iter()
                    .find(|(key, _)| key.contains(&suffix))
                    .map(|(_, n)| n.clone())
                    .unwrap_or_else(|| format!("Playback device {}", result.len() + 1))
            });
        let kind = classify_output(&name, form_kind);
        result.push(EndpointInfo { id, name, kind, container_id });
    }
    Ok(result)
}

fn snapshot_from_endpoints(endpoints: &[EndpointInfo], selected: Option<&str>) -> Vec<AudioOutput> {
    endpoints
        .iter()
        .map(|ep| AudioOutput {
            id: ep.id.clone(),
            name: ep.name.clone(),
            selected: selected == Some(ep.id.as_str()),
        })
        .collect()
}

fn build_audio_outputs(devices: &IMMDeviceEnumerator) -> Result<Vec<AudioOutput>, String> {
    let selected = default_id(devices, eConsole);
    let endpoints = active_endpoints(devices)?;
    Ok(snapshot_from_endpoints(&endpoints, selected.as_deref()))
}

fn set_default_endpoints(devices: &IMMDeviceEnumerator, id: &str) -> Result<(), String> {
    let policy: IPolicyConfig = unsafe { CoCreateInstance(&POLICY_CLIENT, None, CLSCTX_INPROC_SERVER) }
        .map_err(|_| "Windows could not switch outputs. Use Windows Sound settings.")?;
    let set = |key: &str, role| {
        let wide = HSTRING::from(key);
        unsafe { (policy.vtable().set_default)(policy.as_raw(), PCWSTR(wide.as_ptr()), role).ok() }
    };
    // Leave the dedicated communications role alone.
    let previous = default_id(devices, eConsole);
    set(id, eConsole).map_err(|e| e.to_string())?;
    if let Err(error) = set(id, eMultimedia) {
        if let Some(old) = previous {
            let _ = set(&old, eConsole);
        }
        return Err(error.to_string());
    }
    system_events::request_rebind();
    Ok(())
}

#[tauri::command]
pub fn set_audio_outputs_watching(active: bool) {
    OUTPUTS_WATCHING.store(active, Ordering::Release);
}

#[tauri::command(async)]
pub fn list_audio_outputs() -> Result<Vec<AudioOutput>, String> {
    let devices = enumerator()?;
    build_audio_outputs(&devices)
}

#[tauri::command(async)]
pub fn select_audio_output(id: String) -> Result<(), String> {
    if id.trim().is_empty() {
        return Err("Select a playback device.".into());
    }
    let devices = enumerator()?;
    let outputs = active_ids(&devices).map_err(|e| e.to_string())?;
    if !outputs.contains(&id) {
        return Err("That playback device disconnected. Refresh the list.".into());
    }
    set_default_endpoints(&devices, &id)
}

#[repr(C)]
struct ComNotificationClient {
    vtbl: *const IMMNotificationClient_Vtbl,
    refs: AtomicU32,
    wake: mpsc::SyncSender<()>,
}

impl ComNotificationClient {
    const VTBL: IMMNotificationClient_Vtbl = IMMNotificationClient_Vtbl {
        base__: IUnknown_Vtbl {
            QueryInterface: Self::query_interface,
            AddRef: Self::add_ref,
            Release: Self::release,
        },
        OnDeviceStateChanged: Self::on_device_state_changed,
        OnDeviceAdded: Self::on_device_added,
        OnDeviceRemoved: Self::on_device_removed,
        OnDefaultDeviceChanged: Self::on_default_device_changed,
        OnPropertyValueChanged: Self::on_property_value_changed,
    };

    fn into_interface(wake: mpsc::SyncSender<()>) -> IMMNotificationClient {
        let ptr = Box::into_raw(Box::new(Self {
            vtbl: &Self::VTBL,
            refs: AtomicU32::new(1),
            wake,
        }));
        unsafe { IMMNotificationClient::from_raw(ptr.cast()) }
    }

    unsafe extern "system" fn query_interface(
        this: *mut c_void,
        riid: *const GUID,
        ppv: *mut *mut c_void,
    ) -> HRESULT {
        if ppv.is_null() || riid.is_null() {
            return E_POINTER;
        }
        let iid = *riid;
        if iid == IUnknown::IID || iid == IMMNotificationClient::IID {
            *ppv = this;
            Self::add_ref(this);
            S_OK
        } else {
            *ppv = ptr::null_mut();
            E_NOINTERFACE
        }
    }

    unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
        let client = &*(this as *const Self);
        client.refs.fetch_add(1, Ordering::Relaxed) + 1
    }

    unsafe extern "system" fn release(this: *mut c_void) -> u32 {
        let client = &*(this as *const Self);
        let prev = client.refs.fetch_sub(1, Ordering::Release);
        if prev == 1 {
            fence(Ordering::Acquire);
            drop(Box::from_raw(this as *mut Self));
        }
        prev - 1
    }

    unsafe extern "system" fn on_device_state_changed(
        this: *mut c_void,
        _device_id: PCWSTR,
        _new_state: DEVICE_STATE,
    ) -> HRESULT {
        let client = &*(this as *const Self);
        let _ = client.wake.try_send(());
        S_OK
    }

    unsafe extern "system" fn on_device_added(
        this: *mut c_void,
        _device_id: PCWSTR,
    ) -> HRESULT {
        let client = &*(this as *const Self);
        let _ = client.wake.try_send(());
        S_OK
    }

    unsafe extern "system" fn on_device_removed(
        this: *mut c_void,
        _device_id: PCWSTR,
    ) -> HRESULT {
        let client = &*(this as *const Self);
        let _ = client.wake.try_send(());
        S_OK
    }

    unsafe extern "system" fn on_default_device_changed(
        this: *mut c_void,
        flow: EDataFlow,
        _role: ERole,
        _default_device_id: PCWSTR,
    ) -> HRESULT {
        if flow == eRender {
            let client = &*(this as *const Self);
            let _ = client.wake.try_send(());
        }
        S_OK
    }

    unsafe extern "system" fn on_property_value_changed(
        this: *mut c_void,
        _device_id: PCWSTR,
        key: PROPERTYKEY,
    ) -> HRESULT {
        if key == PKEY_Device_FriendlyName
            || key == PKEY_AudioEndpoint_FormFactor
            || key == PKEY_CONTAINER_ID
        {
            let client = &*(this as *const Self);
            let _ = client.wake.try_send(());
        }
        S_OK
    }
}

struct NotificationRegistration {
    enumerator: IMMDeviceEnumerator,
    client: IMMNotificationClient,
}

impl Drop for NotificationRegistration {
    fn drop(&mut self) {
        unsafe {
            let _ = self.enumerator.UnregisterEndpointNotificationCallback(&self.client);
        }
    }
}

pub fn start(app: AppHandle) {
    thread::spawn(move || {
        init_media_apartment();
        loop {
            if let Err(error) = watch_outputs(&app) {
                eprintln!("Audio output watcher: {error}");
                thread::sleep(Duration::from_secs(2));
            }
        }
    });
}

fn watch_outputs(app: &AppHandle) -> Result<(), String> {
    let devices = enumerator()?;
    let (tx, rx) = mpsc::sync_channel(1);
    let client = ComNotificationClient::into_interface(tx);
    unsafe { devices.RegisterEndpointNotificationCallback(&client) }.map_err(|e| e.to_string())?;
    let _registration = NotificationRegistration {
        enumerator: devices.clone(),
        client,
    };

    let initial = active_endpoints(&devices)?;
    let mut last_console = default_id(&devices, eConsole);
    let mut planner = AutoSwitchPlanner::new(&initial);
    let mut last_snapshot = if OUTPUTS_WATCHING.load(Ordering::Acquire) {
        snapshot_from_endpoints(&initial, last_console.as_deref())
    } else {
        Vec::new()
    };
    let mut pending_retry: Option<(String, Instant, u8)> = None;

    loop {
        let now = Instant::now();
        let next_wakeup = match (planner.next_deadline(), pending_retry.as_ref().map(|(_, at, _)| *at)) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };

        let disconnected = match next_wakeup {
            Some(deadline) => match rx.recv_timeout(deadline.saturating_duration_since(now)) {
                Err(mpsc::RecvTimeoutError::Disconnected) => true,
                _ => false,
            },
            None => rx.recv().is_err(),
        };
        if disconnected {
            break;
        }
        let _ = rx.try_recv();

        let now = Instant::now();
        let active = active_endpoints(&devices)?;
        let mut console = default_id(&devices, eConsole);
        let multimedia = default_id(&devices, eMultimedia);

        let mut switched = false;
        if let Some(target_id) = planner.reconcile(
            now,
            &active,
            console.as_deref(),
            multimedia.as_deref(),
        ) {
            pending_retry = None;
            if set_default_endpoints(&devices, &target_id).is_ok() {
                switched = true;
            } else {
                pending_retry = Some((target_id, now + RETRY_DELAY, 1));
            }
        } else if let Some((retry_id, at, attempt)) = pending_retry.take() {
            if active.iter().any(|ep| ep.id == retry_id)
                && (console.as_deref() != Some(retry_id.as_str())
                    || multimedia.as_deref() != Some(retry_id.as_str()))
            {
                if now >= at {
                    if set_default_endpoints(&devices, &retry_id).is_ok() {
                        switched = true;
                    } else if attempt < MAX_SWITCH_RETRIES {
                        pending_retry = Some((retry_id, now + RETRY_DELAY, attempt + 1));
                    }
                } else {
                    pending_retry = Some((retry_id, at, attempt));
                }
            }
        }

        if switched {
            console = default_id(&devices, eConsole);
        }
        if console != last_console {
            last_console = console.clone();
            system_events::request_rebind();
        }
        if OUTPUTS_WATCHING.load(Ordering::Acquire) {
            let snapshot = snapshot_from_endpoints(&active, console.as_deref());
            if snapshot != last_snapshot {
                last_snapshot = snapshot.clone();
                let _ = app.emit("audio-outputs-updated", snapshot);
            }
        } else if !last_snapshot.is_empty() {
            last_snapshot = Vec::new();
        }
    }
    Ok(())
}
