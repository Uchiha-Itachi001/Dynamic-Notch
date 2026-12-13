use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::{Emitter, WebviewWindow};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

const LIST_THUMB_PX: u32 = 96;
const PREVIEW_THUMB_PX: u32 = 384;
const MAX_THUMB_BYTES: u64 = 512 * 1024;
const MAX_IMAGE_FALLBACK_BYTES: usize = 1024 * 1024;
const MAX_SVG_FALLBACK_BYTES: usize = 128 * 1024;
const MAX_TEXT_PREVIEW_BYTES: usize = 6 * 1024;
const MAX_TEXT_PREVIEW_LINES: usize = 40;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub kind: &'static str,
    pub src: Option<String>,
    pub text: Option<String>,
    pub truncated: bool,
    pub size_bytes: u64,
    pub modified_ms: Option<u64>,
    pub extension: String,
}

pub(super) fn validate_shortcut_path(path: &str) -> Result<std::fs::Metadata, String> {
    let file = Path::new(path);
    if !file.is_absolute() || path.contains('\0') || path.starts_with(r"\\.\") {
        return Err("Choose a file from File Explorer.".into());
    }
    let metadata = std::fs::metadata(file).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "File missing. Locate it again or remove the shortcut.".to_string(),
        _ => "File unavailable. Check the drive or access permissions.".to_string(),
    })?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err("Choose a regular file or folder.".into());
    }
    Ok(metadata)
}

pub(super) fn validate_shortcut_file(path: &str) -> Result<std::fs::Metadata, String> {
    let metadata = validate_shortcut_path(path)?;
    if !metadata.is_file() {
        return Err("Drop a file from File Explorer.".into());
    }
    Ok(metadata)
}

async fn open_with_shell(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Run ShellExecuteW on a fresh STA thread so Store/UWP and COM verb handlers succeed.
        std::thread::spawn(move || unsafe {
            struct StaGuard;
            impl Drop for StaGuard {
                fn drop(&mut self) {
                    unsafe { CoUninitialize() };
                }
            }
            let _sta = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                .ok()
                .map(|_| StaGuard);
            let wide = HSTRING::from(path);
            let mut result = ShellExecuteW(None, w!("open"), &wide, None, None, SW_SHOWNORMAL);
            if result.0 as isize <= 32 {
                result = ShellExecuteW(None, PCWSTR::null(), &wide, None, None, SW_SHOWNORMAL);
            }
            if result.0 as isize <= 32 {
                Err("Windows could not open this file. Check its default app.".to_string())
            } else {
                Ok(())
            }
        })
        .join()
        .map_err(|_| "Windows could not open this file.".to_string())?
    })
    .await
    .map_err(|_| "Windows could not open this file.".to_string())?
}

#[tauri::command]
pub async fn shortcut_file(path: String, open: bool) -> Result<bool, String> {
    let is_folder = validate_shortcut_path(&path)?.is_dir();
    if open {
        open_with_shell(path).await?;
    }
    Ok(is_folder)
}

fn shortcut_data_object(path: &str) -> windows::core::Result<windows::Win32::System::Com::IDataObject> {
    use windows::Win32::UI::Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName};
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None)?;
        item.BindToHandler(None, &BHID_DataObject)
    }
}

// These synchronous commands run on the window's STA thread.
#[tauri::command]
pub fn shortcut_drag(window: WebviewWindow, path: String) -> Result<(), String> {
    use windows::Win32::System::Ole::{OleInitialize, OleUninitialize, DROPEFFECT_COPY};
    use windows::Win32::UI::Shell::SHDoDragDrop;

    validate_shortcut_path(&path)?;
    let hwnd = windows::Win32::Foundation::HWND(window.hwnd().map_err(|e| e.to_string())?.0);
    unsafe {
        OleInitialize(None).map_err(|e| e.to_string())?;
        let result = (|| -> windows::core::Result<()> {
            let data = shortcut_data_object(&path)?;
            SHDoDragDrop(Some(hwnd), &data, None, DROPEFFECT_COPY)?;
            Ok(())
        })();
        OleUninitialize();
        result.map_err(|e| format!("Could not drag this shortcut. {e}"))
    }
}

