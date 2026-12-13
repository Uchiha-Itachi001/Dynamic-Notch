use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::ffi::c_void;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetTimeouts, INTERNET_DEFAULT_HTTPS_PORT, WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
    WINHTTP_FLAG_SECURE, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
};

const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const YTM_HOST: &str = "music.youtube.com";
const YTM_CLIENT_VERSION: &str = "1.20241127.01.00";

#[derive(Debug, Clone, Serialize)]
pub struct YtmLyricLine {
    pub time_sec: f64,
    pub end_sec: Option<f64>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct YtmLyricsResult {
    pub track_name: String,
    pub artist_name: String,
    pub plain_lyrics: String,
    pub synced_lines: Vec<YtmLyricLine>,
}

struct WinHttpHandle(*mut c_void);

impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

fn ytm_context() -> Value {
    json!({
        "client": {
            "clientName": "WEB_REMIX",
            "clientVersion": YTM_CLIENT_VERSION,
            "hl": "en",
            "gl": "IN"
        }
    })
}

fn query_status_code(request: *mut c_void) -> Option<u32> {
    let mut status: u32 = 0;
    let mut status_len: u32 = std::mem::size_of::<u32>() as u32;
    let status_ptr: *mut c_void = std::ptr::addr_of_mut!(status).cast();
    unsafe {
        WinHttpQueryHeaders::<PCWSTR>(
            request,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(status_ptr),
            &mut status_len,
            std::ptr::null_mut(),
        )
        .ok()
        .map(|_| status)
    }
}

fn winhttp_post_json(path: &str, payload: &Value) -> Result<Value, String> {
    let body = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let agent = HSTRING::from("Notch/1.0");
    let host = HSTRING::from(YTM_HOST);
    let verb = HSTRING::from("POST");
    let path_w = HSTRING::from(path);
    let headers_str = "Content-Type: application/json\r\nOrigin: https://music.youtube.com\r\n";
    let headers_w: Vec<u16> = headers_str.encode_utf16().collect();

    unsafe {
        let session = WinHttpOpen(
            &agent,
            WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        );
        if session.is_null() {
            return Err("WinHttpOpen failed".into());
        }
        let _session_guard = WinHttpHandle(session);

        let connect = WinHttpConnect(session, &host, INTERNET_DEFAULT_HTTPS_PORT, 0);
        if connect.is_null() {
            return Err("WinHttpConnect failed".into());
        }
        let _connect_guard = WinHttpHandle(connect);

        let request = WinHttpOpenRequest(
            connect,
            &verb,
            &path_w,
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        );
        if request.is_null() {
            return Err("WinHttpOpenRequest failed".into());
        }
        let _request_guard = WinHttpHandle(request);

        let _ = WinHttpSetTimeouts(request, 4000, 4000, 5000, 6000);

        let body_len = u32::try_from(body.len()).map_err(|_| "Request body too large".to_string())?;
        WinHttpSendRequest(
            request,
            Some(&headers_w),
            Some(body.as_ptr() as *const c_void),
            body_len,
            body_len,
            0,
        )
        .map_err(|e| format!("WinHttpSendRequest failed: {e}"))?;

        WinHttpReceiveResponse(request, std::ptr::null_mut())
            .map_err(|e| format!("WinHttpReceiveResponse failed: {e}"))?;

        if let Some(status) = query_status_code(request) {
            if !(200..300).contains(&status) {
                return Err(format!("YTM HTTP status {status}"));
            }
        }

        let mut response_bytes = Vec::new();
        loop {
            let mut available: u32 = 0;
            WinHttpQueryDataAvailable(request, &mut available)
                .map_err(|e| format!("WinHttpQueryDataAvailable failed: {e}"))?;
            if available == 0 {
                break;
            }
            if response_bytes.len().saturating_add(available as usize) > MAX_RESPONSE_BYTES {
                return Err("YTM response exceeded size limit".into());
            }
            let chunk_size = available as usize;
            let start = response_bytes.len();
            response_bytes.resize(start + chunk_size, 0);
            let mut read: u32 = 0;
            WinHttpReadData(
                request,
                response_bytes[start..].as_mut_ptr() as *mut c_void,
                available,
                &mut read,
            )
            .map_err(|e| format!("WinHttpReadData failed: {e}"))?;
            response_bytes.truncate(start + read as usize);
            if read == 0 {
                break;
            }
        }

        serde_json::from_slice(&response_bytes).map_err(|e| format!("YTM JSON parse failed: {e}"))
    }
}

fn normalize_tokens(input: &str) -> Vec<String> {
    input
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| {
            !s.is_empty()
                && !matches!(
                    *s,
                    "and" | "feat" | "ft" | "featuring" | "with" | "x" | "topic" | "from"
                )
        })
        .map(ToString::to_string)
        .collect()
}

