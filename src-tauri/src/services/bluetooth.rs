use crate::models::types::BluetoothDevice;
use std::collections::BTreeMap;
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::core::{Array, Interface, HSTRING};
use windows::Devices::Enumeration::{DeviceInformation, DeviceInformationKind, DeviceInformationUpdate};
use windows::Foundation::{IPropertyValue, TypedEventHandler};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows_collections::IIterable;

const CONNECTED_BLUETOOTH: &str = r#"(System.Devices.Aep.ProtocolId:="{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}" OR System.Devices.Aep.ProtocolId:="{bb7bb05e-5972-42b5-94fc-76eaa7084d49}") AND System.Devices.Aep.IsConnected:=System.StructuredQueryType.Boolean#True"#;
const ADDRESS: &str = "System.Devices.Aep.DeviceAddress";
const CATEGORY: &str = "System.Devices.Aep.Category";
const CONTAINER: &str = "System.Devices.Aep.ContainerId";
const BATTERY: &str = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";

static CONNECTED_DEVICES: Mutex<Vec<BluetoothDevice>> = Mutex::new(Vec::new());

type BatteryLevels = Vec<(String, u8)>;

enum DeviceEvent {
    Added(DeviceInformation),
    Updated(DeviceInformationUpdate),
    Removed(String),
    Ready,
    Stopped,
    Batteries(BatteryLevels),
}

pub fn start(app: AppHandle) {
    thread::spawn(move || {
        if let Err(error) = unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
            eprintln!("Bluetooth could not initialize Windows Runtime: {error}");
            return;
        }
        loop {
            if let Err(error) = watch_devices(&app) {
                eprintln!("Bluetooth device watcher: {error}");
            }
            thread::sleep(Duration::from_secs(2));
        }
    });
}

fn watch_devices(app: &AppHandle) -> windows::core::Result<()> {
    let properties = IIterable::<HSTRING>::from([ADDRESS, CATEGORY, CONTAINER, BATTERY].map(HSTRING::from).to_vec());
    let watcher = DeviceInformation::CreateWatcherWithKindAqsFilterAndAdditionalProperties(
        &HSTRING::from(CONNECTED_BLUETOOTH),
        &properties,
        DeviceInformationKind::AssociationEndpoint,
    )?;
    let (events, updates) = mpsc::channel();
    let sender = events.clone();
    watcher.Added(&TypedEventHandler::new(move |_, device: windows::core::Ref<DeviceInformation>| {
        if let Some(device) = device.as_ref() {
            let _ = sender.send(DeviceEvent::Added(device.clone()));
        }
        Ok(())
    }))?;
    let sender = events.clone();
    watcher.Updated(&TypedEventHandler::new(move |_, update: windows::core::Ref<DeviceInformationUpdate>| {
        if let Some(update) = update.as_ref() {
            let _ = sender.send(DeviceEvent::Updated(update.clone()));
        }
        Ok(())
    }))?;
    let sender = events.clone();
    watcher.Removed(&TypedEventHandler::new(move |_, update: windows::core::Ref<DeviceInformationUpdate>| {
        if let Some(id) = update.as_ref().and_then(|update| update.Id().ok()) {
            let _ = sender.send(DeviceEvent::Removed(id.to_string()));
        }
        Ok(())
    }))?;
    let sender = events.clone();
    watcher.EnumerationCompleted(&TypedEventHandler::new(move |_, _| {
        let _ = sender.send(DeviceEvent::Ready);
        Ok(())
    }))?;
    let sender = events.clone();
    watcher.Stopped(&TypedEventHandler::new(move |_, _| {
        let _ = sender.send(DeviceEvent::Stopped);
        Ok(())
    }))?;

    watcher.Start()?;
    let (refresh_battery, requests) = mpsc::sync_channel(1);
    thread::spawn(move || watch_batteries(requests, events));
    let mut devices = BTreeMap::new();
    let mut batteries = Vec::new();
    let mut ready = false;
    while let Ok(event) = updates.recv() {
        let refresh = match event {
            DeviceEvent::Added(device) => {
                if let Ok(id) = device.Id() {
                    devices.insert(id.to_string(), device);
                }
                true
            }
            DeviceEvent::Updated(update) => {
                if let Some(device) = update.Id().ok().and_then(|id| devices.get(&id.to_string())) {
                    let _ = device.Update(&update);
                }
                false
            }
            DeviceEvent::Removed(id) => {
                devices.remove(&id);
                true
            }
            DeviceEvent::Ready => {
                ready = true;
                true
            }
            DeviceEvent::Batteries(levels) => {
                batteries = levels;
                false
            }
            DeviceEvent::Stopped => break,
        };
        if ready {
            publish_devices(app, &devices, &batteries);
            if refresh && !devices.is_empty() {
                let _ = refresh_battery.try_send(());
            }
        }
    }
    Ok(())
}

