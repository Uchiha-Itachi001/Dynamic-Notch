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
const CF_BITMAP: u32 = 2;
const CF_DIB: u32 = 8;
const CF_DIBV5: u32 = 17;
const BI_RGB: u32 = 0;
const BI_BITFIELDS: u32 = 3;
const MAX_PIXELS_BYTES: usize = 96 * 1024 * 1024;
const MAX_DIMENSION: u32 = 16384;
const MAX_PIXELS: u64 = 25_000_000;

fn format_id(name: &str) -> u32 {
    let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
}

fn can_include_history_disabled(data: Option<&[u8]>) -> bool {
    let Some(bytes) = data else { return false };
    if bytes.len() >= 4 {
        return u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == 0;
    }
    !bytes.is_empty() && bytes.iter().all(|&b| b == 0)
}

fn should_exclude_clipboard<F, R>(mut available: F, mut read: R) -> bool
where
    F: FnMut(&str) -> bool,
    R: FnMut(&str) -> Option<Vec<u8>>,
{
    if ["ExcludeClipboardContentFromMonitorProcessing", "Clipboard Viewer Ignore", "DisableClipboardHistory"]
        .into_iter()
        .any(|name| available(name))
    {
        return true;
    }
    available("CanIncludeInClipboardHistory")
        && can_include_history_disabled(read("CanIncludeInClipboardHistory").as_deref())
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
        if pid == 0 { return true; } // Transient snipping overlay window may close immediately after capture.
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut name = [0u16; 1024];
        let mut size = name.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_FORMAT(0), windows::core::PWSTR(name.as_mut_ptr()), &mut size);
        let _ = CloseHandle(process);
        if ok.is_err() { return false; }
        let path = String::from_utf16_lossy(&name[..size as usize]).to_ascii_lowercase();
        matches!(path.rsplit('\\').next(), Some("snippingtool.exe" | "screenclippinghost.exe" |
            "screensketch.exe" | "screenclip.exe" | "sharex.exe" | "greenshot.exe" | "snipaste.exe" |
            "lightshot.exe" | "flameshot.exe" | "picpick.exe" | "gamebar.exe"))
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

fn read_le_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn read_le_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn read_le_i32(bytes: &[u8], offset: usize) -> Option<i32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(i32::from_le_bytes(slice))
}

fn scale_channel(pixel: u32, mask: u32) -> u8 {
    if mask == 0 { return 0; }
    let shift = mask.trailing_zeros();
    let shifted = (pixel & mask) >> shift;
    let max_val = mask >> shift;
    if max_val == 255 { return shifted as u8; }
    if max_val == 0 { return 0; }
    ((u64::from(shifted) * 255 + (u64::from(max_val) / 2)) / u64::from(max_val)) as u8
}

