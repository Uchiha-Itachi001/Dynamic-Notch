use std::{collections::BTreeMap, fs, io::{self, Write}, path::{Path, PathBuf}, sync::Mutex};
use tauri::{AppHandle, Manager};
use windows::{core::HSTRING, Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH}};

type Data = BTreeMap<String, String>;
static LOCK: Mutex<()> = Mutex::new(());
const CLIP_HISTORY: &str = "notch_clipboard_history_v1";
const PLAYBACK_STACK: &str = "notch_playback_stack";

fn apply_playback_setting(data: &Data) {
    crate::services::media_host::set_playback_stack(
        data.get(PLAYBACK_STACK).map(String::as_str) != Some("false"),
    );
}

fn image_keys(data: &Data) -> Vec<String> {
    data.get(CLIP_HISTORY)
        .and_then(|json| serde_json::from_str::<Vec<serde_json::Value>>(json).ok())
        .unwrap_or_default().iter()
        .filter_map(|item| Some(item.get("imageKey")?.as_str()?.to_owned()))
        .collect()
}

fn data_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("notch-data.json"))
}

fn quarantine_corrupt_file(path: &Path) -> io::Result<()> {
    let corrupt = path.with_extension("corrupt.json");
    unsafe {
        MoveFileExW(
            &HSTRING::from(path.as_os_str()),
            &HSTRING::from(corrupt.as_os_str()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    }?;
    Ok(())
}

fn read(path: &Path) -> io::Result<Data> {
    match fs::read(path) {
        Ok(bytes) if bytes.iter().all(|b| b.is_ascii_whitespace()) => {
            let _ = fs::remove_file(path);
            Ok(Data::new())
        }
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(data) => Ok(data),
            Err(error) => {
                // Quarantine torn JSON from an abrupt shutdown so startup still recovers cleanly.
                eprintln!("[notch] Recovering from corrupt storage file: {error}");
                let _ = quarantine_corrupt_file(path);
                Ok(Data::new())
            }
        },
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Data::new()),
        Err(e) => Err(e),
    }
}

fn write(path: &Path, data: &Data) -> io::Result<()> {
    if data.is_empty() {
        return match fs::remove_file(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        };
    }
    fs::create_dir_all(path.parent().unwrap())?;
    let temp = path.with_extension("tmp");
    let result = (|| -> io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(&serde_json::to_vec(data)?)?;
        file.sync_all()?;
        drop(file);
        unsafe { MoveFileExW(&HSTRING::from(temp.as_os_str()), &HSTRING::from(path.as_os_str()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) }?;
        Ok(())
    })();
    if result.is_err() { let _ = fs::remove_file(temp); }
    result
}

#[tauri::command]
pub fn load_notch_data(app: AppHandle, legacy: Data) -> Result<Data, String> {
    let _lock = LOCK.lock().map_err(|e| e.to_string())?;
    let path = data_path(&app)?;
    let mut data = read(&path).map_err(|e| e.to_string())?;
    let mut changed = false;
    for (key, value) in legacy {
        if let std::collections::btree_map::Entry::Vacant(entry) = data.entry(key) {
            entry.insert(value);
            changed = true;
        }
    }
    if changed { write(&path, &data).map_err(|e| e.to_string())?; }
    apply_playback_setting(&data);
    super::clipboard::prune_images(&app, &image_keys(&data), None);
    // An interrupted replacement may have left a temporary snapshot.
    let _ = fs::remove_file(path.with_extension("tmp"));
    Ok(data)
}

#[tauri::command]
pub async fn update_notch_data(app: AppHandle, changes: BTreeMap<String, Option<String>>) -> Result<(), String> {
    let _lock = LOCK.lock().map_err(|e| e.to_string())?;
    let path = data_path(&app)?;
    let mut data = read(&path).map_err(|e| e.to_string())?;
    let previous = changes.contains_key(CLIP_HISTORY).then(|| image_keys(&data));
    let playback_changed = changes.contains_key(PLAYBACK_STACK);
    for (key, value) in changes {
        match value {
            Some(value) => { data.insert(key, value); }
            None => { data.remove(&key); }
        }
    }
    write(&path, &data).map_err(|e| e.to_string())?;
    if playback_changed { apply_playback_setting(&data); }
    if let Some(old) = previous {
        super::clipboard::prune_images(&app, &image_keys(&data), Some(&old));
    }
    Ok(())
}

#[tauri::command]
pub async fn clear_notch_data(app: AppHandle) -> Result<(), String> {
    let _lock = LOCK.lock().map_err(|e| e.to_string())?;
    let path = data_path(&app)?;
    write(&path, &Data::new()).map_err(|e| e.to_string())?;
    super::clipboard::prune_images(&app, &[], None);
    let temp = path.with_extension("tmp");
    if temp.exists() { fs::remove_file(temp).map_err(|e| e.to_string())?; }
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacing_and_clearing_reclaims_the_data_file() {
        let folder = std::env::temp_dir().join(format!("notch-storage-test-{}", std::process::id()));
        let path = folder.join("notch-data.json");
        let mut data = Data::from([("capture".into(), "x".repeat(8192)), ("setting".into(), "on".into())]);
        write(&path, &data).unwrap();
        data.remove("capture");
        write(&path, &data).unwrap();
        assert_eq!(read(&path).unwrap(), data);
        assert_eq!(fs::metadata(&path).unwrap().len(), serde_json::to_vec(&data).unwrap().len() as u64);
        write(&path, &Data::new()).unwrap();
        assert!(!path.exists());
        assert!(!path.with_extension("tmp").exists());
        fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn recovers_when_storage_file_is_empty_or_corrupt() {
        let folder = std::env::temp_dir().join(format!("notch-storage-corrupt-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("notch-data.json");

        fs::write(&path, b"").unwrap();
        assert_eq!(read(&path).unwrap(), Data::new());
        assert!(!path.exists());

        fs::write(&path, b"{\"partial\":").unwrap();
        assert_eq!(read(&path).unwrap(), Data::new());
        assert!(!path.exists());
        assert!(path.with_extension("corrupt.json").exists());

        let _ = fs::remove_file(path.with_extension("corrupt.json"));
        fs::remove_dir(folder).unwrap();
    }
}
