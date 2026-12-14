//! Media focus follows playback notifications even when the notch is pinned to another player.
use super::{acquire_session_manager, get_process_exe_path, init_media_apartment, refresh_session_manager, wake_media_watcher};
use crate::services::{playback_stack::{Action, PlaybackStack, SendOutcome, State}, vlc};
use std::{
    collections::HashMap,
    sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::BOOL,
    Foundation::TypedEventHandler,
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    },
    Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindow, IsWindowVisible},
    },
};

// Odd generations are enabled. Even a quick off/on cycle discards the old stack.
static GENERATION: AtomicUsize = AtomicUsize::new(0);
static WORKER: OnceLock<thread::Thread> = OnceLock::new();
static PENDING_PAUSE: Mutex<Vec<Session>> = Mutex::new(Vec::new());
static EVENT_DIRTY: AtomicBool = AtomicBool::new(false);

#[derive(Clone, PartialEq)]
enum PlayerId {
    Gsmtc(Session),
    Vlc { hwnd: isize, pid: u32 },
}

pub(super) fn ensure_media_event_worker() {
    let _ = WORKER.get_or_init(|| thread::spawn(watch).thread().clone());
}

pub(crate) fn set_playback_stack(enabled: bool) {
    let changed = GENERATION.fetch_update(Ordering::AcqRel, Ordering::Acquire, |version| {
        (version % 2 != usize::from(enabled)).then(|| version.wrapping_add(1))
    });
    if changed.is_ok() {
        WORKER.get_or_init(|| thread::spawn(watch).thread().clone()).unpark();
    }
}

pub(super) fn is_pending_pause(session: &Session) -> bool {
    PENDING_PAUSE.lock().is_ok_and(|list| list.iter().any(|s| s == session))
}

fn sync_pending_pause(stack: &PlaybackStack<PlayerId>) {
    let pending = stack.pending_pause_players().into_iter().filter_map(|player| match player {
        PlayerId::Gsmtc(session) => Some(session),
        PlayerId::Vlc { .. } => None,
    }).collect();
    if let Ok(mut guard) = PENDING_PAUSE.lock() {
        *guard = pending;
    }
}

fn clear_pending_pause() {
    if let Ok(mut guard) = PENDING_PAUSE.lock() {
        guard.clear();
    }
}

fn status(session: &Session) -> State {
    match session.GetPlaybackInfo().and_then(|info| info.PlaybackStatus()) {
        Ok(Status::Playing) => State::Playing,
        Ok(Status::Paused) => State::Paused,
        Ok(Status::Opened | Status::Stopped | Status::Closed) => State::Stopped,
        _ => State::Unknown,
    }
}

fn vlc_windows(verified: &mut HashMap<(isize, u32), bool>) -> Vec<(isize, u32)> {
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, &mut buf) as usize;
        const SUFFIX: &str = " - VLC media player";
        if len <= SUFFIX.len() || !buf[len - SUFFIX.len()..len].iter().copied().eq(SUFFIX.encode_utf16()) {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != 0 {
            let candidates = &mut *(lparam.0 as *mut Vec<(isize, u32)>);
            candidates.push((hwnd.0 as isize, pid));
        }
        BOOL(1)
    }

    let mut candidates = Vec::new();
    unsafe { let _ = EnumWindows(Some(enum_proc), LPARAM(&mut candidates as *mut _ as isize)); }
    if verified.len() > 32 {
        verified.clear();
    }
    candidates.retain(|&(hwnd, pid)| {
        *verified.entry((hwnd, pid))
            .or_insert_with(|| get_process_exe_path(pid).0.eq_ignore_ascii_case("vlc.exe"))
    });
    candidates
}

fn vlc_state(hwnd_val: isize, pid: u32) -> State {
    let hwnd = HWND(hwnd_val as *mut _);
    let mut current_pid = 0u32;
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return State::Stopped;
        }
        GetWindowThreadProcessId(hwnd, Some(&mut current_pid));
    }
    if current_pid != pid {
        return State::Stopped;
    }
    match vlc::snapshot(hwnd).and_then(|snap| snap.playing) {
        Some(true) => State::Playing,
        Some(false) => State::Paused,
        None => State::Unknown,
    }
}

// Read the complete list, including paused players. A failed or partial enumeration
// must never be mistaken for the user closing their video.
fn sessions(manager: &Manager) -> windows::core::Result<Vec<Session>> {
    let list = manager.GetSessions()?;
    (0..list.Size()?).map(|index| list.GetAt(index)).collect()
}

