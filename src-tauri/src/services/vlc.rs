//! Desktop VLC 3 exposes its Qt transport controls through Windows MSAA.
//! Keep the accessible objects on the thread/apartment that discovered them.
use std::cell::RefCell;
use windows::{
    core::{Interface, BOOL},
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        System::{Com::IDispatch, Variant::VARIANT},
        UI::{
            Accessibility::*,
            Controls::STATE_SYSTEM_UNAVAILABLE,
            HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
            WindowsAndMessaging::{
                EnumChildWindows, GetWindowTextW, GetWindowThreadProcessId, IsHungAppWindow,
                PostMessageW, OBJID_CLIENT, WM_LBUTTONDOWN, WM_LBUTTONUP,
            },
        },
    },
};

pub(super) struct Snapshot {
    pub position_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub playing: Option<bool>,
    pub can_seek: bool,
    pub rate: f64,
}

#[derive(Default)]
struct Controls {
    combined_time: Option<IAccessible>,
    elapsed: Option<IAccessible>,
    total: Option<IAccessible>,
    slider: Option<IAccessible>,
    slider_panel: Option<IAccessible>,
    slider_host: Option<HWND>,
    play: Option<IAccessible>,
    speed: Option<IAccessible>,
}

fn time_ms(label: &str) -> Option<u64> {
    let mut fields = label.trim().split(':');
    let number = |s: &str| s.parse::<u64>().ok();
    let first = number(fields.next()?)?;
    let second = number(fields.next()?)?;
    if second >= 60 { return None; }
    let mut seconds = first.checked_mul(60)?.checked_add(second)?;
    if let Some(field) = fields.next() {
        let last = number(field)?;
        if last >= 60 || fields.next().is_some() { return None; }
        seconds = seconds.checked_mul(60)?.checked_add(last)?;
    }
    seconds.checked_mul(1000)
}

fn parse_timeline(left: &str, right: &str) -> (Option<u64>, Option<u64>) {
    fn parse_label(text: &str) -> (bool, Option<u64>) {
        match text.trim().strip_prefix(['-', '−']) {
            Some(remaining) => (true, time_ms(remaining)),
            None => (false, time_ms(text)),
        }
    }
    let (left_is_remaining, left) = parse_label(left);
    let (right_is_remaining, right) = parse_label(right);
    let duration = match (left_is_remaining, right_is_remaining) {
        (_, false) => right,
        (false, true) => left.zip(right).and_then(|(elapsed, remaining)| elapsed.checked_add(remaining)),
        (true, true) => None,
    }
    .filter(|total| *total > 0);
    let position = if left_is_remaining {
        duration.zip(left).map(|(total, remaining)| total.saturating_sub(remaining))
    } else {
        left
    };
    (position.map(|elapsed| duration.map_or(elapsed, |total| elapsed.min(total))), duration)
}

fn label(node: &IAccessible) -> Option<String> {
    unsafe { node.get_accName(&0.into()).ok().map(|v| v.to_string()) }
}

fn play_state(node: &IAccessible) -> Option<bool> {
    let description = unsafe { node.get_accDescription(&0.into()).ok()? };
    match description.to_string().lines().next()?.trim() {
        "Pause the playback" => Some(true),
        "Play" => Some(false),
        _ => None,
    }
}

fn speed(label: &str) -> Option<f64> {
    label.trim().strip_suffix('x')?.replace(',', ".").parse::<f64>().ok().filter(|v| v.is_finite() && *v > 0.0)
}

fn children(parent: &IAccessible) -> Vec<IAccessible> {
    unsafe {
        let count = parent.accChildCount().unwrap_or(0).clamp(0, 64) as usize;
        if count == 0 { return Vec::new(); }
        let mut values = vec![VARIANT::default(); count];
        let mut obtained = 0;
        if AccessibleChildren(parent, 0, &mut values, &mut obtained).is_err() { return Vec::new(); }
        values.iter().take(obtained as usize).filter_map(|v| {
            IDispatch::try_from(v).or_else(|_| parent.get_accChild(v)).ok()?.cast().ok()
        }).collect()
    }
}

fn role(node: &IAccessible) -> Option<u32> {
    unsafe { u32::try_from(&node.get_accRole(&0.into()).ok()?).ok() }
}

fn enabled(node: &IAccessible) -> bool {
    let state = unsafe { node.get_accState(&0.into()) };
    state.ok().and_then(|v| u32::try_from(&v).ok())
        .is_some_and(|flags| flags & STATE_SYSTEM_UNAVAILABLE.0 == 0)
}

fn accessible_client(hwnd: HWND) -> Option<IAccessible> {
    let mut raw = std::ptr::null_mut();
    unsafe {
        AccessibleObjectFromWindow(hwnd, OBJID_CLIENT.0 as u32, &IAccessible::IID, &mut raw).ok()?;
        if raw.is_null() { return None; }
        Some(IAccessible::from_raw(raw))
    }
}

