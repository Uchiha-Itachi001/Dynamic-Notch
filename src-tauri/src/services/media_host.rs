use crate::models::types::{MediaArtwork, MediaSessionInfo};
use super::vlc;
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindow, IsWindowVisible};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession,
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};

use std::collections::HashMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

struct RefreshState {
    wake: bool,
    force: bool,
}

static REFRESH: (Mutex<RefreshState>, Condvar) = (
    Mutex::new(RefreshState { wake: false, force: false }),
    Condvar::new(),
);
static FETCH_LOCK: Mutex<()> = Mutex::new(());

// A WinRT media provider can delay an operation indefinitely. Only poll an
// outstanding operation, then cancel it so the next refresh can recover.
macro_rules! media_result_within {
    ($operation:expr, $timeout:expr) => {
        $operation.ok().and_then(|operation| {
            const WINRT_ASYNC_STARTED: i32 = 0;
            let deadline = Instant::now() + $timeout;
            while operation.Status().ok()?.0 == WINRT_ASYNC_STARTED {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    let _ = operation.Cancel();
                    return None;
                }
                std::thread::sleep(remaining.min(Duration::from_millis(20)));
            }
            operation.GetResults().ok()
        })
    };
}

mod playback;
pub(crate) use playback::set_playback_stack;

fn sampled_at_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

struct MediaApartment(bool);
impl Drop for MediaApartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { windows::Win32::System::Com::CoUninitialize(); }
        }
    }
}

pub(super) fn init_media_apartment() {
    thread_local! {
        static APARTMENT: MediaApartment =
            MediaApartment(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() });
    }
    APARTMENT.with(|_| {});
}

struct MediaCache {
    manager: Option<GlobalSystemMediaTransportControlsSessionManager>,
    last_fetch: Option<Instant>,
    generation: u64,
    cached_session: Option<MediaSessionInfo>,
    target: Option<MediaTarget>,
    active_app_id: String,
    active_title: String,
    last_active_time: Option<Instant>,
}

static MEDIA_CACHE: Mutex<MediaCache> = Mutex::new(MediaCache {
    manager: None,
    last_fetch: None,
    generation: 0,
    cached_session: None,
    target: None,
    active_app_id: String::new(),
    active_title: String::new(),
    last_active_time: None,
});

struct SendThumb(windows::Win32::System::WinRT::IAgileReference);
unsafe impl Send for SendThumb {}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct ExtractedThumbnail {
    pub base64: String,
    pub is_app_icon: bool,
    pub width: u32,
    pub height: u32,
}

impl SendThumb {
    pub fn from(reference: windows::Storage::Streams::IRandomAccessStreamReference) -> Option<Self> {
        use windows::core::Interface;
        use windows::Win32::System::WinRT::{RoGetAgileReference, AGILEREFERENCE_DEFAULT};

        unsafe {
            RoGetAgileReference(
                AGILEREFERENCE_DEFAULT,
                &windows::Storage::Streams::IRandomAccessStreamReference::IID,
                &reference,
            ).ok().map(Self)
        }
    }

    pub fn extract(&self) -> Option<ExtractedThumbnail> {
        unsafe {
            self.0
                .Resolve::<windows::Storage::Streams::IRandomAccessStreamReference>()
                .ok()
                .and_then(|reference| extract_thumbnail_base64(&reference))
        }
    }
}

struct ArtCacheEntry {
    title: String,
    artist: String,
    art_base64: Option<MediaArtwork>,
    fallback_art_base64: Option<MediaArtwork>,
    attempts: u8,
    retry_after: Instant,
}

const MAX_TRACK_CACHE: usize = 8;
static ART_CACHE: Mutex<Vec<ArtCacheEntry>> = Mutex::new(Vec::new());
static ART_FETCHING: Mutex<bool> = Mutex::new(false);
static LAST_VALID_TRACK: Mutex<Vec<MediaSessionInfo>> = Mutex::new(Vec::new());

pub fn is_genuine_track(title: &str, artist: &str, app_id: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return false;
    }
    let friendly = get_friendly_source_name(app_id).to_lowercase();
    let t_lower = t.to_lowercase();
    let a_lower = artist.trim().to_lowercase();

    let generic_names = [
        "spotify", "chrome", "google chrome", "edge", "microsoft edge",
        "brave", "firefox", "opera", "vivaldi", "arc", "vlc", "vlc media player",
        "media player", "windows media player", "movies & tv", "local media"
    ];

    if generic_names.contains(&t_lower.as_str()) || t_lower == friendly {
        if a_lower.is_empty() || a_lower == t_lower || generic_names.contains(&a_lower.as_str()) {
            return false;
        }
    }

    true
}

fn extract_browser_media_title(raw: &str) -> Option<String> {
    let mut title = raw.trim();
    if title.is_empty() {
        return None;
    }

    let browser_suffixes = [
        " - Personal - Microsoft​ Edge",
        " - Work - Microsoft​ Edge",
        " - Microsoft​ Edge",
        " - Personal - Microsoft Edge",
        " - Work - Microsoft Edge",
        " - Microsoft Edge",
        " - Google Chrome",
        " - Brave",
        " - Mozilla Firefox",
        " - Opera",
        " - Vivaldi",
        " - Arc",
    ];

    for suffix in browser_suffixes {
        if let Some(pos) = title.rfind(suffix) {
            title = &title[..pos];
        }
    }

    let trimmed = title.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("New Tab") || trimmed.eq_ignore_ascii_case("Edge") {
        return None;
    }

    let mut clean_track = trimmed.to_string();

    if clean_track.starts_with('(') {
        if let Some(close_pos) = clean_track.find(')') {
            let inner = &clean_track[1..close_pos];
            if inner.chars().all(|c| c.is_ascii_digit() || c == '+') {
                clean_track = clean_track[close_pos + 1..].trim().to_string();
            }
        }
    }

    if let Some(pos) = clean_track.rfind(" - YouTube") {
        clean_track = clean_track[..pos].trim().to_string();
    } else if let Some(pos) = clean_track.rfind(" | YouTube") {
        clean_track = clean_track[..pos].trim().to_string();
    } else if clean_track.starts_with("YouTube - ") {
        clean_track = clean_track["YouTube - ".len()..].trim().to_string();
    }

    if !clean_track.is_empty() && !clean_track.eq_ignore_ascii_case("YouTube") {
        Some(clean_track)
    } else {
        None
    }
}

fn find_matching_browser_title(app_id_lower: &str) -> Option<String> {
    struct SearchState {
        app_id_lower: String,
        best_title: Option<String>,
        fg_hwnd: HWND,
    }

    let fg_hwnd = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };

    let mut state = SearchState {
        app_id_lower: app_id_lower.to_string(),
        best_title: None,
        fg_hwnd,
    };

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut SearchState);
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }

        let (exe, _) = get_window_exe_path(hwnd);
        let exe_lower = exe.to_lowercase();
        let matches_app = (state.app_id_lower.contains("edge") && exe_lower.contains("msedge"))
            || (state.app_id_lower.contains("chrome") && exe_lower.contains("chrome"))
            || (state.app_id_lower.contains("brave") && exe_lower.contains("brave"))
            || (state.app_id_lower.contains("firefox") && exe_lower.contains("firefox"));

        if matches_app {
            let mut title_buf = [0u16; 512];
            let len = GetWindowTextW(hwnd, &mut title_buf);
            if len > 0 {
                let raw_win_title = String::from_utf16_lossy(&title_buf[..len as usize]);
                if let Some(clean) = extract_browser_media_title(&raw_win_title) {
                    if hwnd == state.fg_hwnd {
                        state.best_title = Some(clean);
                        return BOOL(0); // Focused browser window, stop search immediately!
                    } else if state.best_title.is_none() {
                        state.best_title = Some(clean);
                    }
                }
            }
        }
        BOOL(1)
    }

    unsafe {
        let _ = EnumWindows(
            Some(enum_proc),
            LPARAM(&mut state as *mut _ as isize),
        );
    }

    state.best_title
}

