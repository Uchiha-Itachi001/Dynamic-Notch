use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use super::notch_geometry::{NotchRegion, polygon_contains};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMNCRP_DISABLED,
    DWMWA_NCRENDERING_POLICY, DWMWA_TRANSITIONS_FORCEDISABLED,
};
use windows::Win32::Graphics::Gdi::{CombineRgn, CreatePolygonRgn, CreateRectRgn, DeleteObject, SetWindowRgn, ALTERNATE, RGN_OR};
use windows::Win32::System::Power::{RegisterPowerSettingNotification, UnregisterPowerSettingNotification, HPOWERNOTIFY};
use windows::Win32::System::SystemServices::{GUID_ACDC_POWER_SOURCE, GUID_BATTERY_PERCENTAGE_REMAINING};
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_SHIFT, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, GetWindowLongW, PostMessageW, RegisterWindowMessageW,
    SetWindowLongW, SetWindowPos, SetWindowTextW, ShowWindow,
    GWL_EXSTYLE, GWL_STYLE, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    DEVICE_NOTIFY_WINDOW_HANDLE, PBT_APMPOWERSTATUSCHANGE, PBT_POWERSETTINGCHANGE, WM_APP,
    WM_DPICHANGED, WM_NCDESTROY, WM_POWERBROADCAST,
    SM_CXSCREEN, SM_CYSCREEN, SW_HIDE, SW_SHOWNOACTIVATE, WM_DISPLAYCHANGE,
    WS_BORDER, WS_CAPTION, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX,
    WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
};

#[derive(Clone, Copy, Debug)]
#[allow(dead_code)]
pub struct NotchWindowConfig {
    pub hwnd: isize,
    pub monitor_x: i32,
    pub monitor_y: i32,
    pub monitor_w: i32,
    pub monitor_h: i32,
    pub scale_factor: f64,
}

static NOTCH_CONFIG: Mutex<Option<NotchWindowConfig>> = Mutex::new(None);
static IS_EXPANDED: AtomicBool = AtomicBool::new(false);
static IS_PEEK: AtomicBool = AtomicBool::new(false);
static IS_FULLSCREEN_SUPPRESSED: AtomicBool = AtomicBool::new(false);
static IS_HOVERED: AtomicBool = AtomicBool::new(false);
struct SurfaceGeometry {
    region: NotchRegion,
    scale: f64,
    hit_polygons: OnceLock<Vec<Vec<(i32, i32)>>>,
}

static NOTCH_REGIONS: Mutex<Vec<SurfaceGeometry>> = Mutex::new(Vec::new());
const WM_UPDATE_NOTCH_WINDOW: u32 = WM_APP + 0x3a;
static WINDOW_UPDATE_PENDING: AtomicBool = AtomicBool::new(false);
static WINDOW_HIDDEN_FOR_FULLSCREEN: AtomicBool = AtomicBool::new(false);
static FALLBACK_DISPATCH: OnceLock<AppHandle> = OnceLock::new();
static TASKBAR_CREATED_MSG: OnceLock<u32> = OnceLock::new();
static SETTINGS_OPEN_LOCK: Mutex<()> = Mutex::new(());
static HOVER_WATCHER_ACTIVE: AtomicBool = AtomicBool::new(false);
static PEEK_VKEY: AtomicU16 = AtomicU16::new(VK_SHIFT.0);

struct PowerNotifications {
    app: AppHandle,
    subscriptions: Vec<HPOWERNOTIFY>,
}

impl Drop for PowerNotifications {
    fn drop(&mut self) {
        for &subscription in &self.subscriptions {
            let _ = unsafe { UnregisterPowerSettingNotification(subscription) };
        }
    }
}