impl Controls {
    fn discover(hwnd: HWND) -> Option<Self> {
        let root = accessible_client(hwnd)?;
        let mut controls = Self::default();
        controls.scan(&root, 0);
        if controls.slider.is_some() {
            // Qt gives the native timeline panel a stable, untranslated window
            // name. WindowFromAccessibleObject can return the top-level proxy.
            unsafe extern "system" fn find_panel(child: HWND, data: LPARAM) -> BOOL {
                let mut title = [0u16; 64];
                let len = GetWindowTextW(child, &mut title);
                if title[..len as usize].iter().copied().eq("InputControlsWidgetClassWindow".encode_utf16()) {
                    *(data.0 as *mut Option<HWND>) = Some(child);
                    return BOOL(0);
                }
                BOOL(1)
            }
            unsafe {
                let _ = EnumChildWindows(Some(hwnd), Some(find_panel), LPARAM(&mut controls.slider_host as *mut _ as isize));
            }
        }
        Some(controls)
    }

    fn scan(&mut self, parent: &IAccessible, depth: usize) {
        if depth > 8 { return; }
        let nodes = children(parent);
        let roles: Vec<_> = nodes.iter().map(role).collect();
        for (i, node) in nodes.iter().enumerate() {
            match roles[i] {
                // The time labels flank the seek control. VLC's volume slider
                // has the same accessible role and lives in a different group.
                Some(ROLE_SYSTEM_SLIDER) if i > 0 && roles[i - 1] == Some(ROLE_SYSTEM_STATICTEXT)
                    && roles.get(i + 1) == Some(&Some(ROLE_SYSTEM_STATICTEXT)) => {
                    self.elapsed = Some(nodes[i - 1].clone());
                    self.total = Some(nodes[i + 1].clone());
                    self.slider = Some(node.clone());
                    self.slider_panel = Some(parent.clone());
                }
                Some(ROLE_SYSTEM_PUSHBUTTON) if play_state(node).is_some() => self.play = Some(node.clone()),
                Some(ROLE_SYSTEM_STATICTEXT) => {
                    if let Some(text) = label(node) {
                        if text.split_once('/').is_some_and(|(left, right)| {
                            let (position, duration) = parse_timeline(left, right);
                            position.is_some() || duration.is_some()
                        }) {
                            self.combined_time = Some(node.clone());
                        } else if speed(&text).is_some() { self.speed = Some(node.clone()); }
                    }
                }
                Some(ROLE_SYSTEM_CLIENT | ROLE_SYSTEM_BORDER | ROLE_SYSTEM_GROUPING |
                    ROLE_SYSTEM_PANE | ROLE_SYSTEM_STATUSBAR | ROLE_SYSTEM_TOOLBAR) => self.scan(node, depth + 1),
                _ => {}
            }
        }
    }

    fn timeline(&self) -> (Option<u64>, Option<u64>) {
        let elapsed = self.elapsed.as_ref().and_then(label).unwrap_or_default();
        let total = self.total.as_ref().and_then(label).unwrap_or_default();
        let (elapsed, total) = parse_timeline(&elapsed, &total);
        if let Some(text) = self.combined_time.as_ref().and_then(label) {
            if let Some((left, right)) = text.trim().split_once('/') {
                let (position, duration) = parse_timeline(left, right);
                return (position.or(elapsed), duration.or(total));
            }
        }
        (elapsed, total)
    }
}

thread_local! {
    static CACHE: RefCell<Option<(HWND, u32, Controls)>> = const { RefCell::new(None) };
}

fn with_controls<T>(hwnd: HWND, action: impl FnOnce(&Controls) -> Option<T>) -> Option<T> {
    let mut pid = 0;
    unsafe {
        if GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0 || IsHungAppWindow(hwnd).as_bool() { return None; }
    }
    CACHE.with_borrow_mut(|cache| {
        if cache.as_ref().is_none_or(|(id, process, _)| *id != hwnd || *process != pid) {
            *cache = Some((hwnd, pid, Controls::discover(hwnd)?));
        }
        let result = action(&cache.as_ref()?.2);
        if result.is_none() { *cache = None; }
        result
    })
}

pub(super) fn snapshot(hwnd: HWND) -> Option<Snapshot> {
    let snapshot = with_controls(hwnd, |controls| {
        let playing = controls.play.as_ref().and_then(play_state);
        let (position_ms, duration_ms) = controls.timeline();
        if position_ms.is_none() && duration_ms.is_none() && playing.is_none() { return None; }
        Some(Snapshot {
            position_ms, duration_ms, playing,
            can_seek: duration_ms.is_some() && controls.slider_host.is_some() && controls.slider.as_ref().is_some_and(enabled),
            rate: controls.speed.as_ref().and_then(label).and_then(|s| speed(&s)).unwrap_or(1.0),
        })
    })?;
    if snapshot.position_ms.is_none() && snapshot.duration_ms.is_none() {
        // Player controls may exist before the timeline is loaded or laid out.
        CACHE.with_borrow_mut(|cache| *cache = None);
    }
    Some(snapshot)
}