fn decode_dib_manual(bytes: &[u8]) -> Result<image::DynamicImage, Box<dyn std::error::Error>> {
    let header_size = read_le_u32(bytes, 0).ok_or("Short DIB header")? as usize;
    if header_size < 40 || header_size > bytes.len() {
        return Err("Unsupported DIB header size".into());
    }
    let width_i32 = read_le_i32(bytes, 4).ok_or("Missing width")?;
    let height_i32 = read_le_i32(bytes, 8).ok_or("Missing height")?;
    if width_i32 <= 0 || height_i32 == 0 {
        return Err("Invalid DIB dimensions".into());
    }
    let width = width_i32 as u32;
    let height = height_i32.unsigned_abs();
    if width > MAX_DIMENSION || height > MAX_DIMENSION || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("DIB exceeds dimension limits".into());
    }
    let top_down = height_i32 < 0;
    let bpp = read_le_u16(bytes, 14).ok_or("Missing bit depth")?;
    let compression = read_le_u32(bytes, 16).ok_or("Missing compression")?;
    let clr_used = read_le_u32(bytes, 32).unwrap_or(0) as usize;
    if compression != BI_RGB && compression != BI_BITFIELDS {
        return Err("Unsupported DIB compression".into());
    }
    if bpp != 24 && bpp != 32 {
        return Err("Unsupported DIB bpp".into());
    }

    let mut extra_masks = 0usize;
    let (r_mask, g_mask, b_mask, a_mask) = if compression == BI_BITFIELDS && bpp == 32 {
        if header_size >= 56 {
            (
                read_le_u32(bytes, 40).unwrap_or(0x00ff_0000),
                read_le_u32(bytes, 44).unwrap_or(0x0000_ff00),
                read_le_u32(bytes, 48).unwrap_or(0x0000_00ff),
                read_le_u32(bytes, 52).unwrap_or(0),
            )
        } else if header_size >= 52 {
            (
                read_le_u32(bytes, 40).unwrap_or(0x00ff_0000),
                read_le_u32(bytes, 44).unwrap_or(0x0000_ff00),
                read_le_u32(bytes, 48).unwrap_or(0x0000_00ff),
                0,
            )
        } else {
            extra_masks = 12;
            (
                read_le_u32(bytes, header_size).ok_or("Missing R mask")?,
                read_le_u32(bytes, header_size + 4).ok_or("Missing G mask")?,
                read_le_u32(bytes, header_size + 8).ok_or("Missing B mask")?,
                0,
            )
        }
    } else if header_size >= 56 && bpp == 32 {
        (
            0x00ff_0000,
            0x0000_ff00,
            0x0000_00ff,
            read_le_u32(bytes, 52).unwrap_or(0xff00_0000),
        )
    } else {
        (0x00ff_0000, 0x0000_ff00, 0x0000_00ff, if bpp == 32 { 0xff00_0000 } else { 0 })
    };

    let row_stride = ((width as usize * usize::from(bpp) + 31) / 32) * 4;
    let pixel_bytes = row_stride.checked_mul(height as usize).ok_or("DIB overflow")?;
    let palette_bytes = clr_used.saturating_mul(4);
    let mut pixel_start = header_size + extra_masks;
    if pixel_start + palette_bytes + pixel_bytes <= bytes.len() {
        pixel_start += palette_bytes;
    }
    if pixel_start + pixel_bytes > bytes.len() {
        return Err("Truncated DIB pixel buffer".into());
    }

    let mut rgba = vec![0u8; (width as usize) * (height as usize) * 4];
    let mut any_alpha = false;
    for y in 0..height as usize {
        let src_y = if top_down { y } else { height as usize - 1 - y };
        let src_row = &bytes[pixel_start + src_y * row_stride..pixel_start + (src_y + 1) * row_stride];
        let dst_row = &mut rgba[y * (width as usize) * 4..(y + 1) * (width as usize) * 4];
        if bpp == 32 {
            for x in 0..width as usize {
                let raw = u32::from_le_bytes([
                    src_row[x * 4],
                    src_row[x * 4 + 1],
                    src_row[x * 4 + 2],
                    src_row[x * 4 + 3],
                ]);
                let alpha = if a_mask == 0 { 255 } else { scale_channel(raw, a_mask) };
                if a_mask != 0 && alpha != 0 { any_alpha = true; }
                dst_row[x * 4] = scale_channel(raw, r_mask);
                dst_row[x * 4 + 1] = scale_channel(raw, g_mask);
                dst_row[x * 4 + 2] = scale_channel(raw, b_mask);
                dst_row[x * 4 + 3] = alpha;
            }
        } else {
            for x in 0..width as usize {
                dst_row[x * 4] = src_row[x * 3 + 2];
                dst_row[x * 4 + 1] = src_row[x * 3 + 1];
                dst_row[x * 4 + 2] = src_row[x * 3];
                dst_row[x * 4 + 3] = 255;
            }
            any_alpha = true;
        }
    }
    // Windows GDI screenshots often leave the 4th byte zeroed in 32-bit BI_RGB DIBs.
    if !any_alpha {
        for pixel in rgba.chunks_exact_mut(4) { pixel[3] = 255; }
    }
    let buffer = image::RgbaImage::from_raw(width, height, rgba).ok_or("Invalid RGBA dimensions")?;
    Ok(image::DynamicImage::ImageRgba8(buffer))
}

fn decode_dib(bytes: &[u8]) -> Result<image::DynamicImage, Box<dyn std::error::Error>> {
    if let Ok(img) = decode_dib_manual(bytes) {
        return Ok(img);
    }
    images::decode(image::codecs::bmp::BmpDecoder::new_without_file_header(Cursor::new(bytes))?)
}