fn gsmtc_transport(session: &Session, action: Action, generation: usize) -> bool {
    let Ok(info) = session.GetPlaybackInfo() else { return false };
    let Ok(controls) = info.Controls() else { return false };
    if GENERATION.load(Ordering::Acquire) != generation { return false; }

    let (expected, explicit_enabled) = match (action, info.PlaybackStatus()) {
        (Action::Pause, Ok(Status::Playing)) => (Status::Playing, controls.IsPauseEnabled()),
        (Action::Play, Ok(Status::Paused)) => (Status::Paused, controls.IsPlayEnabled()),
        _ => return false,
    };

    // Constructing the async operation already sends it. Toggle-only sessions
    // must receive exactly one command, even while controls are becoming ready.
    if matches!(explicit_enabled, Ok(true)) {
        let explicit_op = match action {
            Action::Pause => session.TryPauseAsync(),
            Action::Play => session.TryPlayAsync(),
        };
        match media_result_within!(explicit_op, Duration::from_millis(750)) {
            Some(true) => return true,
            // Do not stack a toggle behind an async command that may still complete late.
            None => return false,
            Some(false) => {}
        }
    }

    let Ok(current) = session.GetPlaybackInfo() else { return false };
    if current.PlaybackStatus().ok() != Some(expected) { return false; }
    let toggle_enabled = current.Controls().ok()
        .and_then(|c| c.IsPlayPauseToggleEnabled().ok())
        .unwrap_or(false);
    if !toggle_enabled || GENERATION.load(Ordering::Acquire) != generation { return false; }
    media_result_within!(session.TryTogglePlayPauseAsync(), Duration::from_millis(750)).unwrap_or(false)
}

fn vlc_transport(hwnd_val: isize, pid: u32, action: Action, generation: usize) -> bool {
    let expected = match action {
        Action::Pause => State::Playing,
        Action::Play => State::Paused,
    };
    if vlc_state(hwnd_val, pid) != expected || GENERATION.load(Ordering::Acquire) != generation {
        return false;
    }
    vlc::toggle(HWND(hwnd_val as *mut _))
}

fn transport(
    manager: &Manager,
    vlc_list: &[(isize, u32)],
    player: &PlayerId,
    action: Action,
    generation: usize,
) -> SendOutcome {
    let Ok(current) = sessions(manager) else { return SendOutcome::Rejected };
    let present = match player {
        PlayerId::Gsmtc(session) => current.contains(session),
        PlayerId::Vlc { hwnd, pid } => vlc_state(*hwnd, *pid) != State::Stopped,
    };
    if !present { return SendOutcome::Rejected; }

    // Recheck just before acting, since another player can start during the grace period.
    let mut others = current.into_iter()
        .filter(|s| !matches!(player, PlayerId::Gsmtc(target) if target == s))
        .map(|s| status(&s))
        .chain(vlc_list.iter()
            .filter(|&&(hwnd, pid)| !matches!(player, PlayerId::Vlc { hwnd: h, pid: p } if *h == hwnd && *p == pid))
            .map(|&(hwnd, pid)| vlc_state(hwnd, pid)));

    let appropriate = match action {
        Action::Pause => others.any(|s| s == State::Playing),
        Action::Play => !others.any(|s| s == State::Playing),
    };
    if !appropriate {
        return if action == Action::Play {
            SendOutcome::AbortedByActive
        } else {
            SendOutcome::Rejected
        };
    }

    if GENERATION.load(Ordering::Acquire) != generation {
        return SendOutcome::AbortedByActive;
    }

    let accepted = match player {
        PlayerId::Gsmtc(session) => gsmtc_transport(session, action, generation),
        PlayerId::Vlc { hwnd, pid } => vlc_transport(*hwnd, *pid, action, generation),
    };
    SendOutcome::from(accepted)
}

struct Subscription(Session, i64, Option<i64>);
impl Drop for Subscription {
    fn drop(&mut self) {
        let _ = self.0.RemovePlaybackInfoChanged(self.1);
        if let Some(props_token) = self.2 {
            let _ = self.0.RemoveMediaPropertiesChanged(props_token);
        }
    }
}