pub(super) fn toggle(hwnd: HWND) -> bool {
    with_controls(hwnd, |controls| unsafe {
        controls.play.as_ref()?.accDoDefaultAction(&0.into()).ok()
    }).is_some()
}

pub(super) fn seek(hwnd: HWND, ms: u64) -> bool {
    // MSAA reports physical bounds. A DPI-virtualized sender otherwise posts
    // scaled mouse coordinates (e.g. a 30% seek lands near 38% at 125% DPI).
    let previous_dpi = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let sent = with_controls(hwnd, |controls| unsafe {
        let (_, duration) = controls.timeline();
        let duration = duration?;
        let slider = controls.slider.as_ref()?;
        if !enabled(slider) { return None; }
        let (mut x, mut y, mut width, mut height) = (0, 0, 0, 0);
        slider.accLocation(&mut x, &mut y, &mut width, &mut height, &0.into()).ok()?;
        if duration == 0 || width < 2 || height < 1 { return None; }
        // VLC commits a seek on a slider drag/release. Changing the accessible
        // value alone only paints the thumb. Send the click to this Qt window.
        let inset = (height / 2).min((width - 1) / 2);
        let fraction = ms.min(duration) as f64 / duration as f64;
        let owner = controls.slider_host?;
        if !windows::Win32::UI::WindowsAndMessaging::IsChild(hwnd, owner).as_bool() { return None; }
        // Qt retains the layout coordinates when minimized, while Win32 moves
        // the actual HWND offscreen. Use Qt's coordinates for both operands.
        let (mut left, mut top, mut client_width, mut client_height) = (0, 0, 0, 0);
        controls.slider_panel.as_ref()?.accLocation(&mut left, &mut top, &mut client_width, &mut client_height, &0.into()).ok()?;
        let local_x = x - left + inset + ((width - 1 - 2 * inset) as f64 * fraction).round() as i32;
        let local_y = y - top + height / 2;
        if !(0..client_width).contains(&local_x) || !(0..client_height).contains(&local_y) { return None; }
        let coords = LPARAM((((local_y as u32) << 16) | u32::from(local_x as u16)) as isize);
        let target = ms.min(duration);
        let tolerance = 1000 + duration / (width - 1 - 2 * inset).max(1) as u64;
        let mut title = [0u16; 512];
        let length = GetWindowTextW(hwnd, &mut title);
        if length <= 0 { return None; }
        for _ in 0..2 {
            let mut current_title = [0u16; 512];
            if GetWindowTextW(hwnd, &mut current_title) != length || current_title != title {
                return None;
            }
            PostMessageW(Some(owner), WM_LBUTTONDOWN, WPARAM(1), coords).ok()?;
            std::thread::sleep(std::time::Duration::from_millis(60));
            PostMessageW(Some(owner), WM_LBUTTONUP, WPARAM(0), coords).ok()?;
            // Posting the messages only acknowledges queueing. Check the clock
            // published by the player before allowing the UI to commit the seek.
            for _ in 0..5 {
                std::thread::sleep(std::time::Duration::from_millis(60));
                let (position, length) = controls.timeline();
                if length != Some(duration) { return None; }
                if position.is_some_and(|position| position.abs_diff(target) <= tolerance) { return Some(()); }
            }
        }
        #[cfg(test)]
        eprintln!("VLC did not confirm {target}ms on {owner:?} at ({local_x},{local_y}), slider ({x},{y},{width},{height}), panel ({left},{top})");
        None
    }).is_some();
    if !previous_dpi.0.is_null() { unsafe { SetThreadDpiAwarenessContext(previous_dpi); } }
    sent
}

#[cfg(test)]
mod tests {
    use super::parse_timeline;

    #[test]
    fn reads_available_time_labels_independently() {
        assert_eq!(parse_timeline("1:20", "36:43"), (Some(80_000), Some(2_203_000)));
        assert_eq!(parse_timeline("1:20", "--:--"), (Some(80_000), None));
        assert_eq!(parse_timeline("--:--", "36:43"), (None, Some(2_203_000)));
        assert_eq!(parse_timeline("1:20", "− 35:23"), (Some(80_000), Some(2_203_000)));
        assert_eq!(parse_timeline("-35:23", "36:43"), (Some(80_000), Some(2_203_000)));
        assert_eq!(parse_timeline("--:--", "00:00"), (None, None));
    }
}