fn encode_cf_dib(img: &image::DynamicImage) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    if w == 0 || h == 0 || w > MAX_DIMENSION || h > MAX_DIMENSION {
        return Err("Invalid image dimensions.".into());
    }
    let row_bytes = (w as usize) * 4;
    let total_pixels = row_bytes.checked_mul(h as usize).ok_or("Image too large.")?;
    let mut dib = Vec::with_capacity(40 + total_pixels);
    dib.extend_from_slice(&40u32.to_le_bytes());
    dib.extend_from_slice(&(w as i32).to_le_bytes());
    dib.extend_from_slice(&(h as i32).to_le_bytes()); // Bottom-up DIB maximizes Windows app compatibility.
    dib.extend_from_slice(&1u16.to_le_bytes());
    dib.extend_from_slice(&32u16.to_le_bytes());
    dib.extend_from_slice(&BI_RGB.to_le_bytes());
    dib.extend_from_slice(&(total_pixels as u32).to_le_bytes());
    dib.extend_from_slice(&[0u8; 16]);
    for y in (0..h as usize).rev() {
        for x in 0..w as usize {
            let p = rgba.get_pixel(x as u32, y as u32).0;
            dib.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    Ok(dib)
}

fn read_hbitmap_dib() -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, GetDIBits, GetObjectW,
        HBITMAP,
    };
    unsafe {
        let handle = GetClipboardData(CF_BITMAP);
        if handle.is_null() { return None; }
        let hbm = HBITMAP(handle);
        let mut bm = BITMAP::default();
        if GetObjectW(hbm.into(), std::mem::size_of::<BITMAP>() as i32, Some((&raw mut bm).cast())) == 0 {
            return None;
        }
        let w = bm.bmWidth;
        let h = bm.bmHeight;
        if w <= 0 || h <= 0 || w as u32 > MAX_DIMENSION || h as u32 > MAX_DIMENSION
            || u64::from(w as u32) * u64::from(h as u32) > MAX_PIXELS
        {
            return None;
        }
        let pixel_bytes = (w as usize).checked_mul(4)?.checked_mul(h as usize)?;
        if 40 + pixel_bytes > MAX_PIXELS_BYTES { return None; }
        let hdc = CreateCompatibleDC(None);
        if hdc.is_invalid() { return None; }
        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: 40,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut dib = vec![0u8; 40 + pixel_bytes];
        dib[0..4].copy_from_slice(&40u32.to_le_bytes());
        dib[4..8].copy_from_slice(&w.to_le_bytes());
        dib[8..12].copy_from_slice(&(-h).to_le_bytes());
        dib[12..14].copy_from_slice(&1u16.to_le_bytes());
        dib[14..16].copy_from_slice(&32u16.to_le_bytes());
        let rows = GetDIBits(hdc, hbm, 0, h as u32, Some(dib[40..].as_mut_ptr().cast()), &raw mut bi, DIB_RGB_COLORS);
        let _ = DeleteDC(hdc);
        if rows == 0 { return None; }
        Some(dib)
    }
}

