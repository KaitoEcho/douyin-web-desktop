// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
use crate::downloader::{sanitize, shared_http_client, shared_runtime, UA_PC};
use crate::prefs::{log_line, resolve_save_dir, Prefs};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LIVE_REFERER: &str = "https://live.douyin.com/";
const CONNECT_HEADERS_TIMEOUT: Duration = Duration::from_secs(20);
const CHUNK_POLL_TIMEOUT: Duration = Duration::from_millis(500);
const STALL_TIMEOUT: Duration = Duration::from_secs(30);
const PROGRESS_INTERVAL: Duration = Duration::from_secs(1);
const STOP_WAIT_TIMEOUT: Duration = Duration::from_secs(5);
const WRITER_BUF_CAPACITY: usize = 256 * 1024;
const MAX_FINISHED_TASKS: usize = 16;

#[derive(Debug, Deserialize)]
pub struct StartRequest {
    pub url: String,
    pub room_id: String,
    #[serde(default)]
    pub anchor_name: String,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub ext: String,
    #[serde(default)]
    pub timestamp: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct StopRequest {
    #[serde(default)]
    pub room_id: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct OpenDirRequest {
    #[serde(default)]
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TaskSnapshot {
    pub room_id: String,
    pub anchor_name: String,
    pub quality: String,
    pub status: String,
    pub bytes: u64,
    pub elapsed_ms: u64,
    pub bps: u64,
    pub file_path: String,
    pub error: Option<String>,
}

struct LiveTask {
    room_id: String,
    anchor_name: String,
    quality: String,
    file_path: PathBuf,
    status: String,
    error: Option<String>,
    bytes: Arc<AtomicU64>,
    bps: Arc<AtomicU64>,
    started_at: Instant,
    ended_elapsed_ms: Option<u64>,
    stop_flag: Arc<AtomicBool>,
    done_pair: Arc<(Mutex<bool>, Condvar)>,
}

impl LiveTask {
    fn snapshot(&self) -> TaskSnapshot {
        let elapsed_ms = self
            .ended_elapsed_ms
            .unwrap_or_else(|| self.started_at.elapsed().as_millis() as u64);
        TaskSnapshot {
            room_id: self.room_id.clone(),
            anchor_name: self.anchor_name.clone(),
            quality: self.quality.clone(),
            status: self.status.clone(),
            bytes: self.bytes.load(Ordering::Relaxed),
            elapsed_ms,
            bps: self.bps.load(Ordering::Relaxed),
            file_path: self.file_path.to_string_lossy().into_owned(),
            error: self.error.clone(),
        }
    }
}

static TASKS: OnceLock<Mutex<HashMap<String, LiveTask>>> = OnceLock::new();

fn tasks_map() -> &'static Mutex<HashMap<String, LiveTask>> {
    TASKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn sanitize_ext(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    match cleaned.as_str() {
        "flv" | "ts" | "mp4" | "mkv" => cleaned,
        _ => "flv".to_string(),
    }
}

fn sanitize_timestamp_or_now(raw: Option<&str>) -> String {
    if let Some(ts) = raw {
        let trimmed = ts.trim();
        if trimmed.len() == 15
            && trimmed.as_bytes()[8] == b'_'
            && trimmed
                .bytes()
                .enumerate()
                .all(|(i, b)| i == 8 || b.is_ascii_digit())
        {
            return trimmed.to_string();
        }
    }
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Fallback to UTC+8 civil datetime when caller does not supply local stamp.
    format_epoch_datetime(secs.saturating_add(8 * 3600))
}

/// Howard Hinnant's civil-from-days conversion: pure Rust, zero extra dependencies.
fn format_epoch_datetime(epoch_secs: u64) -> String {
    let days = (epoch_secs / 86_400) as i64;
    let rem = epoch_secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}{m:02}{d:02}_{hour:02}{min:02}{sec:02}")
}

fn build_recording_stem(anchor_name: &str, quality: &str, room_id: &str, stamp: &str) -> String {
    let clean_anchor = sanitize(anchor_name);
    let anchor_part = if clean_anchor.is_empty() {
        let rid = sanitize(room_id);
        if rid.is_empty() {
            "live".to_string()
        } else {
            format!("room_{rid}")
        }
    } else {
        clean_anchor
    };
    let clean_quality = sanitize(quality);
    let quality_part = if clean_quality.is_empty() {
        "origin".to_string()
    } else {
        clean_quality
    };
    format!("{anchor_part}_{quality_part}_{stamp}")
}

fn part_path_for(final_path: &Path) -> PathBuf {
    let mut s = final_path.as_os_str().to_os_string();
    s.push(".part");
    PathBuf::from(s)
}

fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() && !part_path_for(&first).exists() {
        return first;
    }
    for idx in 1..1000u32 {
        let cand = dir.join(format!("{stem}_{idx}.{ext}"));
        if !cand.exists() && !part_path_for(&cand).exists() {
            return cand;
        }
    }
    dir.join(format!("{stem}_{}.{ext}", SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)))
}