fn inspect_image_dimensions(bytes: &[u8]) -> (u32, u32, bool) {
    let mut width = 0u32;
    let mut height = 0u32;

    // 1. PNG: 8-byte magic [137, 80, 78, 71, 13, 10, 26, 10], then chunk length (4), then IHDR (4), then width (4), height (4)
    if bytes.len() >= 24 && bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        if &bytes[12..16] == b"IHDR" {
            width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
            height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        }
    }
    // 2. JPEG: starts with [0xFF, 0xD8]
    else if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut idx = 2;
        while idx + 9 < bytes.len() {
            if bytes[idx] != 0xFF {
                idx += 1;
                continue;
            }
            let marker = bytes[idx + 1];
            // SOF0 (0xC0), SOF1 (0xC1), SOF2 (0xC2)
            if marker == 0xC0 || marker == 0xC1 || marker == 0xC2 {
                height = u16::from_be_bytes([bytes[idx + 5], bytes[idx + 6]]) as u32;
                width = u16::from_be_bytes([bytes[idx + 7], bytes[idx + 8]]) as u32;
                break;
            }
            if idx + 4 > bytes.len() {
                break;
            }
            let len = u16::from_be_bytes([bytes[idx + 2], bytes[idx + 3]]) as usize;
            if len < 2 {
                break;
            }
            idx += 2 + len;
        }
    }
    // 3. WebP: RIFF ... WEBP
    else if bytes.len() >= 30 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        if &bytes[12..16] == b"VP8 " && bytes.len() >= 30 {
            width = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
            height = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
        } else if &bytes[12..16] == b"VP8L" && bytes.len() >= 25 {
            let b0 = bytes[21] as u32;
            let b1 = bytes[22] as u32;
            let b2 = bytes[23] as u32;
            let b3 = bytes[24] as u32;
            width = 1 + (((b1 & 0x3F) << 8) | b0);
            height = 1 + ((((b3 & 0xF) << 10) | (b2 << 2) | (b1 >> 6)) & 0x3FFF);
        } else if &bytes[12..16] == b"VP8X" && bytes.len() >= 30 {
            width = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            height = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
        }
    }

    // App icons in GSMTC are square and <= 128x128 (e.g. 16x16, 24x24, 32x32, 48x48, 64x64, 128x128).
    // Legitimate video thumbnails or album covers are either 16:9, 4:3, or high-res square (>= 200x200).
    let is_app_icon = (width > 0 && height > 0 && width == height && width <= 128)
        || (width > 0 && height > 0 && width <= 64 && height <= 64);

    (width, height, is_app_icon)
}

fn thumbnail_data_url(mime: &str, bytes: &[u8]) -> String {
    use base64::Engine;

    let mut url = String::with_capacity("data:;base64,".len() + mime.len() + bytes.len().div_ceil(3) * 4);
    url.push_str("data:");
    url.push_str(mime);
    url.push_str(";base64,");
    base64::engine::general_purpose::STANDARD.encode_string(bytes, &mut url);
    url
}

fn extract_thumbnail_base64(thumb_ref: &windows::Storage::Streams::IRandomAccessStreamReference) -> Option<ExtractedThumbnail> {
    use windows::Storage::Streams::DataReader;

    let stream = media_result_within!(thumb_ref.OpenReadAsync(), Duration::from_secs(2))?;
    let size = stream.Size().ok()? as usize;
    if size == 0 || size > 4 * 1024 * 1024 {
        return None;
    }

    let reader = DataReader::CreateDataReader(&stream).ok()?;
    let loaded = media_result_within!(reader.LoadAsync(size as u32), Duration::from_secs(2))?;
    if (loaded as usize) < size {
        return None;
    }

    let mut bytes = vec![0u8; size];
    reader.ReadBytes(&mut bytes).ok()?;
    drop(reader);
    drop(stream);

    let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return None;
    };

    let (width, height, is_app_icon) = inspect_image_dimensions(&bytes);

    Some(ExtractedThumbnail {
        base64: thumbnail_data_url(mime, &bytes),
        is_app_icon,
        width,
        height,
    })
}

/// Clean local file paths, file extensions, and formatting from raw song/video titles
pub fn clean_media_title(raw: &str) -> String {
    let mut title = raw.trim();

    // 1. Strip file URI prefix
    if title.starts_with("file:///") {
        title = title.trim_start_matches("file:///");
    }

    // 2. If title is a full file path (e.g. C:\Downloads\Video.mp4 or /path/to/song.mp3), extract filename
    if let Some(pos) = title.rfind(['\\', '/']) {
        title = &title[pos + 1..];
    }

    // 3. Strip common audio & video file extensions
    let extensions = [
        ".mp3", ".mp4", ".mkv", ".wav", ".flac", ".avi", ".mov", ".webm",
        ".m4a", ".aac", ".opus", ".ogg", ".wma", ".wmv", ".m4v", ".3gp",
        ".ts", ".m2ts", ".vob", ".iso"
    ];
    let mut title_owned = title.to_string();
    for ext in extensions {
        if title_owned.to_lowercase().ends_with(ext) {
            let len = title_owned.len() - ext.len();
            title_owned.truncate(len);
            break;
        }
    }

    // 4. Strip browser download duplicate counters e.g. " [1]", " (1)", " [2]" from end of filename
    let trimmed = title_owned.trim();
    if let Some(stripped) = trimmed.strip_suffix(']') {
        if let Some(pos) = stripped.rfind('[') {
            let inner = &stripped[pos + 1..];
            if inner.chars().all(|c| c.is_ascii_digit()) {
                title_owned = stripped[..pos].trim().to_string();
            }
        }
    } else if let Some(stripped) = trimmed.strip_suffix(')') {
        if let Some(pos) = stripped.rfind('(') {
            let inner = &stripped[pos + 1..];
            if inner.chars().all(|c| c.is_ascii_digit()) {
                title_owned = stripped[..pos].trim().to_string();
            }
        }
    }

    // 5. Replace underscores with spaces if no space exists (e.g. My_Cool_Track -> My Cool Track)
    if title_owned.contains('_') && !title_owned.contains(' ') {
        title_owned = title_owned.replace('_', " ");
    }

    title_owned.trim().to_string()
}

/// Helper to parse "Artist - Title" strings from window titles
fn parse_artist_title(raw_track: &str, default_player: &str) -> (String, String) {
    if let Some((a, t)) = raw_track.split_once(" - ") {
        let clean_a = a.trim().to_string();
        let clean_t = clean_media_title(t);
        if !clean_t.is_empty() && !clean_a.is_empty() {
            return (clean_a, clean_t);
        }
    }
    let clean = clean_media_title(raw_track);
    (default_player.to_string(), clean)
}

/// Derive user-friendly application / service names from SourceAppUserModelId
fn get_friendly_source_name(app_id: &str) -> String {
    let lower = app_id.to_lowercase();
    if lower.contains("zunemusic") || lower.contains("mediaplayer") {
        "Media Player".to_string()
    } else if lower.contains("zunevideo") || lower.contains("movies") {
        "Movies & TV".to_string()
    } else if lower.contains("spotify") {
        "Spotify".to_string()
    } else if lower.contains("vlc") {
        "VLC media player".to_string()
    } else if lower.contains("chrome") {
        "Chrome".to_string()
    } else if lower.contains("edge") || lower.contains("edg") {
        "Edge".to_string()
    } else if lower.contains("brave") {
        "Brave".to_string()
    } else if lower.contains("firefox") {
        "Firefox".to_string()
    } else if lower.contains("opera") {
        "Opera".to_string()
    } else if lower.contains("wmplayer") {
        "Windows Media Player".to_string()
    } else if !app_id.trim().is_empty() {
        if let Some(pos) = app_id.find('!') {
            app_id[pos + 1..].replace(".App", "").replace(".exe", "")
        } else {
            app_id.replace(".exe", "")
        }
    } else {
        "Local Media".to_string()
    }
}

#[derive(Clone, PartialEq)]
enum MediaTarget {
    Windows(GlobalSystemMediaTransportControlsSession),
    Local(LocalPlayer),
}

#[derive(Clone, PartialEq)]
struct LocalPlayer {
    hwnd: isize,
    pid: u32,
    exe: String,
}

impl LocalPlayer {
    fn hwnd(&self) -> Option<HWND> {
        let hwnd = HWND(self.hwnd as *mut _);
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        (self.pid != 0 && pid == self.pid).then_some(hwnd)
    }

    fn supports_shortcut(&self) -> bool {
        self.exe == "vlc.exe" || self.exe == "mpv.exe" || self.exe.starts_with("mpc-hc") ||
            self.exe.starts_with("potplayer") || self.exe.starts_with("mpc-be")
    }