fn watch() {
    init_media_apartment();
    let mut verified_vlc: HashMap<(isize, u32), bool> = HashMap::new();
    loop {
        let Some(manager) = acquire_session_manager() else {
            thread::park_timeout(Duration::from_secs(2));
            continue;
        };
        let worker = thread::current();
        let token = manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
            EVENT_DIRTY.store(true, Ordering::Release);
            worker.unpark();
            Ok(())
        })).ok();
        let worker = thread::current();
        let current_token = manager.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
            worker.unpark();
            Ok(())
        })).ok();
        let mut subscriptions = Vec::<Subscription>::new();
        let mut stack = PlaybackStack::new();
        let mut active_generation = GENERATION.load(Ordering::Acquire);
        let mut previous_gsmtc: Vec<(Session, State)> = Vec::new();
        let mut enumeration_failures = 0;

        loop {
            let current_generation = GENERATION.load(Ordering::Acquire);
            if current_generation != active_generation {
                stack = PlaybackStack::new();
                clear_pending_pause();
                active_generation = current_generation;
            }
            let enabled = active_generation % 2 == 1;

            let Ok(players) = sessions(&manager) else {
                // GetAt can race a tab closing. Reconnecting would invalidate the
                // identities of sessions we paused, so retry this manager first.
                enumeration_failures += 1;
                if enumeration_failures <= 3 {
                    thread::sleep(Duration::from_millis(100));
                    continue;
                }
                // Reconnecting creates new identities. Forget ownership of old sessions.
                clear_pending_pause();
                let _ = refresh_session_manager();
                thread::park_timeout(Duration::from_secs(1));
                break;
            };
            enumeration_failures = 0;

            subscriptions.retain(|entry| players.contains(&entry.0));
            for player in &players {
                if subscriptions.iter().any(|entry| &entry.0 == player) { continue; }
                let worker = thread::current();
                if let Ok(playback_token) = player.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                    EVENT_DIRTY.store(true, Ordering::Release);
                    worker.unpark();
                    Ok(())
                })) {
                    let props_token = player.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                        wake_media_watcher();
                        Ok(())
                    })).ok();
                    subscriptions.push(Subscription(player.clone(), playback_token, props_token));
                }
            }
            let missing_events = token.is_none() || subscriptions.len() != players.len();
            let event_dirty = EVENT_DIRTY.swap(false, Ordering::AcqRel);
            let gsmtc_sample: Vec<_> = players.into_iter().map(|player| {
                let state = status(&player);
                (player, state)
            }).collect();
            let gsmtc_changed = gsmtc_sample != previous_gsmtc;
            previous_gsmtc = gsmtc_sample.clone();

            if !enabled {
                if gsmtc_changed || event_dirty {
                    wake_media_watcher();
                }
                thread::park_timeout(Duration::from_secs(5));
                continue;
            }

            let mut vlc_list = vlc_windows(&mut verified_vlc);
            // Desktop VLC is a fallback. Counting both representations of one
            // player as simultaneous playback would make it pause itself.
            if !vlc_list.is_empty() && gsmtc_sample.iter().any(|(session, state)| {
                *state != State::Stopped && session.SourceAppUserModelId()
                    .is_ok_and(|id| id.to_string().to_ascii_lowercase().contains("vlc"))
            }) {
                vlc_list.clear();
            }
            let has_vlc = !vlc_list.is_empty();
            let mut sample: Vec<(PlayerId, State)> = gsmtc_sample.into_iter()
                .map(|(player, state)| (PlayerId::Gsmtc(player), state))
                .collect();
            for &(hwnd, pid) in &vlc_list {
                let state = vlc_state(hwnd, pid);
                if state != State::Stopped {
                    sample.push((PlayerId::Vlc { hwnd, pid }, state));
                }
            }

            let playing = sample.iter().filter(|(_, state)| *state == State::Playing).count();
            let current = if playing > 1 {
                manager.GetCurrentSession().ok().map(PlayerId::Gsmtc)
            } else {
                None
            };
            let mut sent_command = false;
            stack.observe_with(Instant::now(), &sample, current.as_ref(), |player, action| {
                let result = transport(&manager, &vlc_list, player, action, active_generation);
                sent_command |= result == SendOutcome::Accepted;
                result
            });
            sync_pending_pause(&stack);
            if sent_command || gsmtc_changed || event_dirty {
                wake_media_watcher();
            }
            // A synchronous pause can be followed immediately by a manual Play.
            // Sample the result before sleeping, even if the player emitted no event.
            // Pending requests prevent another send until acknowledgement or timeout.
            if sent_command {
                continue;
            }

            // Events drive normal operation. Wake right at quiet deadlines, poll briefly for
            // command acknowledgements or VLC, and rescan periodically if events were missed.
            let base_delay = if has_vlc || playing > 0 {
                Duration::from_millis(350)
            } else if missing_events || sample.iter().any(|(_, state)| *state == State::Unknown) {
                Duration::from_millis(400)
            } else {
                Duration::from_secs(2)
            };
            let delay = match stack.next_wake_delay(Instant::now()) {
                Some(remaining) if stack.has_quiet_timer() => {
                    remaining.min(base_delay).max(Duration::from_millis(1))
                }
                Some(remaining) => {
                    remaining.min(Duration::from_millis(120)).min(base_delay).max(Duration::from_millis(1))
                }
                None => base_delay,
            };
            thread::park_timeout(delay);
        }
        if let Some(token) = token { let _ = manager.RemoveSessionsChanged(token); }
        if let Some(token) = current_token { let _ = manager.RemoveCurrentSessionChanged(token); }
    }
}