fn compute_bps(delta_bytes: u64, delta_ms: u64) -> u64 {
    if delta_bytes == 0 || delta_ms == 0 {
        return 0;
    }
    delta_bytes.saturating_mul(1000) / delta_ms
}

fn is_rejected_content_type(ct: Option<&str>) -> bool {
    let Some(raw) = ct else { return false };
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("text/html") || lower.starts_with("application/xhtml")
}

fn prune_finished_tasks(map: &mut HashMap<String, LiveTask>) {
    let finished_keys: Vec<String> = map
        .iter()
        .filter(|(_, t)| t.status != "recording")
        .map(|(k, _)| k.clone())
        .collect();
    if finished_keys.len() <= MAX_FINISHED_TASKS {
        return;
    }
    let to_remove = finished_keys.len() - MAX_FINISHED_TASKS;
    for key in finished_keys.into_iter().take(to_remove) {
        map.remove(&key);
    }
}

fn finalize_part_file(part_path: &Path, final_path: &Path, bytes_written: u64) -> Result<(), String> {
    if bytes_written == 0 {
        let _ = fs::remove_file(part_path);
        return Ok(());
    }
    fs::rename(part_path, final_path).map_err(|e| format!("rename part failed: {e}"))
}

fn emit_progress<F>(post_json: &F, snap: &TaskSnapshot)
where
    F: Fn(Value),
{
    post_json(json!({
        "type": "liveRecProgress",
        "room_id": snap.room_id,
        "anchor_name": snap.anchor_name,
        "quality": snap.quality,
        "status": snap.status,
        "bytes": snap.bytes,
        "elapsed_ms": snap.elapsed_ms,
        "bps": snap.bps,
        "file_path": snap.file_path,
        "error": snap.error,
    }));
}

fn live_save_dir(prefs: &Prefs) -> PathBuf {
    PathBuf::from(resolve_save_dir(prefs)).join("DouyinLive")
}