    fn snapshot(&self, title: String, artist: String) -> Option<(MediaSessionInfo, LocalPlayer)> {
        let hwnd = self.hwnd()?;
        let vlc = if self.exe == "vlc.exe" { vlc::snapshot(hwnd) } else { None };
        let playing = vlc.as_ref().and_then(|s| s.playing);
        let duration_ms = vlc.as_ref().and_then(|s| s.duration_ms);
        let position_ms = vlc.as_ref().and_then(|s| s.position_ms);
        let info = MediaSessionInfo {
            session_id: format!("window:{}:{}:{title}", self.pid, self.hwnd),
            title,
            artist,
            album_title: None,
            is_playing: playing.unwrap_or(false),
            playback_state_known: playing.is_some(),
            can_toggle_play_pause: self.supports_shortcut(),
            can_seek: vlc.as_ref().is_some_and(|s| s.can_seek),
            playback_rate: vlc.as_ref().map_or(1.0, |v| v.rate),
            sampled_at_ms: sampled_at_ms(),
            duration_sec: duration_ms.unwrap_or(0) / 1000,
            current_sec: position_ms.unwrap_or(0) / 1000,
            album_art_base64: None,
            fallback_art_base64: None,
            position_ms,
            duration_ms,
        };
        Some((info, self.clone()))
    }
}

struct LocalMediaWin {
    player: LocalPlayer,
    title: String,
}

/// Win32 Local Media Player Fallback Scanner (VLC, MPC-HC, MPV, PotPlayer, foobar2000, AIMP, WMP, KMPlayer, MusicBee, GOM)
/// Scans all top-level windows directly so background/unfocused playback is always detected
fn local_windows() -> Vec<LocalMediaWin> {
    #[derive(Default)]
    struct Scan {
        players: Vec<LocalMediaWin>,
        executables: HashMap<u32, String>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }

        let mut title_buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, &mut title_buf);
        if len == 0 { return BOOL(1); }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return BOOL(1);
        }

        let scan = &mut *(lparam.0 as *mut Scan);
        // Several windows may belong to one process. Resolve it once per scan.
        let exe_lower = scan.executables.entry(pid)
            .or_insert_with(|| get_process_exe_path(pid).0.to_lowercase());

        let is_media_app = exe_lower == "vlc.exe"
            || exe_lower.starts_with("mpc-hc")
            || exe_lower.starts_with("mpc-be")
            || exe_lower.starts_with("potplayer")
            || exe_lower == "mpv.exe"
            || exe_lower == "foobar2000.exe"
            || exe_lower == "aimp.exe"
            || exe_lower == "wmplayer.exe"
            || exe_lower == "musicbee.exe"
            || exe_lower.starts_with("kmplayer")
            || exe_lower.starts_with("gom");

        if is_media_app {
            scan.players.push(LocalMediaWin {
                player: LocalPlayer { hwnd: hwnd.0 as isize, pid, exe: exe_lower.clone() },
                title: String::from_utf16_lossy(&title_buf[..len as usize]),
            });
        }

        BOOL(1)
    }

    let mut scan = Scan::default();
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut scan as *mut _ as isize));
    }

    scan.players
}

fn scan_win32_media_players() -> Option<(MediaSessionInfo, LocalPlayer)> {
    let previous = MEDIA_CACHE.lock().ok().and_then(|cache| {
        cache.cached_session.as_ref().map(|s| s.session_id.clone())
    });
    let mut fallback = None;
    for candidate in local_windows().into_iter().filter_map(local_window_session) {
        if candidate.0.is_playing { return Some(candidate); }
        if fallback.is_none() || previous.as_ref() == Some(&candidate.0.session_id) {
            fallback = Some(candidate);
        }
    }
    fallback
}

fn local_window_session(win: LocalMediaWin) -> Option<(MediaSessionInfo, LocalPlayer)> {
    let exe_lower = win.player.exe.as_str();
    let title_raw = win.title.trim();
    if title_raw.is_empty() {
        return None;
    }

    if exe_lower == "vlc.exe" {
        // Idle state: "VLC media player"
        if title_raw.eq_ignore_ascii_case("VLC media player") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" - VLC media player").trim();
        let (artist, title) = parse_artist_title(track_raw, "VLC media player");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower.starts_with("mpc-hc") || exe_lower.starts_with("mpc-be") {
        if title_raw.eq_ignore_ascii_case("Media Player Classic Home Cinema")
            || title_raw.eq_ignore_ascii_case("MPC-HC")
            || title_raw.eq_ignore_ascii_case("MPC-BE")
        {
            return None;
        }
        let track_raw = title_raw
            .trim_end_matches(" - MPC-HC")
            .trim_end_matches(" - MPC-BE")
            .trim();
        let (artist, title) = parse_artist_title(track_raw, "MPC-HC");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower.starts_with("potplayer") {
        if title_raw.eq_ignore_ascii_case("PotPlayer")
            || title_raw.eq_ignore_ascii_case("Daum PotPlayer")
        {
            return None;
        }
        let track_raw = title_raw
            .trim_end_matches(" - PotPlayer")
            .trim_end_matches(" - Daum PotPlayer")
            .trim();
        let (artist, title) = parse_artist_title(track_raw, "PotPlayer");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower == "mpv.exe" {
        if title_raw.eq_ignore_ascii_case("mpv") {
            return None;
        }
        let track_raw = title_raw
            .trim_start_matches("mpv - ")
            .trim_end_matches(" - mpv")
            .trim();
        let (artist, title) = parse_artist_title(track_raw, "mpv");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower == "foobar2000.exe" {
        if title_raw.eq_ignore_ascii_case("foobar2000") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" [foobar2000]").trim();
        let (artist, title) = parse_artist_title(track_raw, "foobar2000");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower == "aimp.exe" {
        if title_raw.eq_ignore_ascii_case("AIMP") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" - AIMP").trim();
        let (artist, title) = parse_artist_title(track_raw, "AIMP");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower == "wmplayer.exe" {
        if title_raw.eq_ignore_ascii_case("Windows Media Player") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" - Windows Media Player").trim();
        let (artist, title) = parse_artist_title(track_raw, "Windows Media Player");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower == "musicbee.exe" {
        if title_raw.eq_ignore_ascii_case("MusicBee") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" - MusicBee").trim();
        let (artist, title) = parse_artist_title(track_raw, "MusicBee");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower.starts_with("kmplayer") {
        if title_raw.eq_ignore_ascii_case("KMPlayer") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" - KMPlayer").trim();
        let (artist, title) = parse_artist_title(track_raw, "KMPlayer");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    } else if exe_lower.starts_with("gom") {
        if title_raw.eq_ignore_ascii_case("GOM Player") {
            return None;
        }
        let track_raw = title_raw.trim_end_matches(" - GOM Player").trim();
        let (artist, title) = parse_artist_title(track_raw, "GOM Player");
        if !title.is_empty() {
            return win.player.snapshot(title, artist);
        }
    }
    None
}

fn acquire_session_manager() -> Option<GlobalSystemMediaTransportControlsSessionManager> {
    init_media_apartment();
    if let Ok(guard) = MEDIA_CACHE.lock() {
        if let Some(ref mgr) = guard.manager {
            return Some(mgr.clone());
        }
    }
    let mgr = media_result_within!(
        GlobalSystemMediaTransportControlsSessionManager::RequestAsync(),
        Duration::from_secs(2)
    )?;
    if let Ok(mut guard) = MEDIA_CACHE.lock() {
        guard.manager = Some(mgr.clone());
    }
    Some(mgr)
}

fn refresh_session_manager() -> Option<GlobalSystemMediaTransportControlsSessionManager> {
    if let Ok(mut guard) = MEDIA_CACHE.lock() {
        guard.manager = None;
    }
    acquire_session_manager()
}

fn is_session_active_status(status: Option<GlobalSystemMediaTransportControlsSessionPlaybackStatus>) -> bool {
    !matches!(
        status,
        Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed)
            | Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped)
    )
}

#[derive(serde::Serialize)]
pub struct PlayerOption {
    id: u64,
    name: String,
    title: String,
    playing: bool,
    selected: bool,
}

#[derive(Default)]
struct PlayerSelection {
    next_id: u64,
    choices: Vec<(u64, MediaTarget)>,
    pinned: Option<MediaTarget>,
}

