use serde::Serialize;
use std::{fs, hash::{DefaultHasher, Hash, Hasher}, io::{Cursor, Write}, path::{Path, PathBuf}};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
use super::images;
use windows_sys::Win32::System::{
    DataExchange::{
        CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
        OpenClipboard, RegisterClipboardFormatW,
    },
    Memory::{GlobalLock, GlobalSize, GlobalUnlock},
};

const CF_UNICODETEXT: u32 = 13;
const MAX_CHARS: usize = 4096;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    image_key: Option<String>,
    screenshot: bool,
    paths: Vec<String>,
    warning: Option<String>,
    sequence: u32,
    text: Option<String>,
}

struct ClipboardGuard;
impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

fn decode_text(buffer: &[u16]) -> Option<String> {
    let len = buffer.iter().position(|&unit| unit == 0)?;
    if len == 0 || len > MAX_CHARS {
        return None;
    }
    String::from_utf16(&buffer[..len]).ok()
}

const CF_HDROP: u32 = 15;
const CF_DIB: u32 = 8;
const CF_DIBV5: u32 = 17;
const MAX_PIXELS_BYTES: usize = 96 * 1024 * 1024;

fn format_id(name: &str) -> u32 {
    let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
}

fn screenshot_owner() -> bool {
    use windows::Win32::{
        Foundation::{CloseHandle, HWND},
        System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::GetWindowThreadProcessId,
    };
    use windows_sys::Win32::System::DataExchange::GetClipboardOwner;
    unsafe {
        let owner = GetClipboardOwner();
        if owner.is_null() { return true; } // Print Screen can have no owning window.
        let mut pid = 0;
        GetWindowThreadProcessId(HWND(owner), Some(&mut pid));
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut name = [0u16; 1024];
        let mut size = name.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_FORMAT(0), windows::core::PWSTR(name.as_mut_ptr()), &mut size);
        let _ = CloseHandle(process);
        if ok.is_err() { return false; }
        let path = String::from_utf16_lossy(&name[..size as usize]).to_ascii_lowercase();
        matches!(path.rsplit('\\').next(), Some("snippingtool.exe" | "screenclippinghost.exe" |
            "screensketch.exe" | "sharex.exe" | "greenshot.exe" | "snipaste.exe" | "lightshot.exe"))
    }
}

fn read_files() -> Option<Vec<String>> {
    unsafe {
        let drop = HDROP(GetClipboardData(CF_HDROP));
        if drop.0.is_null() { return None; }
        let count = DragQueryFileW(drop, u32::MAX, None);
        if !(1..=32).contains(&count) { return None; }
        let mut paths = Vec::new();
        for i in 0..count {
            let len = DragQueryFileW(drop, i, None);
            if !(1..=4096).contains(&len) { return None; }
            let mut name = vec![0; len as usize + 1];
            if DragQueryFileW(drop, i, Some(&mut name)) != len { return None; }
            paths.push(String::from_utf16(&name[..len as usize]).ok()?);
        }
        Some(paths)
    }
}

// Consumers receive an owned copy. Never hold a clipboard lock during decoding or disk IO.
fn read_bytes(format: u32, max: usize) -> Option<Vec<u8>> {
    unsafe {
        let handle = GetClipboardData(format);
        if handle.is_null() { return None; }
        let len = GlobalSize(handle);
        if len == 0 || len > max { return None; }
        let ptr = GlobalLock(handle).cast::<u8>();
        if ptr.is_null() { return None; }
        let data = std::slice::from_raw_parts(ptr, len).to_vec();
        GlobalUnlock(handle);
        Some(data)
    }
}

fn clip_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("clipboard-images-v1"))
}

fn valid_key(key: &str) -> bool {
    key.len() == 16 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

fn save_image(root: &Path, bytes: Vec<u8>, png: bool) -> Result<(String, String), Box<dyn std::error::Error>> {
    let input = Cursor::new(bytes);
    let image = if png {
        images::decode(image::codecs::png::PngDecoder::new(input)?)?
    } else {
        images::decode(image::codecs::bmp::BmpDecoder::new_without_file_header(input)?)?
    };
    let data = images::png(&image)?;
    if data.len() > 10 * 1024 * 1024 { return Err("Image over 10 MB.".into()); }
    let mut hash = DefaultHasher::new();
    data.hash(&mut hash);
    let key = format!("{:016x}", hash.finish());
    fs::create_dir_all(root)?;
    let path = root.join(format!("{key}.png"));
    if !path.exists() {
        let mut file = fs::File::create_new(&path)?;
        if let Err(error) = file.write_all(&data) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(error.into());
        }
    }
    Ok((key, format!("{} × {}", image.width(), image.height())))
}

