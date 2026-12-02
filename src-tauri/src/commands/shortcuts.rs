use std::path::Path;
use tauri::{Emitter, WebviewWindow};
use windows::core::{w, HSTRING};
use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

#[tauri::command]
pub async fn shortcut_file(path: String, open: bool) -> Result<(), String> {
    let file = Path::new(&path);
    if !file.is_absolute() || path.contains('\0') {
        return Err("Choose a file from File Explorer.".into());
    }
    let metadata = std::fs::metadata(file).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "File missing. Locate it again or remove the shortcut.".to_string(),
        _ => "File unavailable. Check the drive or access permissions.".to_string(),
    })?;
    if !metadata.is_file() { return Err("Drop a file from File Explorer.".into()); }
    if open {
        let result = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(path), None, None, SW_SHOWNORMAL) };
        if result.0 as isize <= 32 { return Err("Windows could not open this file. Check its default app.".into()); }
    }
    Ok(())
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