static PLAYERS: std::sync::LazyLock<Mutex<PlayerSelection>> = std::sync::LazyLock::new(Default::default);

// The picker exposes short-lived handles, never window handles or commands from JS.
// Keep the session object across track changes, even for two sessions of one browser.
pub fn list_players() -> Result<Vec<PlayerOption>, String> {
    init_media_apartment();
    let mut sources = Vec::new();
    if let Some(sessions) = acquire_session_manager().and_then(|m| m.GetSessions().ok()) {
        for session in sessions {
            let status = session.GetPlaybackInfo().ok().and_then(|info| info.PlaybackStatus().ok());
            if !is_session_active_status(status) { continue; }
            let app = session.SourceAppUserModelId().unwrap_or_default().to_string();
            let title = media_result_within!(session.TryGetMediaPropertiesAsync(), Duration::from_millis(350))
                .and_then(|p| p.Title().ok()).unwrap_or_default().to_string();
            let name = if title.to_lowercase().contains("youtube") || app.to_lowercase().contains("youtube") {
                "YouTube".to_owned()
            } else { get_friendly_source_name(&app) };
            sources.push((MediaTarget::Windows(session), name, title,
                status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)));
        }
    }
    for (info, player) in local_windows().into_iter().filter_map(local_window_session) {
        let name = get_friendly_source_name(&player.exe);
        if sources.iter().any(|(_, n, t, _)| n == &name && clean_media_title(t) == info.title) { continue; }
        sources.push((MediaTarget::Local(player), name, info.title, info.is_playing));
    }
    let mut state = PLAYERS.lock().map_err(|_| "Player list unavailable")?;
    state.choices.clear();
    let mut result = vec![PlayerOption {
        id: 0, name: "Automatic".into(), title: "Follow the active player".into(),
        playing: false, selected: state.pinned.is_none(),
    }];
    for (target, name, title, playing) in sources {
        state.next_id += 1;
        let id = state.next_id;
        let selected = state.pinned.as_ref() == Some(&target);
        state.choices.push((id, target));
        result.push(PlayerOption { id, name, title, playing, selected });
    }
    Ok(result)
}

pub fn select_player(id: u64) -> Result<(), String> {
    init_media_apartment();
    let _scan = FETCH_LOCK.lock().map_err(|_| "Player unavailable")?;
    let selection = if id == 0 { None } else {
        let target = PLAYERS.lock().map_err(|_| "Player list unavailable")?.choices.iter()
            .find(|(key, _)| *key == id)
            .ok_or("The player list changed. Refresh and try again.")?.1.clone();
        if !target_is_active(&target) { return Err("This player closed. Refresh and try again.".into()); }
        Some(target)
    };
    PLAYERS.lock().map_err(|_| "Player list unavailable")?.pinned = selection;
    // Invalidate the previous transport immediately, before the watcher has
    // finished reading metadata for the new player.
    if let Ok(mut cache) = MEDIA_CACHE.lock() { cache.target = None; }
    notify_media_changed();
    Ok(())
}

fn target_is_active(target: &MediaTarget) -> bool {
    match target {
        MediaTarget::Local(player) => player.hwnd().is_some(),
        MediaTarget::Windows(player) => {
            let status = player.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).ok();
            is_session_active_status(status) && acquire_session_manager()
                .and_then(|mgr| mgr.GetSessions().ok())
                .is_some_and(|sessions| sessions.into_iter().any(|s| s == *player))
        }
    }
}

fn pinned_target() -> Option<MediaTarget> {
    let target = PLAYERS.lock().ok()?.pinned.clone()?;
    if target_is_active(&target) { return Some(target); }
    PLAYERS.lock().ok()?.pinned = None;
    None
}

fn select_best_gsmtc_session(
    mgr: &GlobalSystemMediaTransportControlsSessionManager,
) -> Result<Option<GlobalSystemMediaTransportControlsSession>, windows::core::Error> {
    let current = mgr.GetCurrentSession().ok();
    if let Some(ref curr) = current {
        let status = curr.GetPlaybackInfo().ok().and_then(|info| info.PlaybackStatus().ok());
        if status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            && !playback::is_pending_pause(curr)
        {
            return Ok(Some(curr.clone()));
        }
    }

    let sessions = mgr.GetSessions()?;
    let mut best = None;
    for session in sessions {
        let playback_status = session.GetPlaybackInfo().ok().and_then(|info| info.PlaybackStatus().ok());
        if !is_session_active_status(playback_status) {
            continue;
        }
        let not_pending_pause = !playback::is_pending_pause(&session);
        let is_playing = playback_status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);
        let last_updated = session.GetTimelineProperties().ok()
            .and_then(|tl| tl.LastUpdatedTime().ok())
            .map(|t| t.UniversalTime)
            .unwrap_or(0);
        let rank = (not_pending_pause, is_playing, last_updated);
        if best.as_ref().is_none_or(|(best_rank, _)| rank > *best_rank) {
            best = Some((rank, session));
        }
    }

    if let Some((_, session)) = best {
        return Ok(Some(session));
    }

    if let Some(curr) = current {
        let curr_status = curr.GetPlaybackInfo().ok().and_then(|info| info.PlaybackStatus().ok());
        if is_session_active_status(curr_status) {
            return Ok(Some(curr));
        }
    }
    Ok(None)
}

struct TimelineBounds {
    start: i64,
    end: i64,
    seek_min: i64,
    seek_max: i64,
}

impl TimelineBounds {
    fn from_properties(timeline: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionTimelineProperties) -> Self {
        let start = timeline.StartTime().map(|v| v.Duration).unwrap_or(0);
        let min = timeline.MinSeekTime().map(|v| v.Duration).unwrap_or(start);
        let max = timeline.MaxSeekTime().map(|v| v.Duration).unwrap_or(0);
        let end = timeline.EndTime().map(|v| v.Duration).unwrap_or(0).max(max).max(start);
        let (seek_min, seek_max) = if max > min {
            (min.clamp(start, end), max.clamp(start, end))
        } else { (start, end) };
        Self { start, end, seek_min, seek_max }
    }

    fn duration_ms(&self) -> Option<u64> {
        let ms = self.end.saturating_sub(self.start) / 10_000;
        (ms > 0).then_some(ms as u64)
    }

    fn position_ms(&self, position: i64, elapsed_ms: u64, rate: f64) -> u64 {
        let relative = position.saturating_sub(self.start) / 10_000;
        let ms = relative.saturating_add((elapsed_ms as f64 * rate) as i64).max(0) as u64;
        self.duration_ms().map_or(ms, |end| end.min(ms))
    }

    fn seek_ticks(&self, seconds: f64) -> i64 {
        self.start.saturating_add((seconds * 10_000_000.0) as i64).clamp(self.seek_min, self.seek_max)
    }
}

fn filetime_to_unix_ms(ticks: i64) -> Option<u64> {
    let unix_ticks = ticks.checked_sub(116_444_736_000_000_000)?;
    (unix_ticks >= 0).then_some(unix_ticks as u64 / 10_000)
}

#[cfg(test)]
mod transport_tests {
    use super::*;

    #[test]
    #[ignore = "read-only check on a Windows desktop with active players"]
    fn enumerate_players() {
        let items = list_players().unwrap();
        assert_eq!(items[0].id, 0);
        assert_eq!(items.iter().filter(|item| item.selected).count(), 1);
        let choices = PLAYERS.lock().unwrap().choices.clone();
        assert_eq!(choices.len() + 1, items.len());
        println!("{} active players", choices.len());
        for (_, player) in choices { assert!(target_is_active(&player)); }
    }

    #[test]
    fn timeline_with_nonzero_origin_and_limited_seek_range() {
        let bounds = TimelineBounds { start: 50_000_000, end: 150_000_000, seek_min: 60_000_000, seek_max: 130_000_000 };
        assert_eq!(bounds.duration_ms(), Some(10_000));
        assert_eq!(bounds.position_ms(90_000_000, 1000, 1.5), 5500);
        assert_eq!(bounds.seek_ticks(0.0), 60_000_000);
        assert_eq!(bounds.seek_ticks(2.25), 72_500_000);
        assert_eq!(bounds.seek_ticks(100.0), 130_000_000);
        assert_eq!(bounds.position_ms(20_000_000, 0, 1.0), 0);
        assert_eq!(bounds.position_ms(130_000_000, 3000, 1.0), 10_000);
    }