fn save_image(root: &Path, bytes: Vec<u8>, png: bool) -> Result<(String, String), Box<dyn std::error::Error>> {
    let image = if png {
        images::decode(image::codecs::png::PngDecoder::new(Cursor::new(bytes))?)?
    } else {
        decode_dib(&bytes)?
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
    let available = |id: u32| id != 0 && unsafe { IsClipboardFormatAvailable(id) } != 0;
    if should_exclude_clipboard(|name| available(format_id(name)), |name| read_bytes(format_id(name), 4)) {
        return result;
    }
    if rich == Some(true) {
        let png = format_id("PNG");
        let image_png = format_id("image/png");
        let png_fmt = [png, image_png].into_iter().find(|&id| available(id));
        let dib_fmt = [CF_DIBV5, CF_DIB].into_iter().find(|&id| available(id));
        if png_fmt.is_some() || dib_fmt.is_some() || available(CF_BITMAP) {
            let screenshot = screenshot_owner();
            let png_bytes = png_fmt.and_then(|id| read_bytes(id, MAX_PIXELS_BYTES));
            let dib_bytes = dib_fmt.and_then(|id| read_bytes(id, MAX_PIXELS_BYTES))
                .or_else(|| if png_bytes.is_none() { read_hbitmap_dib() } else { None });
            result.sequence = unsafe { GetClipboardSequenceNumber() };
            drop(guard);
            let saved = clip_dir(&app).ok().and_then(|dir| {
                png_bytes.and_then(|data| save_image(&dir, data, true).ok())
                    .or_else(|| dib_bytes.and_then(|data| save_image(&dir, data, false).ok()))
            });
            if let Some((key, dimensions)) = saved {
                result.image_key = Some(key);
                result.screenshot = screenshot;
                result.text = Some(dimensions);
            } else { result.warning = Some("Image skipped. Check format, disk space or the 10 MB PNG limit.".into()); }
            return result;
        }
        if available(CF_HDROP) {
            result.paths = read_files().unwrap_or_default();
            if result.paths.is_empty() { result.warning = Some("Choose up to 32 files per copy.".into()); }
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

fn write_global_clipboard_bytes(format: u32, data: &[u8]) -> bool {
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        System::{DataExchange::SetClipboardData, Memory::{GlobalAlloc, GMEM_MOVEABLE}},
    };
    if format == 0 || data.is_empty() { return false; }
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, data.len());
        if handle.is_null() { return false; }
        let ptr = GlobalLock(handle).cast::<u8>();
        if ptr.is_null() {
            GlobalFree(handle);
            return false;
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
        GlobalUnlock(handle);
        if SetClipboardData(format, handle).is_null() {
            GlobalFree(handle);
            return false;
        }
        true
    }
}

#[tauri::command(async)]
pub fn clipboard_copy_image(window: WebviewWindow, app: AppHandle, key: String) -> Result<(), String> {
    use windows_sys::Win32::System::DataExchange::EmptyClipboard;
    if !valid_key(&key) { return Err("Invalid image id.".into()); }
    let png_bytes = fs::read(clip_dir(&app)?.join(format!("{key}.png"))).map_err(|_| "Image no longer available.")?;
    let decoder = image::codecs::png::PngDecoder::new(Cursor::new(&png_bytes)).map_err(|e| e.to_string())?;
    let img = images::decode(decoder).map_err(|e| e.to_string())?;
    let dib_bytes = encode_cf_dib(&img).map_err(|e| e.to_string())?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let png_fmt = format_id("PNG");
    unsafe {
        if OpenClipboard(hwnd.0) == 0 { return Err("Clipboard busy. Try again.".into()); }
        let _guard = ClipboardGuard;
        if EmptyClipboard() == 0 { return Err("Cannot copy image.".into()); }
        let copied_dib = write_global_clipboard_bytes(CF_DIB, &dib_bytes);
        let copied_png = write_global_clipboard_bytes(png_fmt, &png_bytes);
        if copied_dib || copied_png { return Ok(()); }
    }
    Err("Cannot copy image.".into())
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

    #[test]
    fn can_include_flag_only_excludes_when_zero() {
        assert!(!should_exclude_clipboard(|name| name == "CanIncludeInClipboardHistory", |_| Some(1u32.to_le_bytes().to_vec())));
        assert!(should_exclude_clipboard(|name| name == "CanIncludeInClipboardHistory", |_| Some(0u32.to_le_bytes().to_vec())));
        assert!(should_exclude_clipboard(|name| name == "ExcludeClipboardContentFromMonitorProcessing", |_| None));
    }

    #[test]
    fn cf_dibv5_bitfields_and_cf_dib_roundtrip_pixel_data() {
        let mut v5 = Vec::new();
        v5.extend_from_slice(&124u32.to_le_bytes()); // biSize = BITMAPV5HEADER
        v5.extend_from_slice(&2i32.to_le_bytes()); // width
        v5.extend_from_slice(&(-1i32).to_le_bytes()); // top-down height = 1
        v5.extend_from_slice(&1u16.to_le_bytes()); // planes
        v5.extend_from_slice(&32u16.to_le_bytes()); // bpp
        v5.extend_from_slice(&BI_BITFIELDS.to_le_bytes());
        v5.extend_from_slice(&8u32.to_le_bytes()); // biSizeImage
        v5.extend_from_slice(&[0u8; 16]);
        v5.extend_from_slice(&0x00ff_0000u32.to_le_bytes()); // R
        v5.extend_from_slice(&0x0000_ff00u32.to_le_bytes()); // G
        v5.extend_from_slice(&0x0000_00ffu32.to_le_bytes()); // B
        v5.extend_from_slice(&0xff00_0000u32.to_le_bytes()); // A
        v5.resize(124, 0);
        // Top-down pixels (BGRA): red opaque, blue semi-transparent
        v5.extend_from_slice(&[0x00, 0x00, 0xff, 0xff, 0xff, 0x20, 0x10, 0x80]);

        let decoded = decode_dib(&v5).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (2, 1));
        assert_eq!(decoded.get_pixel(0, 0).0, [0xff, 0x00, 0x00, 0xff]);
        assert_eq!(decoded.get_pixel(1, 0).0, [0x10, 0x20, 0xff, 0x80]);

        let dib = encode_cf_dib(&image::DynamicImage::ImageRgba8(decoded.clone())).unwrap();
        let roundtrip = decode_dib(&dib).unwrap().to_rgba8();
        assert_eq!(roundtrip, decoded);
    }
}