#[tauri::command]
pub fn shortcut_pick_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    use windows::Win32::Foundation::ERROR_CANCELLED;
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };
    let hwnd = windows::Win32::Foundation::HWND(window.hwnd().map_err(|e| e.to_string())?.0);
    let pick = || -> windows::core::Result<Option<String>> {
        unsafe {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_PICKFOLDERS)?;
            if let Err(error) = dialog.Show(Some(hwnd)) {
                if error.code() == ERROR_CANCELLED.to_hresult() {
                    return Ok(None);
                }
                return Err(error);
            }
            let raw = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = raw.to_string();
            CoTaskMemFree(Some(raw.0.cast()));
            Ok(Some(path?))
        }
    };
    pick().map_err(|e| format!("Could not select a folder. {e}"))
}

#[tauri::command]
pub async fn listen_shortcut_drop(window: WebviewWindow) -> Result<String, String> {
    use webview2_com::{WebMessageReceivedEventHandler, take_pwstr};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use windows_core::{Interface, PWSTR};
    let (send, receive) = std::sync::mpsc::channel();
    let target = window.clone();
    window.with_webview(move |view| unsafe {
        let register = || -> windows_core::Result<i64> {
            let core = view.controller().CoreWebView2()?;
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let Ok(objects) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
                    .and_then(|args| args.AdditionalObjects()) else { return Ok(()) };
                let mut count = 0;
                objects.Count(&mut count)?;
                let mut paths = Vec::new();
                for i in 0..count {
                    let file = objects.GetValueAtIndex(i)?.cast::<ICoreWebView2File>()?;
                    let mut path = PWSTR::null();
                    file.Path(&mut path)?;
                    paths.push(take_pwstr(path));
                }
                if !paths.is_empty() { let _ = target.emit_to("main", "shortcut-drop", paths); }
                Ok(())
            }));
            let mut token = 0;
            core.add_WebMessageReceived(&handler, &mut token)?;
            Ok(token)
        };
        let _ = send.send(register().map(|token| token.to_string()).map_err(|e| e.to_string()));
    }).map_err(|e| e.to_string())?;
    receive.recv().map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn stop_shortcut_drop(window: WebviewWindow, token: String) {
    let Ok(token) = token.parse::<i64>() else { return };
    let _ = window.with_webview(move |view| unsafe {
        if let Ok(core) = view.controller().CoreWebView2() {
            let _ = core.remove_WebMessageReceived(token);
        }
    });
}

#[tauri::command]
pub async fn shortcut_thumbnail(path: String, size: Option<u32>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let metadata = validate_shortcut_file(&path).ok()?;
        let target_px = size.unwrap_or(LIST_THUMB_PX).clamp(64, 384);
        read_thumbnail(&path, target_px).or_else(|| {
            if target_px > 128 {
                let ext = Path::new(&path)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                preview_image_fallback(&path, &ext, metadata.len())
            } else {
                small_png(&path)
            }
        })
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn shortcut_preview(path: String) -> Result<FilePreview, String> {
    tauri::async_runtime::spawn_blocking(move || build_preview(&path))
        .await
        .map_err(|_| "Could not load file preview.".to_string())?
}

fn build_preview(path: &str) -> Result<FilePreview, String> {
    let metadata = validate_shortcut_file(path)?;
    let size_bytes = metadata.len();
    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|dur| u64::try_from(dur.as_millis()).ok());
    let extension = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if is_text_extension(&extension) {
        if let Some((text, truncated)) = read_text_preview(path, size_bytes) {
            return Ok(FilePreview {
                kind: "text",
                src: None,
                text: Some(text),
                truncated,
                size_bytes,
                modified_ms,
                extension,
            });
        }
    }

    if let Some(src) = read_thumbnail(path, PREVIEW_THUMB_PX)
        .or_else(|| preview_image_fallback(path, &extension, size_bytes))
    {
        return Ok(FilePreview {
            kind: "image",
            src: Some(src),
            text: None,
            truncated: false,
            size_bytes,
            modified_ms,
            extension,
        });
    }

    Ok(FilePreview {
        kind: "binary",
        src: None,
        text: None,
        truncated: false,
        size_bytes,
        modified_ms,
        extension,
    })
}