fn collect_runs_text(node: Option<&Value>) -> String {
    node.and_then(|v| v.get("runs"))
        .and_then(Value::as_array)
        .map(|runs| {
            runs.iter()
                .filter_map(|r| r.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}

fn extract_search_candidates(search_json: &Value) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    let sections = search_json
        .pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
        .and_then(Value::as_array);
    let Some(sections) = sections else {
        return out;
    };

    for section in sections {
        let Some(items) = section.pointer("/musicShelfRenderer/contents").and_then(Value::as_array) else {
            continue;
        };
        for item in items.iter().take(6) {
            let Some(renderer) = item.get("musicResponsiveListItemRenderer") else {
                continue;
            };
            let video_id = renderer
                .pointer("/playlistItemData/videoId")
                .and_then(Value::as_str)
                .or_else(|| {
                    renderer
                        .pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId")
                        .and_then(Value::as_str)
                });
            let Some(video_id) = video_id else {
                continue;
            };
            let cols = renderer.get("flexColumns").and_then(Value::as_array);
            let track = cols
                .and_then(|c| c.first())
                .map(|c| collect_runs_text(c.pointer("/musicResponsiveListItemFlexColumnRenderer/text")))
                .unwrap_or_default();
            let subtitle = cols
                .and_then(|c| c.get(1))
                .map(|c| collect_runs_text(c.pointer("/musicResponsiveListItemFlexColumnRenderer/text")))
                .unwrap_or_default();
            out.push((video_id.to_string(), track, subtitle));
        }
    }
    out
}

fn select_best_video(
    candidates: &[(String, String, String)],
    wanted_title: &str,
    wanted_artist: &str,
) -> Option<(String, String, String)> {
    let title_tokens: HashSet<String> = normalize_tokens(wanted_title).into_iter().collect();
    let artist_tokens: HashSet<String> = normalize_tokens(wanted_artist).into_iter().collect();
    if title_tokens.is_empty() {
        return None;
    }

    let mut best: Option<(i32, &(String, String, String))> = None;
    for candidate in candidates {
        let cand_title_tokens: HashSet<String> = normalize_tokens(&candidate.1).into_iter().collect();
        let title_hits = title_tokens.intersection(&cand_title_tokens).count();
        if title_hits == 0 {
            continue;
        }
        let mut score = (title_hits as i32) * 10;
        if title_tokens == cand_title_tokens {
            score += 15;
        }
        if !artist_tokens.is_empty() {
            let cand_sub_tokens: HashSet<String> = normalize_tokens(&candidate.2).into_iter().collect();
            let artist_hits = artist_tokens.intersection(&cand_sub_tokens).count();
            if artist_hits == 0 {
                continue;
            }
            score += (artist_hits as i32) * 6;
        }
        if best.map_or(true, |(best_score, _)| score > best_score) {
            best = Some((score, candidate));
        }
    }

    best.map(|(_, c)| c.clone())
}

fn find_lyrics_browse_id(value: &Value) -> Option<String> {
    match value {
        Value::Object(map) => {
            if let Some(id) = map.get("browseId").and_then(Value::as_str) {
                if id.starts_with("MPLYt") {
                    return Some(id.to_string());
                }
            }
            for child in map.values() {
                if let Some(found) = find_lyrics_browse_id(child) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(items) => {
            for item in items {
                if let Some(found) = find_lyrics_browse_id(item) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_timed_lyrics(value: &Value) -> Vec<YtmLyricLine> {
    let mut lines = Vec::new();
    fn walk(node: &Value, out: &mut Vec<YtmLyricLine>) {
        match node {
            Value::Object(map) => {
                if let Some(Value::Array(items)) = map.get("timedLyricsData") {
                    for entry in items {
                        let text = entry
                            .get("lyricLine")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        let cue_ms = |path: &str| entry.pointer(path)
                            .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()))
                            .filter(|ms| ms.is_finite());
                        if !text.is_empty() {
                            if let Some(ms) = cue_ms("/cueRange/startTimeMilliseconds") {
                                out.push(YtmLyricLine {
                                    time_sec: (ms / 1000.0).max(0.0),
                                    end_sec: cue_ms("/cueRange/endTimeMilliseconds")
                                        .filter(|end| *end > ms).map(|end| end / 1000.0),
                                    text: text.to_string(),
                                });
                            }
                        }
                    }
                    return;
                }
                for child in map.values() {
                    walk(child, out);
                    if !out.is_empty() {
                        return;
                    }
                }
            }
            Value::Array(items) => {
                for item in items {
                    walk(item, out);
                    if !out.is_empty() {
                        return;
                    }
                }
            }
            _ => {}
        }
    }
    walk(value, &mut lines);
    lines
}

fn extract_plain_lyrics(browse_json: &Value) -> String {
    let sections = browse_json
        .pointer("/contents/sectionListRenderer/contents")
        .and_then(Value::as_array);
    let Some(sections) = sections else {
        return String::new();
    };
    for sec in sections {
        let text = collect_runs_text(sec.pointer("/musicDescriptionShelfRenderer/description"));
        if !text.trim().is_empty() {
            return text;
        }
    }
    String::new()
}

pub fn fetch_ytm_lyrics(title: &str, artist: &str) -> Result<Option<YtmLyricsResult>, String> {
    let query = if artist.trim().is_empty() {
        title.trim().to_string()
    } else {
        format!("{} {}", title.trim(), artist.trim())
    };
    if query.is_empty() {
        return Ok(None);
    }

    let search_json = winhttp_post_json(
        "/youtubei/v1/search?prettyPrint=false",
        &json!({
            "context": ytm_context(),
            "query": query,
            "params": "EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D"
        }),
    )?;

    let candidates = extract_search_candidates(&search_json);
    let Some((video_id, cand_title, cand_subtitle)) = select_best_video(&candidates, title, artist) else {
        return Ok(None);
    };

    let next_json = winhttp_post_json(
        "/youtubei/v1/next?prettyPrint=false",
        &json!({
            "context": ytm_context(),
            "videoId": video_id
        }),
    )?;

    let Some(browse_id) = find_lyrics_browse_id(&next_json) else {
        return Ok(None);
    };

    let browse_json = winhttp_post_json(
        "/youtubei/v1/browse?prettyPrint=false",
        &json!({
            "context": ytm_context(),
            "browseId": browse_id
        }),
    )?;

    let synced_lines = extract_timed_lyrics(&browse_json);
    let plain_lyrics = extract_plain_lyrics(&browse_json);
    if synced_lines.is_empty() && plain_lyrics.trim().is_empty() {
        return Ok(None);
    }

    let artist_name = cand_subtitle
        .split('\u{2022}')
        .next()
        .map(str::trim)
        .unwrap_or(artist.trim())
        .to_string();

    Ok(Some(YtmLyricsResult {
        track_name: cand_title,
        artist_name,
        plain_lyrics,
        synced_lines,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_matching_video_and_rejects_wrong_artist() {
        let candidates = vec![
            (
                "wrong_vid".to_string(),
                "Tauba Tauba".to_string(),
                "Salim-Sulaiman".to_string(),
            ),
            (
                "right_vid".to_string(),
                "Dilruba Dilnasheen".to_string(),
                "Rito Riba & Siddhant Kaushal \u{2022} Dilfek \u{2022} 2:54".to_string(),
            ),
        ];

        let found = select_best_video(
            &candidates,
            "Dilruba Dilnasheen",
            "Rito Riba and Siddhant kaushal",
        );
        assert_eq!(found.map(|v| v.0), Some("right_vid".to_string()));

        let rejected = select_best_video(&candidates, "Tauba Tauba", "Karan Aujla");
        assert!(rejected.is_none());
    }

    #[test]
    fn extracts_browse_id_and_timed_or_plain_lyrics() {
        let next_json = json!({
            "contents": {
                "tabs": [{ "browseId": "MPLYt_ABC123" }]
            }
        });
        assert_eq!(find_lyrics_browse_id(&next_json), Some("MPLYt_ABC123".to_string()));

        let browse_json = json!({
            "contents": {
                "sectionListRenderer": {
                    "contents": [{
                        "musicDescriptionShelfRenderer": {
                            "description": { "runs": [{ "text": "Line 1\nLine 2" }] }
                        }
                    }]
                }
            },
            "timedLyricsData": [
                { "lyricLine": "Timed line", "cueRange": { "startTimeMilliseconds": "12340", "endTimeMilliseconds": 13450 } }
            ]
        });
        assert_eq!(extract_plain_lyrics(&browse_json), "Line 1\nLine 2");
        let timed = extract_timed_lyrics(&browse_json);
        assert_eq!(timed.len(), 1);
        assert_eq!(timed[0].text, "Timed line");
        assert!((timed[0].time_sec - 12.34).abs() < 0.001);
        assert_eq!(timed[0].end_sec, Some(13.45));
    }
}
