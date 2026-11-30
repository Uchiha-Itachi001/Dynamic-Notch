use std::{
    mem::size_of,
    sync::{mpsc::{sync_channel, SyncSender}, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use windows::{
    core::{Interface, BOOL},
    Win32::{
        Foundation::POINT,
        Graphics::Gdi::ClientToScreen,
        System::{
            Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, SAFEARRAY},
            Ole::{SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayGetVartype},
            Variant::VT_R8,
        },
        UI::{
            Accessibility::{
                CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationTextPattern2,
                IUIAutomationTextRange, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start,
                TextUnit_Character, UIA_TextPattern2Id,
            },
            WindowsAndMessaging::{GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GUITHREADINFO},
        },
    },
};

#[derive(Clone, Copy, serde::Serialize)]
struct Position {
    x: f64,
    y: f64,
}

impl From<POINT> for Position {
    fn from(point: POINT) -> Self {
        Self { x: f64::from(point.x), y: f64::from(point.y) }
    }
}

#[derive(serde::Serialize)]
pub struct AttentionSample {
    pointer: Position,
    #[serde(rename = "pointerIdleMs")]
    pointer_idle_ms: u64,
    caret: Option<Position>,
    origin: Position,
}

struct MouseActivity {
    point: POINT,
    sampled_at: Instant,
    moved_at: Instant,
}

static MOUSE_ACTIVITY: Mutex<Option<MouseActivity>> = Mutex::new(None);

// The window's existing cursor watcher keeps this clock current before Pip
// appears. Keyboard activity and the companion's display delay do not reset it.
pub(super) fn observe_mouse(point: POINT, sampled_at: Instant) -> u64 {
    let Ok(mut activity) = MOUSE_ACTIVITY.lock() else { return 0; };
    let state = activity.get_or_insert(MouseActivity { point, sampled_at, moved_at: sampled_at });
    if sampled_at >= state.sampled_at {
        if state.point.x != point.x || state.point.y != point.y {
            state.point = point;
            state.moved_at = sampled_at;
        }
        state.sampled_at = sampled_at;
    }
    sampled_at.saturating_duration_since(state.moved_at).as_millis() as u64
}

fn window_caret() -> Option<Position> {
    let mut info = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    unsafe { GetGUIThreadInfo(0, &mut info).ok()?; }
    if info.hwndCaret.is_invalid() {
        return None;
    }
    let mut point = POINT { x: info.rcCaret.left, y: (info.rcCaret.top + info.rcCaret.bottom) / 2 };
    unsafe { ClientToScreen(info.hwndCaret, &mut point).as_bool() }.then(|| point.into())
}

struct Rectangles(*mut SAFEARRAY);

impl Drop for Rectangles {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { let _ = SafeArrayDestroy(self.0); }
        }
    }
}

fn range_edge(range: &IUIAutomationTextRange, end: bool) -> Option<Position> {
    unsafe {
        let rects = Rectangles(range.GetBoundingRectangles().ok()?);
        if rects.0.is_null() || SafeArrayGetDim(rects.0) != 1 || SafeArrayGetVartype(rects.0).ok()? != VT_R8 {
            return None;
        }
        let start = SafeArrayGetLBound(rects.0, 1).ok()?;
        let last = SafeArrayGetUBound(rects.0, 1).ok()?;
        let end_of_rect = start.checked_add(3)?;
        if last < end_of_rect {
            return None;
        }
        let mut values = [0_f64; 4];
        for (index, value) in (start..=end_of_rect).zip(values.iter_mut()) {
            SafeArrayGetElement(rects.0, &index, (value as *mut f64).cast()).ok()?;
        }
        let [x, y, width, height] = values;
        if height <= 0.0 || !values.iter().all(|value| value.is_finite()) {
            return None;
        }
        Some(Position { x: x + if end { width } else { 0.0 }, y: y + height / 2.0 })
    }
}

fn automation_caret(automation: &IUIAutomation) -> Option<Position> {
    unsafe {
        let focused = automation.GetFocusedElement().ok()?;
        if focused.CurrentIsPassword().ok()?.as_bool() {
            return None;
        }
        let pattern: IUIAutomationTextPattern2 = focused.GetCurrentPatternAs(UIA_TextPattern2Id).ok()?;
        let mut active = BOOL(0);
        let caret = pattern.GetCaretRange(&mut active).ok()?;
        if !active.as_bool() {
            return None;
        }
        // Most providers return no rectangle for the zero-length caret.
        // Find the edge of a neighboring character without requesting its text.
        let next = caret.Clone().ok()?;
        if next.MoveEndpointByUnit(TextPatternRangeEndpoint_End, TextUnit_Character, 1).ok()? > 0 {
            if let Some(position) = range_edge(&next, false) {
                return Some(position);
            }
        }
        if caret.MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, -1).ok()? < 0 {
            return range_edge(&caret, true);
        }
        None
    }
}

struct CaretReading {
    foreground: isize,
    started: Instant,
    position: Option<Position>,
}

static CARET_WORKER: OnceLock<SyncSender<isize>> = OnceLock::new();
static LAST_CARET: Mutex<Option<CaretReading>> = Mutex::new(None);

fn sampled_caret(foreground: isize) -> Option<Position> {
    if foreground == 0 {
        return None;
    }
    let cached = LAST_CARET.lock().ok()?.as_ref().and_then(|reading| {
        (reading.foreground == foreground).then(|| (reading.started.elapsed(), reading.position))
    });
    if cached.is_none_or(|(age, _)| age >= Duration::from_millis(220)) {
        let worker = CARET_WORKER.get_or_init(|| {
            let (sender, receiver) = sync_channel(0);
            // Accessibility providers run on their own threads and can be slow.
            // A rendezvous channel keeps requests from accumulating behind one.
            std::thread::spawn(move || unsafe {
                if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                    return;
                }
                let automation = CoCreateInstance::<_, IUIAutomation>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER);
                if let Ok(automation) = automation {
                    if let Ok(timing) = automation.cast::<IUIAutomation2>() {
                        let _ = timing.SetConnectionTimeout(400);
                        let _ = timing.SetTransactionTimeout(400);
                    }
                    while let Ok(foreground) = receiver.recv() {
                        let started = Instant::now();
                        let position = automation_caret(&automation);
                        if GetForegroundWindow().0 as isize == foreground {
                            if let Ok(mut reading) = LAST_CARET.lock() {
                                *reading = Some(CaretReading { foreground, started, position });
                            }
                        }
                    }
                }
                CoUninitialize();
            });
            sender
        });
        let _ = worker.try_send(foreground);
    }
    cached.filter(|(age, _)| *age < Duration::from_millis(650)).and_then(|(_, point)| point)
}

#[tauri::command]
pub fn get_pip_attention(window: WebviewWindow, include_caret: bool) -> Option<AttentionSample> {
    if window.label() != "main" {
        return None;
    }
    let origin = window.inner_position().ok()?;
    let mut pointer = POINT::default();
    let sampled_at = Instant::now();
    unsafe { GetCursorPos(&mut pointer).ok()?; }
    let pointer_idle_ms = observe_mouse(pointer, sampled_at);
    let caret = include_caret.then(|| {
        window_caret().or_else(|| sampled_caret(unsafe { GetForegroundWindow().0 as isize }))
    }).flatten();
    Some(AttentionSample {
        pointer: pointer.into(),
        pointer_idle_ms,
        caret,
        origin: Position { x: f64::from(origin.x), y: f64::from(origin.y) },
    })
}