fn is_text_extension(ext: &str) -> bool {
    matches!(
        ext,
        "txt"
            | "md"
            | "markdown"
            | "json"
            | "jsonc"
            | "js"
            | "jsx"
            | "ts"
            | "tsx"
            | "py"
            | "rs"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "java"
            | "go"
            | "dart"
            | "cs"
            | "css"
            | "scss"
            | "html"
            | "htm"
            | "xml"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "env"
            | "log"
            | "csv"
            | "tsv"
            | "sql"
            | "sh"
            | "bash"
            | "ps1"
            | "bat"
            | "cmd"
            | "gitignore"
    )
}

fn read_text_preview(path: &str, file_size: u64) -> Option<(String, bool)> {
    let file = std::fs::File::open(path).ok()?;
    let mut buf = Vec::with_capacity(MAX_TEXT_PREVIEW_BYTES.min(file_size as usize));
    file.take((MAX_TEXT_PREVIEW_BYTES + 1) as u64).read_to_end(&mut buf).ok()?;
    let hit_byte_limit = buf.len() > MAX_TEXT_PREVIEW_BYTES;
    let slice = if hit_byte_limit { &buf[..MAX_TEXT_PREVIEW_BYTES] } else { &buf };
    if slice.contains(&0) {
        return None;
    }
    let valid_end = match std::str::from_utf8(slice) {
        Ok(_) => slice.len(),
        Err(error) => {
            if error.error_len().is_some() {
                return None;
            }
            error.valid_up_to()
        }
    };
    let text_slice = std::str::from_utf8(&slice[..valid_end]).ok()?;
    let mut lines = Vec::new();
    let mut has_more_lines = false;
    for (idx, line) in text_slice.lines().enumerate() {
        if idx >= MAX_TEXT_PREVIEW_LINES {
            has_more_lines = true;
            break;
        }
        lines.push(line);
    }
    let truncated = hit_byte_limit
        || has_more_lines
        || valid_end < slice.len()
        || file_size > MAX_TEXT_PREVIEW_BYTES as u64;
    Some((lines.join("\n"), truncated))
}