unsafe extern "system" fn notch_subclass_proc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    subclass_id: usize,
    refdata: usize,
) -> windows::Win32::Foundation::LRESULT {
    match msg {
        WM_UPDATE_NOTCH_WINDOW => {
            apply_pending_window_update(hwnd);
            LRESULT(0)
        }
        WM_DISPLAYCHANGE => {
            // Dock and graphics drivers can settle on a new primary display after sign-in.
            let result = windows::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam);
            fit_primary_display(hwnd, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
            result
        }
        WM_DPICHANGED => {
            let result = windows::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam);
            if let Some(scale) = scale_factor_from_dpi_wparam(wparam.0) {
                if let Ok(mut guard) = NOTCH_CONFIG.lock() {
                    if let Some(config) = guard.as_mut() {
                        config.scale_factor = scale;
                    }
                }
            }
            fit_primary_display(hwnd, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
            result
        }
        // Prevent Windows DWM from painting non-client caption bar on window focus/activation
        windows::Win32::UI::WindowsAndMessaging::WM_NCACTIVATE => {
            windows::Win32::Foundation::LRESULT(1)
        }
        windows::Win32::UI::WindowsAndMessaging::WM_NCPAINT => {
            windows::Win32::Foundation::LRESULT(0)
        }
        windows::Win32::UI::WindowsAndMessaging::WM_SETTEXT => {
            windows::Win32::Foundation::LRESULT(1)
        }
        windows::Win32::UI::WindowsAndMessaging::WM_ERASEBKGND => {
            windows::Win32::Foundation::LRESULT(1)
        }
        WM_POWERBROADCAST => {
            if matches!(wparam.0 as u32, PBT_APMPOWERSTATUSCHANGE | PBT_POWERSETTINGCHANGE) {
                let app = &(*(refdata as *const PowerNotifications)).app;
                let _ = app.emit_to("main", "power-status-changed", super::system_metrics::get_power_status());
            }
            windows::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam)
        }
        WM_NCDESTROY => {
            let _ = windows::Win32::UI::Shell::RemoveWindowSubclass(hwnd, Some(notch_subclass_proc), subclass_id);
            drop(Box::from_raw(refdata as *mut PowerNotifications));
            windows::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam)
        }
        _ => {
            // Re-assert topmost after Explorer creates or restarts the taskbar at sign-in.
            if TASKBAR_CREATED_MSG.get().copied().is_some_and(|registered| registered != 0 && msg == registered) {
                restore_topmost(hwnd);
                let _ = queue_window_update();
            }
            windows::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam)
        }
    }
}

fn scale_factor_from_dpi_wparam(wparam: usize) -> Option<f64> {
    let dpi_x = (wparam & 0xffff) as f64;
    (dpi_x.is_finite() && dpi_x > 0.0).then_some(dpi_x / 96.0)
}

fn restore_topmost(hwnd: HWND) {
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

fn fit_primary_display(hwnd: HWND, width: i32, height: i32) {
    if width <= 0 || height <= 0 { return; }
    // The primary display's origin is (0, 0) in virtual screen coordinates.
    if unsafe { SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, width, height, SWP_NOACTIVATE) }.is_ok() {
        if let Ok(mut guard) = NOTCH_CONFIG.lock() {
            if let Some(config) = guard.as_mut() {
                config.monitor_x = 0;
                config.monitor_y = 0;
                config.monitor_w = width;
                config.monitor_h = height;
            }
        }
        let _ = queue_window_update();
    }
}