fn publish_devices(app: &AppHandle, devices: &BTreeMap<String, DeviceInformation>, batteries: &BatteryLevels) {
    let mut connected = BTreeMap::<String, BluetoothDevice>::new();
    for (id, device) in devices {
        let Ok(name) = device.Name() else { continue };
        if name.is_empty() { continue; }
        let property = |key| device.Properties().ok()?.Lookup(&HSTRING::from(key)).ok()?.cast::<IPropertyValue>().ok();
        let address = property(ADDRESS).and_then(|value| value.GetString().ok()).map(|value| {
            value.to_string().chars().filter(char::is_ascii_hexdigit).collect::<String>().to_ascii_uppercase()
        });
        let container = property(CONTAINER).and_then(|value| value.GetGuid().ok());
        let key = container.filter(|guid| *guid != Default::default()).map(|guid| format!("{guid:?}"))
            .or_else(|| address.clone().filter(|value| value.len() == 12))
            .unwrap_or_else(|| id.clone());
        let battery = property(BATTERY).and_then(read_percent).or_else(|| {
            let address = address.as_ref().filter(|value| value.len() == 12)?;
            batteries.iter().find_map(|(id, level)| id.contains(address).then_some(*level))
        });
        let mut categories = Array::new();
        let audio = property(CATEGORY).is_some_and(|value| value.GetStringArray(&mut categories).is_ok())
            && categories.iter().any(|category| {
                let category = category.to_string().to_ascii_lowercase();
                ["audio", "headset", "headphone", "speaker"].iter().any(|label| category.contains(label))
            });
        let entry = connected.entry(key.clone()).or_insert_with(|| BluetoothDevice {
            id: key,
            name: name.to_string(),
            connected: true,
            battery_percent: battery,
            device_type: if audio { "audio" } else { "generic" }.into(),
        });
        if audio {
            entry.device_type = "audio".into();
        }
        entry.battery_percent = entry.battery_percent.or(battery);
    }
    let mut devices: Vec<_> = connected.into_values().collect();
    devices.sort_by_key(|device| device.device_type != "audio");

    if let Ok(mut current) = CONNECTED_DEVICES.lock() {
        if *current != devices {
            current.clone_from(&devices);
            drop(current);
            let _ = app.emit("bluetooth-devices-updated", devices);
        }
    }
}

fn watch_batteries(requests: mpsc::Receiver<()>, events: mpsc::Sender<DeviceEvent>) {
    if unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_err() {
        return;
    }
    // Some headsets expose their battery on a PnP service node. Read it off
    // the connection watcher's thread so a slow driver cannot delay the UI.
    while requests.recv_timeout(Duration::from_secs(20)) != Err(mpsc::RecvTimeoutError::Disconnected) {
        if !get_connected_devices().is_empty() {
            if let Ok(levels) = read_batteries() {
                if events.send(DeviceEvent::Batteries(levels)).is_err() {
                    break;
                }
            }
        }
    }
    unsafe { windows::Win32::System::WinRT::RoUninitialize() };
}

fn read_batteries() -> windows::core::Result<BatteryLevels> {
    let battery_property = HSTRING::from(BATTERY);
    let properties = IIterable::<HSTRING>::from(vec![battery_property.clone()]);
    let devices = DeviceInformation::FindAllAsyncWithKindAqsFilterAndAdditionalProperties(
        &HSTRING::new(),
        &properties,
        DeviceInformationKind::Device,
    )?.get()?;
    Ok(devices.into_iter().filter_map(|device| {
        let id = device.Id().ok()?.to_string().to_ascii_uppercase();
        if !id.starts_with("BTH") { return None; }
        let value = device.Properties().ok()?.Lookup(&battery_property).ok()?.cast().ok()?;
        Some((id, read_percent(value)?))
    }).collect())
}

fn read_percent(value: IPropertyValue) -> Option<u8> {
    value.GetUInt8().ok()
        .or_else(|| u8::try_from(value.GetUInt32().ok()?).ok())
        .or_else(|| u8::try_from(value.GetInt32().ok()?).ok())
        .filter(|level| *level <= 100)
}

pub fn get_connected_devices() -> Vec<BluetoothDevice> {
    CONNECTED_DEVICES.lock().map(|devices| devices.clone()).unwrap_or_default()
}