    #[test]
    fn watcher_publishes_late_artwork_on_the_same_playing_session() {
        let previous = MediaSessionInfo {
            session_id: "test-player".to_owned(),
            title: "Song".to_owned(),
            artist: "Artist".to_owned(),
            album_title: None,
            is_playing: true,
            playback_state_known: true,
            can_toggle_play_pause: true,
            can_seek: true,
            playback_rate: 1.0,
            sampled_at_ms: 1_000,
            duration_sec: 100,
            current_sec: 5,
            album_art_base64: None,
            fallback_art_base64: None,
            position_ms: Some(5_000),
            duration_ms: Some(100_000),
        };
        let mut next = previous.clone();
        next.sampled_at_ms = 2_000;
        next.position_ms = Some(6_000);
        assert!(!changed(&previous, &next));

        next.position_ms = Some(6_180);
        assert!(changed(&previous, &next));
        next.position_ms = Some(6_000);

        next.fallback_art_base64 = Some("data:image/png;base64,app".to_owned().into());
        assert!(changed(&previous, &next));
        let with_fallback = next.clone();

        next.album_art_base64 = Some("data:image/png;base64,cover".to_owned().into());
        assert!(changed(&with_fallback, &next));
        assert!(!changed(&next, &next.clone()));
        let serialized = serde_json::to_value(&next).unwrap();
        assert_eq!(serialized["album_art_base64"], "data:image/png;base64,cover");
    }

    #[test]
    #[ignore = "requires a playing test video and NOTCH_TEST_MEDIA_TITLE"]
    fn live_video_transport() {
        let title = std::env::var("NOTCH_TEST_MEDIA_TITLE").expect("set the exact test video title");
        let sample = || {
            notify_media_changed();
            let session = get_current_media_session().expect("expected the test video");
            assert_eq!(session.title, title);
            session
        };
        let first = sample();
        assert!(first.can_seek && first.is_playing && first.can_toggle_play_pause, "{first:?}");
        let id = Some(first.session_id.as_str());
        toggle_play_pause(id).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let paused = sample();
        assert!(!paused.is_playing, "{paused:?}");
        std::thread::sleep(Duration::from_millis(1100));
        assert_eq!(sample().current_sec, paused.current_sec);
        let destination = if paused.current_sec < first.duration_sec / 2 { 0.7 } else { 0.3 } * first.duration_sec as f64;
        seek_media(destination, id).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let sought = sample();
        assert!(!sought.is_playing);
        assert!(sought.current_sec.abs_diff(destination as u64) <= (first.duration_sec / 300).max(2), "requested {destination}s, got {sought:?}");
        toggle_play_pause(id).unwrap();
        std::thread::sleep(Duration::from_millis(1600));
        let resumed = sample();
        assert!(resumed.is_playing && resumed.current_sec > sought.current_sec, "{resumed:?}");
        assert!(seek_media(0.0, Some("a different video")).is_err());
        println!("Duration {}s, paused at {}s, sought to {}s, resumed at {}s", first.duration_sec, paused.current_sec, sought.current_sec, resumed.current_sec);
    }
}