pub fn start_recording<F>(
    req: StartRequest,
    prefs: &Prefs,
    data_dir: &Path,
    post_json: F,
) -> Result<Value, String>
where
    F: Fn(Value) + Send + Sync + 'static,
{
    let url = req.url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("不支持的直播流协议（仅支持 http/https）".to_string());
    }
    let room_id = req.room_id.trim().to_string();
    if room_id.is_empty() {
        return Err("缺少 room_id".to_string());
    }

    let anchor_name = if req.anchor_name.trim().is_empty() {
        format!("room_{room_id}")
    } else {
        req.anchor_name.trim().to_string()
    };
    let quality = if req.quality.trim().is_empty() {
        "origin".to_string()
    } else {
        req.quality.trim().to_string()
    };
    let ext = sanitize_ext(&req.ext);
    let stamp = sanitize_timestamp_or_now(req.timestamp.as_deref());

    let out_dir = live_save_dir(prefs);
    fs::create_dir_all(&out_dir).map_err(|e| format!("创建录制目录失败: {e}"))?;

    let stem = build_recording_stem(&anchor_name, &quality, &room_id, &stamp);
    let final_path = unique_output_path(&out_dir, &stem, &ext);
    let part_path = part_path_for(&final_path);

    let stop_flag = Arc::new(AtomicBool::new(false));
    let bytes = Arc::new(AtomicU64::new(0));
    let bps = Arc::new(AtomicU64::new(0));
    let done_pair = Arc::new((Mutex::new(false), Condvar::new()));
    let started_at = Instant::now();

    {
        let mut guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get(&room_id) {
            if existing.status == "recording" {
                return Err("该直播间正在录制中".to_string());
            }
        }
        prune_finished_tasks(&mut guard);
        guard.insert(
            room_id.clone(),
            LiveTask {
                room_id: room_id.clone(),
                anchor_name: anchor_name.clone(),
                quality: quality.clone(),
                file_path: final_path.clone(),
                status: "recording".to_string(),
                error: None,
                bytes: bytes.clone(),
                bps: bps.clone(),
                started_at,
                ended_elapsed_ms: None,
                stop_flag: stop_flag.clone(),
                done_pair: done_pair.clone(),
            },
        );
    }

    let client = match shared_http_client() {
        Ok(c) => c,
        Err(e) => {
            let mut guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(&room_id);
            return Err(e);
        }
    };

    log_line(
        data_dir,
        &format!(
            "[LiveRec] start room={} anchor={} quality={} dest={}",
            room_id,
            anchor_name,
            quality,
            final_path.display()
        ),
    );

    let initial_snap = TaskSnapshot {
        room_id: room_id.clone(),
        anchor_name: anchor_name.clone(),
        quality: quality.clone(),
        status: "recording".to_string(),
        bytes: 0,
        elapsed_ms: 0,
        bps: 0,
        file_path: final_path.to_string_lossy().into_owned(),
        error: None,
    };

    let data_dir_c = data_dir.to_path_buf();
    let room_id_c = room_id.clone();
    let anchor_c = anchor_name.clone();
    let quality_c = quality.clone();
    let final_path_c = final_path.clone();

    shared_runtime().spawn(async move {
        let mut total_bytes: u64 = 0;
        let mut final_status: String;
        let mut final_error: Option<String> = None;

        let req_builder = client
            .get(&url)
            .header(reqwest::header::REFERER, LIVE_REFERER)
            .header(reqwest::header::USER_AGENT, UA_PC);

        let resp_res = tokio::time::timeout(CONNECT_HEADERS_TIMEOUT, req_builder.send()).await;
        match resp_res {
            Ok(Ok(mut resp)) => {
                let status = resp.status();
                let content_type = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                if !status.is_success() {
                    final_status = "error".to_string();
                    final_error = Some(format!("拉流失败: HTTP {}", status.as_u16()));
                } else if is_rejected_content_type(content_type.as_deref()) {
                    final_status = "error".to_string();
                    final_error = Some(format!(
                        "拉流返回非媒体响应: {}",
                        content_type.as_deref().unwrap_or("text/html")
                    ));
                } else {
                    match File::create(&part_path) {
                        Ok(file) => {
                            let mut writer = BufWriter::with_capacity(WRITER_BUF_CAPACITY, file);
                            let mut last_tick = Instant::now();
                            let mut last_tick_bytes: u64 = 0;
                            let mut last_data_at = Instant::now();

                            loop {
                                if stop_flag.load(Ordering::Acquire) {
                                    final_status = "stopped".to_string();
                                    break;
                                }
                                let next = tokio::time::timeout(CHUNK_POLL_TIMEOUT, resp.chunk()).await;
                                match next {
                                    Ok(Ok(Some(chunk))) => {
                                        if !chunk.is_empty() {
                                            if let Err(e) = writer.write_all(&chunk) {
                                                final_status = "error".to_string();
                                                final_error = Some(format!("写盘失败: {e}"));
                                                break;
                                            }
                                            total_bytes = total_bytes.saturating_add(chunk.len() as u64);
                                            bytes.store(total_bytes, Ordering::Relaxed);
                                            last_data_at = Instant::now();
                                        }
                                    }
                                    Ok(Ok(None)) => {
                                        final_status = "ended".to_string();
                                        break;
                                    }
                                    Ok(Err(e)) => {
                                        final_status = "error".to_string();
                                        final_error = Some(format!("读流中断: {e}"));
                                        break;
                                    }
                                    Err(_) => {
                                        if stop_flag.load(Ordering::Acquire) {
                                            final_status = "stopped".to_string();
                                            break;
                                        }
                                        if last_data_at.elapsed() >= STALL_TIMEOUT {
                                            final_status = "error".to_string();
                                            final_error = Some("拉流超时无数据（30s）".to_string());
                                            break;
                                        }
                                    }
                                }

                                let tick_elapsed = last_tick.elapsed();
                                if tick_elapsed >= PROGRESS_INTERVAL {
                                    let _ = writer.flush();
                                    let delta_bytes = total_bytes.saturating_sub(last_tick_bytes);
                                    let cur_bps = compute_bps(delta_bytes, tick_elapsed.as_millis() as u64);
                                    bps.store(cur_bps, Ordering::Relaxed);
                                    last_tick = Instant::now();
                                    last_tick_bytes = total_bytes;
                                    let snap = TaskSnapshot {
                                        room_id: room_id_c.clone(),
                                        anchor_name: anchor_c.clone(),
                                        quality: quality_c.clone(),
                                        status: "recording".to_string(),
                                        bytes: total_bytes,
                                        elapsed_ms: started_at.elapsed().as_millis() as u64,
                                        bps: cur_bps,
                                        file_path: final_path_c.to_string_lossy().into_owned(),
                                        error: None,
                                    };
                                    emit_progress(&post_json, &snap);
                                }
                            }

                            if let Err(e) = writer.flush() {
                                if final_error.is_none() {
                                    final_status = "error".to_string();
                                    final_error = Some(format!("刷盘失败: {e}"));
                                }
                            }
                            if let Ok(inner) = writer.into_inner() {
                                let _ = inner.sync_all();
                            }
                            if let Err(e) = finalize_part_file(&part_path, &final_path_c, total_bytes) {
                                if final_error.is_none() {
                                    final_status = "error".to_string();
                                    final_error = Some(e);
                                }
                            }
                        }
                        Err(e) => {
                            final_status = "error".to_string();
                            final_error = Some(format!("创建文件失败: {e}"));
                        }
                    }
                }
            }
            Ok(Err(e)) => {
                final_status = "error".to_string();
                final_error = Some(format!("连接失败: {e}"));
            }
            Err(_) => {
                final_status = "error".to_string();
                final_error = Some("连接超时".to_string());
            }
        }

        let elapsed_ms = started_at.elapsed().as_millis() as u64;
        bps.store(0, Ordering::Relaxed);
        bytes.store(total_bytes, Ordering::Relaxed);

        let final_snap = {
            let mut guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(task) = guard.get_mut(&room_id_c) {
                task.status = final_status.clone();
                task.error = final_error.clone();
                task.ended_elapsed_ms = Some(elapsed_ms);
                task.snapshot()
            } else {
                TaskSnapshot {
                    room_id: room_id_c.clone(),
                    anchor_name: anchor_c.clone(),
                    quality: quality_c.clone(),
                    status: final_status.clone(),
                    bytes: total_bytes,
                    elapsed_ms,
                    bps: 0,
                    file_path: final_path_c.to_string_lossy().into_owned(),
                    error: final_error.clone(),
                }
            }
        };

        log_line(
            &data_dir_c,
            &format!(
                "[LiveRec] finish room={} status={} bytes={} elapsed_ms={} err={}",
                room_id_c,
                final_status,
                total_bytes,
                elapsed_ms,
                final_error.as_deref().unwrap_or("-")
            ),
        );

        emit_progress(&post_json, &final_snap);

        let (lock, cvar) = &*done_pair;
        let mut done = lock.lock().unwrap_or_else(|e| e.into_inner());
        *done = true;
        cvar.notify_all();
    });

    Ok(json!({
        "ok": true,
        "room_id": initial_snap.room_id,
        "anchor_name": initial_snap.anchor_name,
        "quality": initial_snap.quality,
        "status": initial_snap.status,
        "file_path": initial_snap.file_path,
    }))
}