#[tauri::command(async)]
pub fn clipboard_snapshot(app: AppHandle, since: Option<u32>, rich: Option<bool>) -> Snapshot {
    let sequence = unsafe { GetClipboardSequenceNumber() };
    let mut result = Snapshot { sequence, ..Snapshot::default() };
    let Some(previous) = since else { return result };
    if previous == sequence || sequence == 0 { return result; }
    if unsafe { OpenClipboard(std::ptr::null_mut()) } == 0 {
        result.sequence = previous;
        return result;
    }
    let guard = ClipboardGuard;
    result.sequence = unsafe { GetClipboardSequenceNumber() };
    let available = |id| id != 0 && unsafe { IsClipboardFormatAvailable(id) } != 0;
    for name in ["ExcludeClipboardContentFromMonitorProcessing", "CanIncludeInClipboardHistory",
        "Clipboard Viewer Ignore", "DisableClipboardHistory"] {
        let id = format_id(name);
        if id == 0 || available(id) { return result; }
    }
    if rich == Some(true) {
        if available(CF_HDROP) {
            result.paths = read_files().unwrap_or_default();
            if result.paths.is_empty() { result.warning = Some("Choose up to 32 files per copy.".into()); }
            return result;
        }
        let png = format_id("PNG");
        if let Some(format) = [png, CF_DIBV5, CF_DIB].into_iter().find(|&id| available(id)) {
            let screenshot = screenshot_owner();
            let bytes = read_bytes(format, MAX_PIXELS_BYTES);
            result.sequence = unsafe { GetClipboardSequenceNumber() };
            drop(guard);
            let saved = bytes.and_then(|data| save_image(&clip_dir(&app).ok()?, data, format == png).ok());
            if let Some((key, dimensions)) = saved {
                result.image_key = Some(key);
                result.screenshot = screenshot;
                result.text = Some(dimensions);
            } else { result.warning = Some("Image skipped. Check format, disk space or the 10 MB PNG limit.".into()); }
            return result;
        }
    }
    if available(CF_UNICODETEXT) {
        if let Some(data) = read_bytes(CF_UNICODETEXT, 64 * 1024) {
            let buffer: Vec<_> = data.chunks_exact(2).take(MAX_CHARS + 1)
                .map(|pair| u16::from_le_bytes([pair[0],pair[1]])).collect();
            result.text = decode_text(&buffer);
        }
    }
    result
}

#[tauri::command(async)]
pub fn clipboard_image(app: AppHandle, key: String, thumbnail: bool) -> Result<tauri::ipc::Response, String> {
    if !valid_key(&key) { return Err("Invalid image id.".into()); }
    let bytes = fs::read(clip_dir(&app)?.join(format!("{key}.png"))).map_err(|_| "Image no longer available.")?;
    if !thumbnail { return Ok(tauri::ipc::Response::new(bytes)); }
    let decoder = image::codecs::png::PngDecoder::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let img = images::decode(decoder).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(images::png(&img.thumbnail(384,256)).map_err(|e| e.to_string())?))
}

// Delete only generated image files that are no longer referenced.
pub(super) fn prune_images(app: &AppHandle, keep: &[String], previous: Option<&[String]>) {
    let Ok(dir) = clip_dir(app) else { return };
    let Ok(files) = fs::read_dir(dir) else { return };
    for entry in files.flatten() {
        let path = entry.path();
        let Some(key) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        if valid_key(key) && path.extension().is_some_and(|ext| ext == "png") && !keep.iter().any(|id| id == key)
          && previous.is_none_or(|ids| ids.iter().any(|id| id == key)) {
            let _ = fs::remove_file(path);
        }
    }
}

#[tauri::command]
pub fn clipboard_copy_files(window: WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    use windows_sys::Win32::{Foundation::GlobalFree, System::{
        DataExchange::{EmptyClipboard, SetClipboardData}, Memory::{GlobalAlloc, GMEM_MOVEABLE}}};
    if paths.is_empty() || paths.len() > 32 { return Err("Invalid file selection.".into()); }
    // DROPFILES, Unicode flag and a double-NUL-terminated list. Copy semantics only.
    let mut words: Vec<u16> = vec![20,0,0,0,0,0,0,0,1,0];
    for path in paths {
        if path.len() > 16384 { return Err("File path too long.".into()); }
        super::shortcuts::validate_shortcut_path(&path)?;
        words.extend(path.encode_utf16().chain([0]));
    }
    words.push(0);
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    unsafe {
        if OpenClipboard(hwnd.0) == 0 { return Err("Clipboard busy. Try again.".into()); }
        let _guard = ClipboardGuard;
        let handle = GlobalAlloc(GMEM_MOVEABLE, words.len() * 2);
        if handle.is_null() { return Err("Cannot copy files.".into()); }
        let ptr = GlobalLock(handle).cast::<u16>();
        if !ptr.is_null() {
            std::ptr::copy_nonoverlapping(words.as_ptr(), ptr, words.len());
            GlobalUnlock(handle);
            if EmptyClipboard() != 0 && !SetClipboardData(CF_HDROP, handle).is_null() { return Ok(()); }
        }
        GlobalFree(handle);
    }
    Err("Cannot copy files.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_bitmap_and_png_are_saved_as_local_images() {
        let dir = std::env::temp_dir().join(format!("notch-image-test-{}", std::process::id()));
        let image = image::DynamicImage::new_rgb8(15, 9);
        let mut bitmap = Cursor::new(Vec::new());
        image.write_to(&mut bitmap, image::ImageFormat::Bmp).unwrap();
        let (key, dimensions) = save_image(&dir, bitmap.into_inner()[14..].to_vec(), false).unwrap();
        assert!(valid_key(&key));
        assert_eq!(dimensions, "15 × 9");
        let png = fs::read(dir.join(format!("{key}.png"))).unwrap();
        assert_eq!(save_image(&dir, png, true).unwrap().0, key);
        assert!(!valid_key("../outside.png"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn clipboard_text_must_be_complete_and_bounded() {
        assert_eq!(decode_text(&[65, 0, 66]).as_deref(), Some("A"));
        assert_eq!(decode_text(&[0xd800, 0]), None);
        assert_eq!(decode_text(&[65]), None);
        assert_eq!(decode_text(&[0]), None);
        let mut long = vec![65; MAX_CHARS + 1];
        long.push(0);
        assert_eq!(decode_text(&long), None);
    }
}