pub fn get_current_media_session() -> Option<MediaSessionInfo> {
    // A watcher, a command refresh, and an initial UI read can arrive together.
    let _fetch = FETCH_LOCK.lock().ok()?;
    let now = Instant::now();

    // 1. Check TTL cache snapshot to serve concurrent UI widgets without COM churn
    let generation = {
        let guard = MEDIA_CACHE.lock().ok()?;
        if let Some(last_time) = guard.last_fetch {
            if now.duration_since(last_time) < Duration::from_millis(750) {
                return guard.cached_session.clone();
            }
        }
        guard.generation
    };

    init_media_apartment();

    let pinned = pinned_target();
    let mut pinned_local = None;
    let mut selected_session = None;
    if let Some(MediaTarget::Local(player)) = &pinned {
        pinned_local = local_windows().into_iter().find(|win| &win.player == player)
            .and_then(local_window_session);
        if pinned_local.is_none() { PLAYERS.lock().ok()?.pinned = None; }
    }
    let pinned_windows = matches!(pinned, Some(MediaTarget::Windows(_)));
    if let Some(MediaTarget::Windows(session)) = pinned {
        selected_session = Some(session);
    } else if let Some(mgr) = pinned_local.is_none().then(acquire_session_manager).flatten() {
        selected_session = match select_best_gsmtc_session(&mgr) {
            Ok(session) => session,
            Err(_) => refresh_session_manager()
                .and_then(|fresh_mgr| select_best_gsmtc_session(&fresh_mgr).ok().flatten()),
        };
    }

    let mut session_info: Option<MediaSessionInfo> = None;
    let mut resolved_app_id = String::new();
    let mut resolved_title = String::new();

    if let Some(ref session) = selected_session {
        let playback_info = session.GetPlaybackInfo().ok();
        let playback_status = playback_info.as_ref().and_then(|info| info.PlaybackStatus().ok());
        let is_closed_or_stopped = playback_status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed)
            || playback_status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped);

        if !is_closed_or_stopped {
            let is_playing = playback_status == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);
            let controls = playback_info.as_ref().and_then(|info| info.Controls().ok());
            let can_toggle_play_pause = controls.as_ref().is_some_and(|controls| {
                controls.IsPlayPauseToggleEnabled().unwrap_or(false) ||
                    if is_playing { controls.IsPauseEnabled() } else { controls.IsPlayEnabled() }.unwrap_or(false)
            });
            let playback_rate = playback_info.as_ref().and_then(|info| info.PlaybackRate().ok())
                .and_then(|rate| rate.Value().ok()).filter(|rate| rate.is_finite()).unwrap_or(1.0);

            let app_id = session.SourceAppUserModelId().map(|s| s.to_string()).unwrap_or_default();
            let props = media_result_within!(session.TryGetMediaPropertiesAsync(), Duration::from_secs(2));

            let (raw_title, raw_artist, mut album_title) = if let Some(ref p) = props {
                let t = p.Title().map(|s| s.to_string()).unwrap_or_default();
                let a = p.Artist().map(|s| s.to_string()).unwrap_or_default();
                let alb = p.AlbumTitle().map(|s| s.to_string()).ok();
                (t, a, alb)
            } else {
                (String::new(), String::new(), None)
            };

            // Extract clean title with local path/extension filtering
            let mut title = if !raw_title.trim().is_empty() {
                clean_media_title(&raw_title)
            } else if let Some(ref alb) = album_title {
                if !alb.trim().is_empty() {
                    clean_media_title(alb)
                } else {
                    get_friendly_source_name(&app_id)
                }
            } else {
                get_friendly_source_name(&app_id)
            };

            // Cross-reference open browser windows only if GSMTC title is truly empty or generic
            let app_id_lower = app_id.to_lowercase();
            let is_browser_session = app_id_lower.contains("edge") || app_id_lower.contains("edg")
                || app_id_lower.contains("chrome") || app_id_lower.contains("brave")
                || app_id_lower.contains("firefox") || app_id_lower.contains("opera");

            if is_browser_session {
                let t_lower = title.to_lowercase();
                let is_generic = t_lower.is_empty()
                    || t_lower == "edge"
                    || t_lower == "chrome"
                    || t_lower == "brave"
                    || t_lower == "firefox"
                    || t_lower == "opera"
                    || t_lower == "youtube";

                // Never overwrite a valid track title with a browser tab title!
                if is_generic {
                    if let Some(b_title) = find_matching_browser_title(&app_id_lower) {
                        title = b_title;
                    }
                }

                // GSMTC sometimes keeps the browser suffix in the media
                // property even though the browser window title contains the
                // clean song name. Strip only known browser/YouTube suffixes;
                // never replace a valid non-browser track with a tab title.
                let raw_title_lower = raw_title.to_lowercase();
                if raw_title_lower.contains("youtube")
                    || raw_title_lower.ends_with(" - google chrome")
                    || raw_title_lower.ends_with(" - microsoft edge")
                    || raw_title_lower.ends_with(" - brave")
                    || raw_title_lower.ends_with(" - mozilla firefox")
                {
                    if let Some(clean_browser_title) = extract_browser_media_title(&raw_title) {
                        let cleaned = clean_media_title(&clean_browser_title);
                        if !cleaned.is_empty() {
                            title = cleaned;
                        }
                    }
                }
            }

            resolved_app_id = app_id.clone();

            // Extract clean artist or fallback to application/source name
            let mut artist = if !raw_artist.trim().is_empty() {
                raw_artist.trim().to_string()
            } else {
                get_friendly_source_name(&app_id)
            };

            // If current title/artist is generic or empty (e.g. app paused or properties dropped),
            // recover from LAST_VALID_TRACK so paused track is firmly preserved!
            let current_is_genuine = is_genuine_track(&title, &artist, &app_id);
            if !current_is_genuine {
                if let Ok(guard) = LAST_VALID_TRACK.lock() {
                    let prefix = format!("gsmtc:{app_id}\n");
                    if let Some(last) = guard.iter().find(|s| s.session_id.starts_with(&prefix)) {
                        title = last.title.clone();
                        artist = last.artist.clone();
                        if album_title.is_none() {
                            album_title = last.album_title.clone();
                        }
                    }
                }
            }

            let has_track_details = !title.trim().is_empty() || !artist.trim().is_empty();
            resolved_title = title.clone();
            if has_track_details || is_playing {
                let timeline = session.GetTimelineProperties().ok();
                let sampled_at_ms = sampled_at_ms();
                let session_id = format!("gsmtc:{app_id}\n{title}\n{artist}");
                let mut duration_ms = None;
                let mut position_ms = None;
                let mut can_seek = false;
                if let Some(timeline) = timeline {
                    let bounds = TimelineBounds::from_properties(&timeline);
                    duration_ms = bounds.duration_ms();
                    let last_updated = timeline.LastUpdatedTime().ok()
                        .and_then(|last| filetime_to_unix_ms(last.UniversalTime));
                    position_ms = timeline.Position().ok()
                        .filter(|pos| duration_ms.is_some() || pos.Duration != bounds.start || last_updated.is_some())
                        .map(|pos| {
                        let elapsed_ms = if is_playing {
                            last_updated.map(|last| sampled_at_ms.saturating_sub(last)).unwrap_or(0)
                        } else { 0 };
                        bounds.position_ms(pos.Duration, elapsed_ms, playback_rate)
                    });
                    can_seek = bounds.seek_max > bounds.seek_min && controls.as_ref()
                        .is_some_and(|c| c.IsPlaybackPositionEnabled().unwrap_or(false));
                }

                // Players can omit timing during buffering or while paused.
                if duration_ms.is_none() || (!is_playing && position_ms.is_none()) {
                    if let Ok(guard) = LAST_VALID_TRACK.lock() {
                        if let Some(last) = guard.iter().find(|last| last.session_id == session_id) {
                            duration_ms = duration_ms.or(last.duration_ms);
                            if !is_playing { position_ms = position_ms.or(last.position_ms); }
                        }
                    }
                }

                // Asynchronous, non-blocking thumbnail extraction on background thread without stalling UI
                let mut album_art_base64 = None;
                let mut fallback_art_base64 = None;
                let mut needs_spawn = false;

                if let Ok(mut art_guard) = ART_CACHE.lock() {
                    if let Some(pos) = art_guard.iter().position(|entry| entry.title == title && entry.artist == artist) {
                        if pos > 0 {
                            let hit = art_guard.remove(pos);
                            art_guard.insert(0, hit);
                        }
                        let entry = &art_guard[0];
                        album_art_base64 = entry.art_base64.clone();
                        fallback_art_base64 = entry.fallback_art_base64.clone();
                        needs_spawn = entry.art_base64.is_none()
                            && entry.attempts < 3
                            && Instant::now() >= entry.retry_after;
                    } else {
                        needs_spawn = true;
                    }
                }

                // If album art was not found in ART_CACHE, check LAST_VALID_TRACK for the same title
                if album_art_base64.is_none() {
                    if let Ok(guard) = LAST_VALID_TRACK.lock() {
                        if let Some(last) = guard.iter().find(|last| last.title == title && last.artist == artist && last.album_art_base64.is_some()) {
                            album_art_base64 = last.album_art_base64.clone();
                        }
                    }
                }

                // Keep only one extraction in flight. A subsequent snapshot will pick up the latest track.
                if needs_spawn {
                    if let Some(send_thumb) = props.as_ref().and_then(|p| p.Thumbnail().ok()).and_then(SendThumb::from) {
                        let should_spawn = ART_FETCHING.lock().is_ok_and(|mut fetching| {
                            !std::mem::replace(&mut *fetching, true)
                        });

                        if should_spawn {
                            let t_clone = title.clone();
                            let a_clone = artist.clone();
                            let attempt = ART_CACHE.lock()
                                .ok()
                                .and_then(|guard| guard.iter()
                                    .find(|entry| entry.title == t_clone && entry.artist == a_clone)
                                    .map(|entry| entry.attempts.saturating_add(1)))
                                .unwrap_or(1);
                            // Small stack: art extraction is I/O-bound, not recursion-heavy
                            let spawn = std::thread::Builder::new()
                                .stack_size(256 * 1024)
                                .spawn(move || {
                                init_media_apartment();
                                let (art_val, fallback_art) = match send_thumb.extract() {
                                    // Browsers can publish a large square app icon as the media thumbnail.
                                    // Keep ambiguous images eligible as a fallback while looking for track art.
                                    Some(image) if image.is_app_icon || (is_browser_session
                                        && image.width > 0 && image.width == image.height
                                        && image.width <= 256) => (None, Some(image.base64.into())),
                                    Some(image) => (Some(image.base64.into()), None),
                                    None => (None, ART_CACHE.lock().ok().and_then(|guard| {
                                        guard.iter()
                                            .find(|entry| entry.title == t_clone && entry.artist == a_clone)
                                            .and_then(|entry| entry.fallback_art_base64.clone())
                                    })),
                                };

                                let retry_after = Instant::now()
                                    + if art_val.is_none() && attempt < 3 {
                                        Duration::from_millis(900)
                                    } else {
                                        Duration::from_secs(3600)
                                    };
                                let mut artwork_changed = false;
                                if let Ok(mut art_guard) = ART_CACHE.lock() {
                                    if let Some(pos) = art_guard.iter().position(|entry| entry.title == t_clone && entry.artist == a_clone) {
                                        let existing = art_guard.remove(pos);
                                        artwork_changed = existing.art_base64 != art_val || existing.fallback_art_base64 != fallback_art;
                                    } else {
                                        artwork_changed = art_val.is_some() || fallback_art.is_some();
                                    }
                                    art_guard.insert(0, ArtCacheEntry {
                                        title: t_clone.clone(),
                                        artist: a_clone.clone(),
                                        art_base64: art_val.clone(),
                                        fallback_art_base64: fallback_art.clone(),
                                        attempts: attempt,
                                        retry_after,
                                    });
                                    art_guard.truncate(MAX_TRACK_CACHE);
                                }

                                if art_val.is_some() {
                                    if let Ok(mut last_guard) = LAST_VALID_TRACK.lock() {
                                        for last in last_guard.iter_mut() {
                                            if last.title == t_clone && last.artist == a_clone {
                                                last.album_art_base64 = art_val.clone();
                                            }
                                        }
                                    }
                                }
                                if let Ok(mut fetching) = ART_FETCHING.lock() {
                                    *fetching = false;
                                }
                                if artwork_changed {
                                    notify_media_changed();
                                }
                            });
                            if spawn.is_err() {
                                if let Ok(mut fetching) = ART_FETCHING.lock() {
                                    *fetching = false;
                                }
                            }
                        }
                    }
                }

                let session_info_obj = MediaSessionInfo {
                    title: title.clone(),
                    artist: artist.clone(),
                    album_title: album_title.clone(),
                    is_playing,
                    duration_sec: duration_ms.unwrap_or(0) / 1000,
                    current_sec: position_ms.unwrap_or(0) / 1000,
                    session_id,
                    playback_state_known: playback_status.is_some(),
                    can_toggle_play_pause,
                    can_seek,
                    playback_rate,
                    sampled_at_ms,
                    album_art_base64,
                    fallback_art_base64,
                    position_ms,
                    duration_ms,
                };

                // Keep LAST_VALID_TRACK fresh across recent apps so player switches keep art/duration.
                if is_genuine_track(&title, &artist, &app_id) {
                    if let Ok(mut guard) = LAST_VALID_TRACK.lock() {
                        let mut entry = session_info_obj.clone();
                        if entry.album_art_base64.is_none() {
                            if let Some(prev) = guard.iter().find(|p| p.title == entry.title && p.artist == entry.artist) {
                                entry.album_art_base64 = prev.album_art_base64.clone();
                            }
                        }
                        if let Some(pos) = guard.iter().position(|p| p.session_id == entry.session_id) {
                            guard.remove(pos);
                        }
                        guard.insert(0, entry);
                        guard.truncate(MAX_TRACK_CACHE);
                    }
                }

                session_info = Some(session_info_obj);
            }
        }
    }

    // 3. Priority Arbitration between WinRT GSMTC and Win32 Media Players
    let should_scan_win32 = session_info
        .as_ref()
        .map(|session| {
            !session.is_playing
                || session.title.is_empty()
                || selected_session.as_ref().is_some_and(playback::is_pending_pause)
        })
        .unwrap_or(true);
    let win32_media = if !pinned_windows && should_scan_win32 {
        pinned_local.or_else(scan_win32_media_players)
    } else {
        None
    };

    let mut cache = MEDIA_CACHE.lock().ok()?;
    // Keep the same local video selected when it pauses next to an idle browser.
    let pick_local = win32_media.as_ref().is_some_and(|(local, _)| {
        session_info.is_none() || local.is_playing ||
            cache.cached_session.as_ref().is_some_and(|last| last.session_id == local.session_id)
    });
    let (mut final_session, target) = if pick_local {
        let (info, player) = win32_media?;
        resolved_app_id = player.exe.clone();
        resolved_title = info.title.clone();
        (Some(info), Some(MediaTarget::Local(player)))
    } else {
        let target = session_info.as_ref().and(selected_session).map(MediaTarget::Windows);
        (session_info, target)
    };

    // Track Transition Grace Period:
    // If GSMTC briefly dropped during a track switch (e.g. Next Song buffering for 0.5 - 2.5s),
    // hold the last valid track in standby so the session doesn't abruptly drop to clock/battery.
    if let Some(ref s) = final_session {
        if !s.title.is_empty() {
            cache.last_active_time = Some(now);
        }
    } else if let Some(last_active) = cache.last_active_time {
        if now.duration_since(last_active) < Duration::from_millis(2500) {
            if let Some(last) = cache.cached_session.as_ref() {
                let mut standby = last.clone();
                standby.is_playing = false;
                standby.can_seek = false;
                standby.can_toggle_play_pause = false;
                final_session = Some(standby);
            }
        }
    }

    // When no media player is active/running past grace period, wipe stale caches
    if final_session.is_none() {
        cache.last_active_time = None;
        if let Ok(mut guard) = LAST_VALID_TRACK.lock() {
            guard.clear();
        }
        if let Ok(mut guard) = ART_CACHE.lock() {
            guard.clear();
        }
    }
    cache.target = target;
    cache.active_app_id = resolved_app_id;
    cache.active_title = resolved_title;
    // Commands and the artwork worker can request a refresh while the native scan is running.
    cache.last_fetch = (cache.generation == generation).then_some(now);
    cache.cached_session = final_session.clone();

    final_session
}