fn wait_done(done_pair: &(Mutex<bool>, Condvar), timeout: Duration) {
    let (lock, cvar) = done_pair;
    let deadline = Instant::now() + timeout;
    let mut done = lock.lock().unwrap_or_else(|e| e.into_inner());
    while !*done {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            break;
        }
        let (g, res) = cvar
            .wait_timeout(done, rem)
            .unwrap_or_else(|e| e.into_inner());
        done = g;
        if res.timed_out() {
            break;
        }
    }
}

pub fn stop_recording(req: StopRequest) -> Result<Value, String> {
    let target = req
        .room_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(room_id) = target {
        let pair = {
            let guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(task) = guard.get(&room_id) {
                task.stop_flag.store(true, Ordering::Release);
                Some(task.done_pair.clone())
            } else {
                None
            }
        };
        if let Some(p) = pair {
            wait_done(&p, STOP_WAIT_TIMEOUT);
        } else {
            return Err("未找到该直播间的录制任务".to_string());
        }
        let guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(task) = guard.get(&room_id) {
            let snap = task.snapshot();
            return Ok(json!({
                "ok": true,
                "room_id": snap.room_id,
                "file_path": snap.file_path,
                "bytes": snap.bytes,
                "elapsed_ms": snap.elapsed_ms,
                "status": snap.status,
                "error": snap.error,
            }));
        }
        return Err("录制任务状态不可用".to_string());
    }

    stop_all_gracefully(STOP_WAIT_TIMEOUT);
    Ok(status_all())
}