pub fn init_window(
    hwnd: HWND,
    app: AppHandle,
    monitor_x: i32,
    monitor_y: i32,
    monitor_w: i32,
    monitor_h: i32,
    scale_factor: f64,
) {
    let config = NotchWindowConfig {
        hwnd: hwnd.0 as isize,
        monitor_x,
        monitor_y,
        monitor_w,
        monitor_h,
        scale_factor,
    };

    if let Ok(mut guard) = NOTCH_CONFIG.lock() {
        *guard = Some(config);
    }

    unsafe {
        // Strip caption, borders, sysmenu, maximize/minimize boxes
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let clean = (style
            & !(WS_CAPTION.0
                | WS_SYSMENU.0
                | WS_BORDER.0
                | WS_THICKFRAME.0
                | WS_MINIMIZEBOX.0
                | WS_MAXIMIZEBOX.0))
            | WS_POPUP.0
            | WS_VISIBLE.0;
        SetWindowLongW(hwnd, GWL_STYLE, clean as i32);

        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let clean_ex = (ex_style & !WS_EX_APPWINDOW.0) | WS_EX_TOOLWINDOW.0;
        SetWindowLongW(hwnd, GWL_EXSTYLE, clean_ex as i32);

        // Disable DWM non-client rendering policy and transition animations
        let policy = DWMNCRP_DISABLED.0 as u32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_NCRENDERING_POLICY,
            &policy as *const _ as *const _,
            std::mem::size_of::<u32>() as u32,
        );

        let disable_trans: u32 = 1;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &disable_trans as *const _ as *const _,
            std::mem::size_of::<u32>() as u32,
        );

        // 100% transparent glass frame (-1 margins)
        let margins = MARGINS {
            cxLeftWidth: -1,
            cxRightWidth: -1,
            cyTopHeight: -1,
            cyBottomHeight: -1,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

        // Blank window title
        let empty_title: Vec<u16> = vec![0];
        let _ = SetWindowTextW(hwnd, windows::core::PCWSTR(empty_title.as_ptr()));

        TASKBAR_CREATED_MSG.get_or_init(|| RegisterWindowMessageW(windows::core::w!("TaskbarCreated")));
        let subscriptions = [GUID_ACDC_POWER_SOURCE, GUID_BATTERY_PERCENTAGE_REMAINING]
            .iter()
            .filter_map(|setting| RegisterPowerSettingNotification(
                HANDLE(hwnd.0), setting, DEVICE_NOTIFY_WINDOW_HANDLE,
            ).ok())
            .collect();
        // The subclass releases the context when the window is destroyed.
        let power = Box::into_raw(Box::new(PowerNotifications { app: app.clone(), subscriptions }));
        if !windows::Win32::UI::Shell::SetWindowSubclass(
            hwnd,
            Some(notch_subclass_proc),
            101,
            power as usize,
        ).as_bool() {
            drop(Box::from_raw(power));
            let _ = FALLBACK_DISPATCH.set(app);
        }

        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            monitor_x,
            monitor_y,
            monitor_w,
            monitor_h,
            SWP_FRAMECHANGED | SWP_NOACTIVATE,
        );

        apply_window_state(hwnd);
    }
}

pub fn set_expanded(expanded: bool) {
    IS_EXPANDED.store(expanded, Ordering::Relaxed);
    // Expansion changes the content, never the window's click-through policy.
}

pub fn set_regions(regions: Vec<NotchRegion>, scale_factor: f64) -> Result<(), String> {
    if regions.len() > 3 || regions.iter().any(|region| !region.is_valid())
        || !scale_factor.is_finite() || !(0.5..=8.0).contains(&scale_factor) {
        return Err("Invalid notch geometry".into());
    }
    if let Ok(mut config) = NOTCH_CONFIG.lock() {
        if let Some(config) = config.as_mut() { config.scale_factor = scale_factor; }
    }
    *NOTCH_REGIONS.lock().map_err(|_| "Notch geometry lock unavailable")? = regions.into_iter()
        .map(|region| SurfaceGeometry { region, scale: scale_factor, hit_polygons: OnceLock::new() })
        .collect();
    queue_window_update()
}

pub fn set_peek(peek: bool) {
    let prev = IS_PEEK.swap(peek, Ordering::Relaxed);
    if prev != peek {
        let _ = queue_window_update();
    }
}