fn read_thumbnail(path: &str, max_size: u32) -> Option<String> {
    use windows::Storage::{
        FileProperties::{ThumbnailMode, ThumbnailType},
        StorageFile,
        Streams::DataReader,
    };
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    let _apartment = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.ok().map(|_| Apartment);
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path)).ok()?.get().ok()?;
    let thumb = file
        .GetScaledImageAsThumbnailAsyncOverloadDefaultOptions(ThumbnailMode::SingleItem, max_size)
        .ok()?
        .get()
        .ok()?;
    if thumb.Type().ok()? != ThumbnailType::Image {
        return None;
    }
    let mime = thumb.ContentType().ok()?.to_string();
    if !matches!(
        mime.as_str(),
        "image/png" | "image/jpeg" | "image/bmp" | "image/gif" | "image/webp"
    ) {
        return None;
    }
    let size = thumb.Size().ok()?;
    if size == 0 || size > MAX_THUMB_BYTES {
        return None;
    }
    let reader = DataReader::CreateDataReader(&thumb.GetInputStreamAt(0).ok()?).ok()?;
    if reader.LoadAsync(size as u32).ok()?.get().ok()? != size as u32 {
        return None;
    }
    let mut bytes = vec![0; size as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

// Small PNGs already fit the preview budget when a shell provider is unavailable.
fn small_png(path: &str) -> Option<String> {
    let path = Path::new(path);
    if !path.is_absolute() || !path.extension()?.eq_ignore_ascii_case("png") {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let mut header = [0u8; 24];
    file.read_exact(&mut header).ok()?;
    if &header[..8] != b"\x89PNG\r\n\x1a\n" || &header[12..16] != b"IHDR" {
        return None;
    }
    for field in header[16..24].chunks_exact(4) {
        if !(1..=256).contains(&u32::from_be_bytes(field.try_into().ok()?)) {
            return None;
        }
    }
    let mut bytes = header.to_vec();
    file.take(MAX_THUMB_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_THUMB_BYTES)
        .then(|| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

// Bounded image fallback when shell thumbnail provider is unavailable during full preview.
fn preview_image_fallback(path: &str, ext: &str, size_bytes: u64) -> Option<String> {
    let limit = if ext == "svg" { MAX_SVG_FALLBACK_BYTES } else { MAX_IMAGE_FALLBACK_BYTES };
    if size_bytes == 0 || size_bytes > limit as u64 {
        return None;
    }
    let mime = match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        _ => return None,
    };
    let mut bytes = Vec::with_capacity(size_bytes as usize);
    std::fs::File::open(path)
        .ok()?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > limit || !matches_image_magic(ext, &bytes) {
        return None;
    }
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn matches_image_magic(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(b"\xFF\xD8\xFF"),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "bmp" => bytes.starts_with(b"BM"),
        "ico" => bytes.starts_with(b"\x00\x00\x01\x00"),
        "svg" => std::str::from_utf8(bytes)
            .ok()
            .is_some_and(|text| text.contains("<svg") && !text.contains("<!ENTITY")),
        _ => false,
    }
}

#[cfg(test)]
mod preview_tests {
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn windows_can_prepare_both_file_and_folder_for_drag_out() {
        use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        unsafe { OleInitialize(None).unwrap() };
        let results = [root.join("icons"), root.join("Cargo.toml")].map(|path| {
            super::shortcut_data_object(path.to_str().unwrap()).map(drop)
        });
        unsafe { OleUninitialize() };
        for result in results {
            result.unwrap();
        }
    }

    fn unique_temp_path(name: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("notch_preview_{nanos}_{name}"))
    }

    #[test]
    fn small_png_previews_without_a_shell_thumbnail() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/128x128.png");
        let list_thumb = tauri::async_runtime::block_on(super::shortcut_thumbnail(path.display().to_string(), None));
        assert!(list_thumb.is_some_and(|src| src.starts_with("data:image/")));
        let card_thumb = tauri::async_runtime::block_on(super::shortcut_thumbnail(path.display().to_string(), Some(224)));
        assert!(card_thumb.is_some_and(|src| src.starts_with("data:image/")));
    }

    #[test]
    fn shortcut_preview_returns_image_for_small_png() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/128x128.png");
        let preview = tauri::async_runtime::block_on(super::shortcut_preview(path.display().to_string())).unwrap();
        assert_eq!(preview.kind, "image");
        assert!(preview.src.is_some_and(|src| src.starts_with("data:image/")));
        assert!(preview.size_bytes > 0);
    }

    #[test]
    fn shortcut_preview_reads_bounded_text_and_rejects_binary_nul() {
        let txt_path = unique_temp_path("sample.ts");
        let many_lines = (1..=60).map(|i| format!("const line{i} = {i};")).collect::<Vec<_>>().join("\n");
        fs::write(&txt_path, &many_lines).unwrap();
        let preview = tauri::async_runtime::block_on(super::shortcut_preview(txt_path.display().to_string())).unwrap();
        let _ = fs::remove_file(&txt_path);
        assert_eq!(preview.kind, "text");
        assert!(preview.truncated);
        let text = preview.text.unwrap();
        assert_eq!(text.lines().count(), super::MAX_TEXT_PREVIEW_LINES);

        let bin_path = unique_temp_path("fake.log");
        fs::write(&bin_path, b"abc\x00def").unwrap();
        let bin_preview = tauri::async_runtime::block_on(super::shortcut_preview(bin_path.display().to_string())).unwrap();
        let _ = fs::remove_file(&bin_path);
        assert_eq!(bin_preview.kind, "binary");
        assert!(bin_preview.text.is_none());
    }

    #[test]
    fn shortcut_preview_reports_missing_or_directory_paths() {
        let missing = unique_temp_path("does_not_exist.txt");
        let err = tauri::async_runtime::block_on(super::shortcut_preview(missing.display().to_string())).unwrap_err();
        assert!(err.contains("missing"));

        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).display().to_string();
        assert!(super::validate_shortcut_path(&dir).unwrap().is_dir());
        let dir_err = tauri::async_runtime::block_on(super::shortcut_preview(dir)).unwrap_err();
        assert!(dir_err.contains("Drop a file"));
    }
}