pub fn status_all() -> Value {
    let guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
    let mut tasks: Vec<TaskSnapshot> = guard.values().map(LiveTask::snapshot).collect();
    tasks.sort_by(|a, b| a.room_id.cmp(&b.room_id));
    json!({ "ok": true, "tasks": tasks })
}

pub fn open_dir(req: OpenDirRequest, prefs: &Prefs) -> Result<Value, String> {
    let file_path = req
        .file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(fp) = file_path {
        let p = Path::new(fp);
        if p.exists() {
            Command::new("explorer.exe")
                .arg("/select,")
                .arg(p)
                .spawn()
                .map_err(|e| format!("打开资源管理器失败: {e}"))?;
            return Ok(json!({ "ok": true, "path": p.to_string_lossy() }));
        }
    }

    let dir = live_save_dir(prefs);
    let _ = fs::create_dir_all(&dir);
    Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("打开目录失败: {e}"))?;
    Ok(json!({ "ok": true, "path": dir.to_string_lossy() }))
}

pub fn stop_all_gracefully(timeout: Duration) {
    let pairs: Vec<Arc<(Mutex<bool>, Condvar)>> = {
        let guard = tasks_map().lock().unwrap_or_else(|e| e.into_inner());
        guard
            .values()
            .filter(|t| t.status == "recording")
            .map(|t| {
                t.stop_flag.store(true, Ordering::Release);
                t.done_pair.clone()
            })
            .collect()
    };
    if pairs.is_empty() {
        return;
    }
    let deadline = Instant::now() + timeout;
    for pair in pairs {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            break;
        }
        wait_done(&pair, rem);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dwd_live_rec_{}_{}",
            tag,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn sanitize_and_stem_building() {
        let stem = build_recording_stem("CON", "origin/4k:*?", "12345", "20261231_193000");
        assert_eq!(stem, "CON__origin 4k_20261231_193000");

        let fallback = build_recording_stem("   ", "", "97085749", "20261231_193000");
        assert_eq!(fallback, "room_97085749_origin_20261231_193000");
    }

    #[test]
    fn unique_path_avoids_final_and_part_conflicts() {
        let dir = temp_test_dir("conflict");
        let p0 = unique_output_path(&dir, "anchor_origin_20261231_193000", "flv");
        assert!(p0.ends_with("anchor_origin_20261231_193000.flv"));

        fs::write(&p0, b"data").unwrap();
        let p1 = unique_output_path(&dir, "anchor_origin_20261231_193000", "flv");
        assert!(p1.ends_with("anchor_origin_20261231_193000_1.flv"));

        fs::write(part_path_for(&p1), b"partial").unwrap();
        let p2 = unique_output_path(&dir, "anchor_origin_20261231_193000", "flv");
        assert!(p2.ends_with("anchor_origin_20261231_193000_2.flv"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finalize_part_renames_nonempty_and_removes_empty() {
        let dir = temp_test_dir("finalize");
        let final_ok = dir.join("stream.flv");
        let part_ok = part_path_for(&final_ok);
        fs::write(&part_ok, b"FLV\x01").unwrap();
        finalize_part_file(&part_ok, &final_ok, 4).unwrap();
        assert!(!part_ok.exists());
        assert!(final_ok.exists());
        assert_eq!(fs::read(&final_ok).unwrap(), b"FLV\x01");

        let final_empty = dir.join("empty.flv");
        let part_empty = part_path_for(&final_empty);
        fs::write(&part_empty, b"").unwrap();
        finalize_part_file(&part_empty, &final_empty, 0).unwrap();
        assert!(!part_empty.exists());
        assert!(!final_empty.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn compute_bps_and_datetime_formatting() {
        assert_eq!(compute_bps(0, 1000), 0);
        assert_eq!(compute_bps(1024, 0), 0);
        assert_eq!(compute_bps(1_048_576, 1000), 1_048_576);
        assert_eq!(compute_bps(500_000, 500), 1_000_000);
        assert_eq!(format_epoch_datetime(0), "19700101_000000");
        assert_eq!(sanitize_ext(".MP4"), "mp4");
        assert_eq!(sanitize_ext("../exe"), "flv");
        assert_eq!(
            sanitize_timestamp_or_now(Some("20261231_193045")),
            "20261231_193045"
        );
        assert!(is_rejected_content_type(Some("text/html; charset=utf-8")));
        assert!(is_rejected_content_type(Some("application/xhtml+xml")));
        assert!(!is_rejected_content_type(Some("video/x-flv")));
        assert!(!is_rejected_content_type(None));
    }
}