pub fn set_hover_active(app: AppHandle, hovered: bool, peek_key: String) {
    let vkey = if peek_key == "Control" || peek_key == "Ctrl" { VK_CONTROL.0 } else { VK_SHIFT.0 };
    PEEK_VKEY.store(vkey, Ordering::Relaxed);
    IS_HOVERED.store(hovered, Ordering::Relaxed);
    start_hover_watcher(app);
}

pub fn start_hover_watcher(app: AppHandle) {
    // Keep one observer alive for outside clicks and key release, including
    // while Peek has temporarily removed the entire native region.
    if !HOVER_WATCHER_ACTIVE.swap(true, Ordering::AcqRel) {
        if std::thread::Builder::new().name("notch-interaction-watcher".into())
            .spawn(move || run_peek_watcher(app)).is_err() {
            HOVER_WATCHER_ACTIVE.store(false, Ordering::Release);
        }
    }
}

fn cursor_over_surface(pt: POINT) -> bool {
    let config = NOTCH_CONFIG.lock().ok().and_then(|guard| *guard);
    let Some(config) = config else { return false; };
    let x = pt.x - config.monitor_x;
    let y = pt.y - config.monitor_y;
    NOTCH_REGIONS.lock().map(|regions| regions.iter().any(|surface| {
        let region = &surface.region;
        let lx = x as f64 / surface.scale;
        let ly = y as f64 / surface.scale;
        // Fast AABB reject avoids heap Vec allocation and corner trig when cursor is away from the notch.
        if lx < region.x - region.ear_size - 2.0 || lx > region.x + region.width + region.ear_size + 2.0
            || ly < region.y - 2.0 || ly > region.y + region.height + 2.0
        {
            return false;
        }
        surface.hit_polygons.get_or_init(|| region.polygons(surface.scale)).iter().any(|polygon| polygon_contains(polygon, x, y))
    })).unwrap_or(false)
}