pub fn cached_media_session() -> Option<MediaSessionInfo> {
    MEDIA_CACHE.lock().ok()?.cached_session.clone()
}

pub fn notify_media_changed() {
    if let Ok(mut cache) = MEDIA_CACHE.lock() {
        cache.last_fetch = None;
        cache.generation = cache.generation.wrapping_add(1);
    }
    if let Ok(mut pending) = REFRESH.0.lock() {
        pending.wake = true;
        pending.force = true;
        REFRESH.1.notify_one();
    }
}

pub(super) fn wake_media_watcher() {
    if let Ok(mut cache) = MEDIA_CACHE.lock() {
        cache.last_fetch = None;
        cache.generation = cache.generation.wrapping_add(1);
    }
    if let Ok(mut pending) = REFRESH.0.lock() {
        pending.wake = true;
        REFRESH.1.notify_one();
    }
}

fn changed(previous: &MediaSessionInfo, next: &MediaSessionInfo) -> bool {
    let elapsed = next.sampled_at_ms.saturating_sub(previous.sampled_at_ms);
    let predicted = previous.position_ms.unwrap_or(0) as f64
        + if previous.is_playing { elapsed as f64 * previous.playback_rate } else { 0.0 };
    // Native timelines can correct within a word. Window-title players expose whole-second labels.
    let tolerance_ms = if !next.is_playing { 0.0 } else if next.session_id.starts_with("window:") { 1250.0 } else { 16.0 };
    previous.session_id != next.session_id || previous.is_playing != next.is_playing
        || previous.title != next.title || previous.artist != next.artist
        || previous.album_title != next.album_title
        || previous.album_art_base64 != next.album_art_base64
        || previous.fallback_art_base64 != next.fallback_art_base64
        || previous.duration_ms != next.duration_ms || previous.playback_rate != next.playback_rate
        || previous.position_ms.is_some() != next.position_ms.is_some()
        || previous.can_seek != next.can_seek || previous.can_toggle_play_pause != next.can_toggle_play_pause
        || previous.playback_state_known != next.playback_state_known
        || next.position_ms.is_some_and(|pos| (pos as f64 - predicted).abs() > tolerance_ms)
}

pub fn start_watcher(app: tauri::AppHandle) {
    playback::ensure_media_event_worker();
    std::thread::spawn(move || {
        use tauri::Emitter;
        let mut previous: Option<MediaSessionInfo> = None;
        let mut force = false;
        loop {
            let next = get_current_media_session();
            let publish = force || match (&previous, &next) {
                (Some(old), Some(new)) => changed(old, new),
                (None, None) => false,
                _ => true,
            };
            if publish {
                let _ = app.emit("media-session-updated", &next);
                previous = next;
            }
            let interval = if previous.as_ref().is_some_and(|s| s.is_playing) { 1000 } else { 1500 };
            let Ok(pending) = REFRESH.0.lock() else { return };
            let Ok((mut pending, _)) = REFRESH.1.wait_timeout_while(pending, Duration::from_millis(interval), |p| !p.wake) else { return };
            pending.wake = false;
            force = std::mem::take(&mut pending.force);
        }
    });
}

fn send_vk(vk: u8) {
    unsafe {
        keybd_event(vk, 0, KEYBD_EVENT_FLAGS(0), 0);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
    }
}

fn target(session_id: Option<&str>) -> Result<MediaTarget, String> {
    init_media_apartment();
    let cache = MEDIA_CACHE.lock().map_err(|_| "Player unavailable")?;
    let snapshot = cache.cached_session.as_ref().ok_or("Player closed")?;
    if session_id.is_some_and(|id| id != snapshot.session_id) { return Err("Media changed".into()); }
    cache.target.clone().ok_or_else(|| "Player unavailable".into())
}

fn command_result(accepted: bool) -> Result<(), String> {
    notify_media_changed();
    accepted.then_some(()).ok_or_else(|| "The player could not perform this command".into())
}

fn local_key(hwnd: HWND, key: usize) -> bool {
    use windows::Win32::{Foundation::WPARAM, UI::WindowsAndMessaging::{PostMessageW, WM_KEYDOWN, WM_KEYUP}};
    unsafe {
        PostMessageW(Some(hwnd), WM_KEYDOWN, WPARAM(key), LPARAM(1)).is_ok()
            && PostMessageW(Some(hwnd), WM_KEYUP, WPARAM(key), LPARAM(0xC0000001u32 as isize)).is_ok()
    }
}

pub fn toggle_play_pause(session_id: Option<&str>) -> Result<(), String> {
    let accepted = match target(session_id)? {
        MediaTarget::Windows(s) => {
            let info = s.GetPlaybackInfo().map_err(|e| e.to_string())?;
            let controls = info.Controls().map_err(|e| e.to_string())?;
            let playing = info.PlaybackStatus().ok() == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);
            let explicit = if playing && controls.IsPauseEnabled().unwrap_or(false) {
                s.TryPauseAsync().and_then(|op| op.get()).unwrap_or(false)
            } else if !playing && controls.IsPlayEnabled().unwrap_or(false) {
                s.TryPlayAsync().and_then(|op| op.get()).unwrap_or(false)
            } else { false };
            explicit || (controls.IsPlayPauseToggleEnabled().unwrap_or(false)
                && s.TryTogglePlayPauseAsync().and_then(|op| op.get()).unwrap_or(false))
        }
        MediaTarget::Local(p) => p.hwnd().is_some_and(|hwnd| {
            (p.exe == "vlc.exe" && vlc::toggle(hwnd)) || (p.supports_shortcut() && local_key(hwnd, 0x20))
        }),
    };
    command_result(accepted)
}

