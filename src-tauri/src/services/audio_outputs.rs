use super::{audio_levels::endpoint_id, media_host::init_media_apartment};
use windows::{
    core::{Interface, GUID, HRESULT, HSTRING, PCWSTR},
    Devices::Enumeration::{DeviceClass, DeviceInformation},
    Win32::{
        Media::Audio::{eConsole, eMultimedia, eRender, ERole, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE},
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    },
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

#[derive(serde::Serialize)]
pub struct AudioOutput {
    id: String,
    name: String,
    selected: bool,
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
        Ok((0..outputs.GetCount()?).filter_map(|i| endpoint_id(&outputs.Item(i).ok()?).ok()).collect())
    }
}

#[tauri::command(async)]
pub fn list_audio_outputs() -> Result<Vec<AudioOutput>, String> {
    let devices = enumerator()?;
    let selected = default_id(&devices, eConsole);
    let names: Vec<_> = DeviceInformation::FindAllAsyncDeviceClass(DeviceClass::AudioRender)
        .and_then(|op| op.get()).map_err(|e| e.to_string())?.into_iter().filter_map(|device| {
            Some((device.Id().ok()?.to_string().to_ascii_lowercase(), device.Name().ok()?.to_string()))
        }).collect();
    Ok(active_ids(&devices).map_err(|e| e.to_string())?.into_iter().enumerate().map(|(index, id)| {
        let suffix = id.to_ascii_lowercase();
        // WinRT can append an interface class GUID after the MMDevice id.
        let name = names.iter().find(|(key, _)| key.contains(&suffix))
            .map(|(_, name)| name.clone()).unwrap_or_else(|| format!("Playback device {}", index + 1));
        AudioOutput { selected: selected.as_ref() == Some(&id), id, name }
    }).collect())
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
    let policy: IPolicyConfig = unsafe { CoCreateInstance(&POLICY_CLIENT, None, CLSCTX_INPROC_SERVER) }
        .map_err(|_| "Windows could not switch outputs. Use Windows Sound settings.")?;
    let set = |key: &str, role| {
        let wide = HSTRING::from(key);
        unsafe { (policy.vtable().set_default)(policy.as_raw(), PCWSTR(wide.as_ptr()), role).ok() }
    };
    // Leave the dedicated communications role alone.
    let previous = default_id(&devices, eConsole);
    set(&id, eConsole).map_err(|e| e.to_string())?;
    if let Err(error) = set(&id, eMultimedia) {
        if let Some(old) = previous { let _ = set(&old, eConsole); }
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn rejects_blank_output_before_contacting_windows() {
        assert_eq!(super::select_audio_output(" ".into()).unwrap_err(), "Select a playback device.");
    }

    #[test]
    #[ignore = "read-only check on a Windows machine with playback devices"]
    fn enumerate_outputs() {
        let outputs = super::list_audio_outputs().unwrap();
        let _: super::IPolicyConfig = unsafe {
            super::CoCreateInstance(&super::POLICY_CLIENT, None, super::CLSCTX_INPROC_SERVER)
        }.unwrap();
        assert!(outputs.iter().all(|o| !o.id.is_empty() && !o.name.is_empty()));
        println!("{} outputs, {} named", outputs.len(),
            outputs.iter().filter(|o| !o.name.starts_with("Playback device ")).count());
    }
}
