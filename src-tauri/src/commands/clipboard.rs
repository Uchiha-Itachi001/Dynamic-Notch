use serde::Serialize;
use windows_sys::Win32::System::{
    DataExchange::{
        CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
        OpenClipboard, RegisterClipboardFormatW,
    },
    Memory::{GlobalLock, GlobalSize, GlobalUnlock},
};

const CF_UNICODETEXT: u32 = 13;
const MAX_CHARS: usize = 4096;

#[derive(Serialize)]
pub struct Snapshot {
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

#[tauri::command]
pub fn clipboard_snapshot(since: Option<u32>) -> Snapshot {
    // Establish a baseline at opt-in. Never import a pre-existing clipboard.
    let sequence = unsafe { GetClipboardSequenceNumber() };
    let mut result = Snapshot { sequence, text: None };
    let Some(previous) = since else { return result };
    if previous == sequence || sequence == 0 {
        return result;
    }
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            result.sequence = previous; // another process has the clipboard open, retry later
            return result;
        }
        let _guard = ClipboardGuard;
        result.sequence = GetClipboardSequenceNumber();
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return result;
        }
        for name in [
            "ExcludeClipboardContentFromMonitorProcessing",
            "CanIncludeInClipboardHistory",
            "Clipboard Viewer Ignore",
            "DisableClipboardHistory",
        ] {
            let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
            let format = RegisterClipboardFormatW(wide.as_ptr());
            if format == 0 || IsClipboardFormatAvailable(format) != 0 {
                return result;
            }
        }
        let handle = GetClipboardData(CF_UNICODETEXT);
        if !handle.is_null() {
            let len = (GlobalSize(handle) / 2).min(MAX_CHARS + 1);
            let ptr = GlobalLock(handle).cast::<u16>();
            if !ptr.is_null() {
                // Read only inside the locked allocation, including the terminator.
                result.text = decode_text(std::slice::from_raw_parts(ptr, len));
                GlobalUnlock(handle);
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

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