fn skip_track(session_id: Option<&str>, next: bool) -> Result<(), String> {
    use windows::Win32::{Foundation::WPARAM, System::SystemServices::{APPCOMMAND_MEDIA_NEXTTRACK, APPCOMMAND_MEDIA_PREVIOUSTRACK},
        UI::WindowsAndMessaging::{SendMessageTimeoutW, WM_APPCOMMAND, SMTO_ABORTIFHUNG}};
    let accepted = match target(session_id)? {
        MediaTarget::Windows(s) => {
            let op = if next { s.TrySkipNextAsync() } else { s.TrySkipPreviousAsync() };
            op.and_then(|o| o.get()).unwrap_or(false)
        }
        MediaTarget::Local(p) => p.hwnd().is_some_and(|hwnd| {
            if p.exe == "vlc.exe" { return local_key(hwnd, if next { b'N' } else { b'P' } as usize); }
            let cmd = if next { APPCOMMAND_MEDIA_NEXTTRACK } else { APPCOMMAND_MEDIA_PREVIOUSTRACK };
            let mut handled = 0;
            unsafe {
                SendMessageTimeoutW(hwnd, WM_APPCOMMAND, WPARAM(hwnd.0 as usize),
                    LPARAM((cmd.0 as isize) << 16), SMTO_ABORTIFHUNG, 250, Some(&mut handled)).0 != 0 && handled != 0
            }
        }),
    };
    command_result(accepted)
}

pub fn next_track(session_id: Option<&str>) -> Result<(), String> { skip_track(session_id, true) }
pub fn prev_track(session_id: Option<&str>) -> Result<(), String> { skip_track(session_id, false) }

pub fn volume_up() {
    // VK_VOLUME_UP = 0xAF
    send_vk(0xAF);
}

pub fn volume_down() {
    // VK_VOLUME_DOWN = 0xAE
    send_vk(0xAE);
}

pub fn volume_mute() {
    // VK_VOLUME_MUTE = 0xAD
    send_vk(0xAD);
}

pub fn seek_media(position_sec: f64, session_id: Option<&str>) -> Result<(), String> {
    if !position_sec.is_finite() || position_sec < 0.0 { return Err("Invalid position".into()); }
    let accepted = match target(session_id)? {
        MediaTarget::Windows(s) => {
            let timeline = s.GetTimelineProperties().map_err(|e| e.to_string())?;
            let bounds = TimelineBounds::from_properties(&timeline);
            bounds.seek_max > bounds.seek_min && s.TryChangePlaybackPositionAsync(bounds.seek_ticks(position_sec))
                .and_then(|op| op.get()).unwrap_or(false)
        }
        MediaTarget::Local(p) => p.exe == "vlc.exe" && p.hwnd().is_some_and(|hwnd| vlc::seek(hwnd, (position_sec * 1000.0) as u64)),
    };
    command_result(accepted)
}

pub fn focus_media_app() {
    init_media_apartment();
    if let Ok(MediaTarget::Local(player)) = target(None) {
        if let Some(hwnd) = player.hwnd() { focus_window(hwnd.0 as u64); }
        return;
    }

    let (mut app_id, mut session_title) = MEDIA_CACHE.lock()
        .map(|g| (g.active_app_id.to_lowercase(), g.active_title.to_lowercase()))
        .unwrap_or_default();

    if app_id.is_empty() && session_title.is_empty() {
        let _ = get_current_media_session();
        if let Ok(guard) = MEDIA_CACHE.lock() {
            app_id = guard.active_app_id.to_lowercase();
            session_title = guard.active_title.to_lowercase();
        }
    }

    if app_id.is_empty() && session_title.is_empty() {
        if let Some(mgr) = acquire_session_manager() {
            if let Ok(session) = mgr.GetCurrentSession() {
                if let Ok(src) = session.SourceAppUserModelId() {
                    app_id = src.to_string().to_lowercase();
                }
                if let Some(media_props) = media_result_within!(session.TryGetMediaPropertiesAsync(), Duration::from_secs(2)) {
                    if let Ok(t) = media_props.Title() {
                        session_title = t.to_string().to_lowercase();
                    }
                }
            }
        }
    }

    struct FinderState {
        app_id: String,
        session_title: String,
        found_hwnd: Option<HWND>,
    }

    let mut state = FinderState {
        app_id,
        session_title,
        found_hwnd: None,
    };

    unsafe extern "system" fn enum_win(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut FinderState);
        if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }

        let (exe_name, _) = get_window_exe_path(hwnd);
        let exe_lower = exe_name.to_lowercase();

        let mut title_buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, &mut title_buf);
        let win_title = if len > 0 {
            String::from_utf16_lossy(&title_buf[..len as usize]).to_lowercase()
        } else {
            String::new()
        };

        // Priority 1: Direct window title match with playing track/video (e.g. YouTube Music tab, PWA window, Spotify title)
        let matched = if !state.session_title.is_empty() && !win_title.is_empty() && win_title.contains(&state.session_title) {
            true
        // Priority 2: Standalone dedicated media players (VLC, Spotify, PotPlayer, MPV, foobar2000, AIMP, MusicBee)
        } else if exe_lower == "spotify.exe" || exe_lower == "vlc.exe" || exe_lower.starts_with("potplayer") || exe_lower == "mpv.exe" || exe_lower == "musicbee.exe" || exe_lower == "aimp.exe" {
            true
        // Priority 3: AppUserModelID / executable match (only if title matches or non-generic browser)
        } else if !state.app_id.is_empty() && (state.app_id.contains(&exe_lower) || (!exe_lower.is_empty() && state.app_id.contains(&exe_lower.replace(".exe", "")))) {
            let is_browser = exe_lower.contains("chrome") || exe_lower.contains("edge") || exe_lower.contains("brave") || exe_lower.contains("opera") || exe_lower.contains("vivaldi") || exe_lower.contains("firefox");
            if is_browser {
                win_title.contains("music") || win_title.contains("youtube") || win_title.contains("spotify") || win_title.contains("sound")
            } else {
                true
            }
        } else {
            false
        };

        if matched {
            state.found_hwnd = Some(hwnd);
            return BOOL(0);
        }

        BOOL(1)
    }

    unsafe {
        let _ = EnumWindows(Some(enum_win), LPARAM(&mut state as *mut _ as isize));
    }

    if let Some(hwnd) = state.found_hwnd {
        focus_window(hwnd.0 as u64);
    }
}

fn get_window_exe_path(hwnd: HWND) -> (String, String) {
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    get_process_exe_path(pid)
}

pub(super) fn get_process_exe_path(pid: u32) -> (String, String) {
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::System::ProcessStatus::K32GetModuleFileNameExW;

    if pid == 0 {
        return (String::new(), String::new());
    }

    unsafe {
        if let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            if !process.0.is_null() {
                let mut path_buf = [0u16; 1024];
                let len = K32GetModuleFileNameExW(Some(process), None, &mut path_buf);
                let _ = windows::Win32::Foundation::CloseHandle(process);
                if len > 0 {
                    let full_path = String::from_utf16_lossy(&path_buf[..len as usize]);
                    let exe_name = std::path::Path::new(&full_path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string();
                    return (exe_name, full_path);
                }
            }
        }
    }
    (String::new(), String::new())
}

fn focus_window(hwnd_val: u64) {
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, IsIconic, IsWindow, SetForegroundWindow,
        ShowWindow, SW_RESTORE, SW_SHOW,
    };
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};

    let hwnd = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }

        let fg_hwnd = GetForegroundWindow();
        let fg_thread = GetWindowThreadProcessId(fg_hwnd, None);
        let cur_thread = GetCurrentThreadId();

        let attached = if fg_thread != 0 && fg_thread != cur_thread {
            AttachThreadInput(cur_thread, fg_thread, true).as_bool()
        } else {
            false
        };

        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        } else {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }

        let _ = SetForegroundWindow(hwnd);
        let _ = BringWindowToTop(hwnd);

        if attached {
            let _ = AttachThreadInput(cur_thread, fg_thread, false);
        }
    }
}