fn run_peek_watcher(app: AppHandle) {
    let mut was_pressed = unsafe {
        (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0
    };
    loop {
        if IS_FULLSCREEN_SUPPRESSED.load(Ordering::Relaxed) {
            if IS_PEEK.load(Ordering::Relaxed) {
                set_peek(false);
                let _ = app.emit("notch-peek-changed", false);
            }
            if IS_HOVERED.swap(false, Ordering::Relaxed) {
                let _ = app.emit("notch-hover-state", false);
            }
            was_pressed = false;
            std::thread::sleep(std::time::Duration::from_millis(120));
            continue;
        }
        let vkey = PEEK_VKEY.load(Ordering::Relaxed);
        let key_down = unsafe { (GetAsyncKeyState(vkey as i32) as u16 & 0x8000) != 0 };
        let pressed = unsafe {
            (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0
                || (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0
        };
        let expanded = IS_EXPANDED.load(Ordering::Relaxed);
        let peeking = IS_PEEK.load(Ordering::Relaxed);
        let mut pt = POINT::default();
        let sampled_at = Instant::now();
        let cursor_ok = unsafe { GetCursorPos(&mut pt).is_ok() };
        if cursor_ok {
            super::pip_attention::observe_mouse(pt, sampled_at);
        }
        let over = cursor_ok && cursor_over_surface(pt);
        let should_peek = key_down && (over || peeking);
        if should_peek != peeking {
            set_peek(should_peek);
            let _ = app.emit("notch-peek-changed", should_peek);
        }
        if IS_HOVERED.swap(over, Ordering::Relaxed) != over {
            let _ = app.emit("notch-hover-state", over);
        }
        // Observe the click without capturing it: the underlying application
        // receives this same press through the area outside our window region.
        if expanded && cursor_ok && !over && pressed && !was_pressed && !should_peek {
            let _ = app.emit("notch-outside-pointer-down", ());
        }
        was_pressed = pressed;
        std::thread::sleep(std::time::Duration::from_millis(if expanded || over || should_peek { 16 } else { 50 }));
    }
}

pub fn set_fullscreen_suppressed(suppressed: bool) {
    let prev = IS_FULLSCREEN_SUPPRESSED.swap(suppressed, Ordering::Relaxed);
    if prev != suppressed {
        super::audio_levels::wake_capture_worker();
        let _ = queue_window_update();
    }
}

pub fn is_fullscreen_suppressed() -> bool {
    IS_FULLSCREEN_SUPPRESSED.load(Ordering::Relaxed)
}

pub fn get_notch_hwnd() -> Option<HWND> {
    if let Ok(guard) = NOTCH_CONFIG.lock() {
        if let Some(c) = *guard {
            return Some(HWND(c.hwnd as *mut _));
        }
    }
    None
}

pub fn get_notch_monitor() -> Option<(i32, i32, i32, i32)> {
    if let Ok(guard) = NOTCH_CONFIG.lock() {
        if let Some(c) = *guard {
            return Some((c.monitor_x, c.monitor_y, c.monitor_w, c.monitor_h));
        }
    }
    None
}

fn queue_window_update() -> Result<(), String> {
    let Some(hwnd) = get_notch_hwnd() else { return Ok(()); };
    if WINDOW_UPDATE_PENDING.swap(true, Ordering::AcqRel) { return Ok(()); }

    // SetWindowRgn sends window messages. Only the HWND's owner may apply the update.
    let result = if let Some(app) = FALLBACK_DISPATCH.get() {
        let hwnd_value = hwnd.0 as isize;
        app.run_on_main_thread(move || apply_pending_window_update(HWND(hwnd_value as *mut _)))
            .map_err(|error| error.to_string())
    } else {
        unsafe { PostMessageW(Some(hwnd), WM_UPDATE_NOTCH_WINDOW, WPARAM(0), LPARAM(0)) }
            .map_err(|error| error.to_string())
    };
    if result.is_err() { WINDOW_UPDATE_PENDING.store(false, Ordering::Release); }
    result
}

fn apply_pending_window_update(hwnd: HWND) {
    // Leave room for changes that arrive while this message is being handled.
    WINDOW_UPDATE_PENDING.swap(false, Ordering::AcqRel);
    apply_window_state(hwnd);
}

fn apply_window_state(hwnd: HWND) {
    let fullscreen = IS_FULLSCREEN_SUPPRESSED.load(Ordering::Relaxed);
    let visibility_changed = WINDOW_HIDDEN_FOR_FULLSCREEN.swap(fullscreen, Ordering::Relaxed) != fullscreen;
    let hidden = fullscreen || IS_PEEK.load(Ordering::Relaxed);
    let polygons = if hidden {
        Vec::new()
    } else {
        NOTCH_REGIONS.lock().map(|regions| regions.iter()
            .flat_map(|surface| surface.region.clip_polygons(surface.scale)).collect::<Vec<_>>())
            .unwrap_or_default()
    };

    // Do not hold an application mutex while calling into the window procedure.
    unsafe {
        if visibility_changed && fullscreen { let _ = ShowWindow(hwnd, SW_HIDE); }
        let region = CreateRectRgn(0, 0, 0, 0);
        if !region.is_invalid() {
            for polygon in polygons {
                let points: Vec<POINT> = polygon.into_iter().map(|(x, y)| POINT { x, y }).collect();
                let part = CreatePolygonRgn(&points, ALTERNATE);
                let _ = CombineRgn(Some(region), Some(region), Some(part), RGN_OR);
                let _ = DeleteObject(part.into());
            }
            // SetWindowRgn transfers handle ownership on success.
            if SetWindowRgn(hwnd, Some(region), true) == 0 {
                let _ = DeleteObject(region.into());
            }
        }
        if visibility_changed && !fullscreen {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            restore_topmost(hwnd);
        }
    }
}

fn focus_existing_window(win: &tauri::WebviewWindow) {
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

pub fn open_settings_window_blocking(app: &AppHandle) -> Result<(), String> {
    use tauri::Manager;
    // Serialize lazy WebView2 creation across tray and overlay clicks.
    let _guard = SETTINGS_OPEN_LOCK.lock().map_err(|error| error.to_string())?;
    if let Some(win) = app.get_webview_window("settings") {
        focus_existing_window(&win);
        return Ok(());
    }
    let builder = if let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "settings")
        .cloned()
    {
        tauri::WebviewWindowBuilder::from_config(app, &config)
    } else {
        Ok(tauri::WebviewWindowBuilder::new(
            app,
            "settings",
            tauri::WebviewUrl::App("index.html#settings".into()),
        )
        .title("Notch Settings")
        .inner_size(840.0, 580.0)
        .resizable(false)
        .center()
        .decorations(true))
    }
    .map_err(|error| error.to_string())?;

    let win = builder
        .transparent(false)
        .background_color(tauri::window::Color(12, 13, 17, 255))
        .visible(true)
        .build()
        .map_err(|error| error.to_string())?;
    focus_existing_window(&win);
    Ok(())
}

pub fn open_settings_window(app: &AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window("settings") {
        focus_existing_window(&win);
        return Ok(());
    }
    // Create the WebView2 window off the main/tray callback thread so it never deadlocks or renders blank.
    let app_handle = app.clone();
    std::thread::Builder::new()
        .name("settings-window-init".into())
        .spawn(move || {
            if let Err(error) = open_settings_window_blocking(&app_handle) {
                eprintln!("[notch] Could not open settings window: {error}");
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Gdi::{GetWindowRgn, PtInRegion, NULLREGION};
    use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, PeekMessageW, MSG, PM_REMOVE, WINDOW_EX_STYLE};

    fn apply_posted_update(hwnd: HWND) {
        let mut message = MSG::default();
        assert!(unsafe { PeekMessageW(&mut message, Some(hwnd), WM_UPDATE_NOTCH_WINDOW,
            WM_UPDATE_NOTCH_WINDOW, PM_REMOVE) }.as_bool());
        apply_pending_window_update(hwnd);
        assert!(!unsafe { PeekMessageW(&mut message, Some(hwnd), WM_UPDATE_NOTCH_WINDOW,
            WM_UPDATE_NOTCH_WINDOW, PM_REMOVE) }.as_bool(), "redundant geometry updates should coalesce");
    }

    #[test]
    fn native_region_stays_local_and_peek_works_while_expanded() {
        // A hidden test window exercises the real Win32 region API without
        // displaying an overlay or taking focus from the user's applications.
        unsafe {
            let hwnd = CreateWindowExW(WINDOW_EX_STYLE(0), windows::core::w!("STATIC"),
                windows::core::w!("Notch region test"), WS_POPUP, 0, 0, 1920, 1080,
                None, None, None, None).unwrap();
            *NOTCH_CONFIG.lock().unwrap() = Some(NotchWindowConfig {
                hwnd: hwnd.0 as isize, monitor_x: 0, monitor_y: 0,
                monitor_w: 1920, monitor_h: 1080, scale_factor: 1.5,
            });
            let surface = NotchRegion { x: 484.0, y: 9.0, width: 312.0, height: 136.0,
                top_radius: 22.0, bottom_radius: 22.0, ear_size: 0.0 };
            set_regions(vec![surface.clone()], 1.5).unwrap();
            set_expanded(true);
            apply_posted_update(hwnd);
            let snapshot = CreateRectRgn(0, 0, 0, 0);
            GetWindowRgn(hwnd, snapshot);
            assert!(PtInRegion(snapshot, 960, 60).as_bool());
            assert!(!PtInRegion(snapshot, 960, 240).as_bool(), "space below panel must be click-through");
            assert!(!PtInRegion(snapshot, 960, 5).as_bool(), "island gap must be click-through");
            assert!(!PtInRegion(snapshot, 727, 15).as_bool(), "rounded corner must be click-through");
            assert!(!PtInRegion(snapshot, 100, 100).as_bool(), "expansion must not capture desktop");

            // The owner is deliberately not processing messages while the worker
            // updates Peek and several animation frames.
            let (sent, received) = std::sync::mpsc::channel();
            let worker_surface = surface.clone();
            let worker = std::thread::spawn(move || {
                set_peek(true);
                for _ in 0..16 { set_regions(vec![worker_surface.clone()], 1.5).unwrap(); }
                sent.send(()).unwrap();
            });
            received.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
            worker.join().unwrap();
            apply_posted_update(hwnd);
            assert_eq!(GetWindowRgn(hwnd, snapshot), NULLREGION);
            // A geometry update during Peek must not make the panel intercept clicks.
            set_regions(vec![surface], 1.5).unwrap();
            apply_posted_update(hwnd);
            assert_eq!(GetWindowRgn(hwnd, snapshot), NULLREGION);
            set_peek(false);
            apply_posted_update(hwnd);
            GetWindowRgn(hwnd, snapshot);
            assert!(PtInRegion(snapshot, 960, 60).as_bool());

            // Small circular secondary pill keeps a smooth AA border unclipped while gap stays click-through.
            let circle = NotchRegion { x: 700.0, y: 9.0, width: 30.0, height: 30.0,
                top_radius: 15.0, bottom_radius: 15.0, ear_size: 0.0 };
            set_regions(vec![circle.clone()], 1.25).unwrap();
            apply_posted_update(hwnd);
            GetWindowRgn(hwnd, snapshot);
            assert!(PtInRegion(snapshot, (715.0 * 1.25_f64).round() as i32, (8.2 * 1.25_f64).round() as i32).as_bool());
            assert!(PtInRegion(snapshot, (715.0 * 1.25_f64).round() as i32, (39.8 * 1.25_f64).round() as i32).as_bool());
            assert!(!PtInRegion(snapshot, (695.0 * 1.25_f64).round() as i32, (24.0 * 1.25_f64).round() as i32).as_bool());

            let privacy = NotchRegion { x: 424.0, y: 0.0, width: 48.0, height: 26.0,
                top_radius: 0.0, bottom_radius: 13.0, ear_size: 8.0 };
            let main = NotchRegion { x: 480.0, y: 0.0, width: 136.0, height: 26.0,
                top_radius: 0.0, bottom_radius: 13.0, ear_size: 8.0 };
            set_regions(vec![privacy.clone(), main, circle], 1.0).unwrap();
            apply_posted_update(hwnd);
            GetWindowRgn(hwnd, snapshot);
            assert!(PtInRegion(snapshot, 440, 14).as_bool(), "privacy pill must receive input");
            assert!(!PtInRegion(snapshot, 420, 14).as_bool(), "gap must stay click-through");
            assert!(set_regions(vec![privacy; 4], 1.0).is_err());

            fit_primary_display(hwnd, 1600, 900);
            let mut rect = windows::Win32::Foundation::RECT::default();
            windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut rect).unwrap();
            assert_eq!((rect.left, rect.top, rect.right, rect.bottom), (0, 0, 1600, 900));
            fit_primary_display(hwnd, 0, 0);
            assert_eq!(get_notch_monitor(), Some((0, 0, 1600, 900)));

            let _ = DeleteObject(snapshot.into());
            let _ = DestroyWindow(hwnd);
            *NOTCH_CONFIG.lock().unwrap() = None;
            NOTCH_REGIONS.lock().unwrap().clear();
            IS_EXPANDED.store(false, Ordering::Relaxed);
            WINDOW_UPDATE_PENDING.store(false, Ordering::Release);
            assert_eq!(scale_factor_from_dpi_wparam(144), Some(1.5));
            assert_eq!(scale_factor_from_dpi_wparam(0), None);
        }
    }
}



