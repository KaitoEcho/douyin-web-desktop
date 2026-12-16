// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
use crate::prefs::{log_line, resolve_parse_api, resolve_save_dir, Prefs};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const UA_IOS: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 13_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 aweme_8.3.1 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/zh Region/CN";
const UA_PC: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_CONCURRENT_DOWNLOADS: usize = 4;

static SHARED_AGENT: OnceLock<ureq::Agent> = OnceLock::new();

fn http_agent() -> &'static ureq::Agent {
    SHARED_AGENT.get_or_init(|| {
        ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(15))
            .build()
    })
}

#[derive(Debug, Deserialize)]
pub struct SaveRequest {
    pub task_id: Option<String>,
    pub aweme_id: String,
    pub via: Option<String>,
    pub title: Option<String>,
    pub selected: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SaveResult {
    pub task_id: String,
    pub ok: bool,
    pub files: Vec<String>,
    pub error: Option<String>,
}

fn is_windows_reserved_name(s: &str) -> bool {
    let upper = s.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn sanitize(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(
                    c,
                    '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
            {
                ' '
            } else {
                c
            }
        })
        .collect();
    let mut out: String = cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(60)
        .collect();
    while out.ends_with('.') || out.ends_with(' ') {
        out.pop();
    }
    if is_windows_reserved_name(&out) {
        out.push('_');
    }
    out
}

fn ext_of(url: &str) -> &'static str {
    let base = url.split('?').next().unwrap_or("");
    let lower = base.to_ascii_lowercase();
    if lower.ends_with(".png") {
        ".png"
    } else if lower.ends_with(".webp") {
        ".webp"
    } else if lower.ends_with(".gif") {
        ".gif"
    } else {
        ".jpg"
    }
}

fn top_quality(ql: &str) -> String {
    ql.split('|')
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .to_string()
}

fn format_stamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

fn parse_once(aweme_id: &str, quality: &str, parse_api: &str) -> Result<Value, String> {
    let body = serde_json::json!({
        "url": format!("https://www.douyin.com/video/{aweme_id}"),
        "sv": "1",
        "client": "ios-shortcut",
        "quality": quality,
    });
    let mut last_err = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(400));
        }
        let resp = match http_agent()
            .post(parse_api)
            .timeout(Duration::from_secs(25))
            .set("Content-Type", "application/json")
            .set("User-Agent", UA_IOS)
            .send_json(body.clone())
        {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("parse http: {e}");
                continue;
            }
        };
        let j: Value = match resp.into_json() {
            Ok(v) => v,
            Err(e) => {
                last_err = format!("invalid json: {e}");
                continue;
            }
        };
        let code = j.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
        if code != 0 || j.get("data").is_none() {
            let msg = j.get("msg").and_then(|v| v.as_str()).unwrap_or("");
            return Err(format!("code={code} {msg}"));
        }
        return Ok(j.get("data").cloned().unwrap_or(Value::Null));
    }
    Err(last_err)
}

/// 流式下载直接写临时 .part 文件，成功后原子重命名，不在内存中缓冲整段视频
fn download_stream_once(url: &str, dest: &Path) -> Result<u64, String> {
    let resp = http_agent()
        .get(url)
        .timeout(Duration::from_secs(120))
        .set("Referer", "https://www.douyin.com/")
        .set("User-Agent", UA_PC)
        .call()
        .map_err(|e| format!("http: {e}"))?;
    if resp.status() < 200 || resp.status() >= 300 {
        return Err(format!("http {}", resp.status()));
    }
    let part = PathBuf::from(format!("{}.part", dest.to_string_lossy()));
    let mut reader = resp.into_reader();
    let copy_res = (|| -> Result<u64, String> {
        let file = File::create(&part).map_err(|e| format!("create file: {e}"))?;
        let mut writer = BufWriter::with_capacity(64 * 1024, file);
        let bytes = io::copy(&mut reader, &mut writer).map_err(|e| format!("write: {e}"))?;
        writer.flush().map_err(|e| format!("flush: {e}"))?;
        Ok(bytes)
    })();
    match copy_res {
        Ok(bytes) => {
            if let Err(e) = fs::rename(&part, dest) {
                let _ = fs::remove_file(&part);
                return Err(format!("rename: {e}"));
            }
            Ok(bytes)
        }
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

fn download_stream(url: &str, dest: &Path) -> Result<u64, String> {
    match download_stream_once(url, dest) {
        Ok(bytes) => Ok(bytes),
        Err(first_err) => {
            std::thread::sleep(Duration::from_millis(400));
            download_stream_once(url, dest).map_err(|e| format!("{first_err}; retry: {e}"))
        }
    }
}

pub fn execute_save(req: SaveRequest, prefs: &Prefs, data_dir: &Path) -> SaveResult {
    let task_id = req.task_id.clone().unwrap_or_else(|| "?".to_string());
    let tag = format!("[DouyinSave] task={task_id}");

    let id = req.aweme_id.trim().to_string();
    if id.len() < 8 || !id.chars().all(|c| c.is_ascii_digit()) {
        log_line(data_dir, &format!("{tag} refuse invalid id={id}"));
        return SaveResult {
            task_id,
            ok: false,
            files: vec![],
            error: Some("无效的作品 ID".to_string()),
        };
    }

    log_line(
        data_dir,
        &format!(
            "{tag} click id={id} via={}",
            req.via.as_deref().unwrap_or("?")
        ),
    );

    let parse_api = resolve_parse_api(prefs);
    let mut d = match parse_once(&id, "all", &parse_api) {
        Ok(v) => v,
        Err(e) => {
            log_line(data_dir, &format!("{tag} parse failed: {e}"));
            return SaveResult {
                task_id,
                ok: false,
                files: vec![],
                error: Some(format!("解析失败: {e}")),
            };
        }
    };

    let got_id = d
        .get("id")
        .and_then(|v| {
            v.as_str()
                .map(|s| s.to_string())
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        })
        .unwrap_or_default();
    if !got_id.is_empty() && got_id != id {
        log_line(data_dir, &format!("{tag} ABORT id mismatch {got_id} != {id}"));
        return SaveResult {
            task_id,
            ok: false,
            files: vec![],
            error: Some("解析结果与当前作品不一致，已取消".to_string()),
        };
    }

    let ql = d.get("quality_list").and_then(|v| v.as_str()).unwrap_or("");
    let cur_q = d.get("quality").and_then(|v| v.as_str()).unwrap_or("");
    let top = top_quality(ql);
    if !top.is_empty() && cur_q != top {
        if let Ok(d2) = parse_once(&id, &top, &parse_api) {
            let id2 = d2
                .get("id")
                .and_then(|v| {
                    v.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .unwrap_or_default();
            if id2 == id {
                d = d2;
                log_line(data_dir, &format!("{tag} upgraded quality to {top}"));
            }
        }
    }

    let title = d
        .get("title")
        .and_then(|v| v.as_str())
        .or_else(|| d.get("desc").and_then(|v| v.as_str()))
        .or(req.title.as_deref())
        .unwrap_or("douyin")
        .trim()
        .to_string();
    let base = {
        let s = sanitize(&title);
        if s.is_empty() {
            "douyin".to_string()
        } else {
            s
        }
    };
    let stamp = format_stamp();
    let dir_str = resolve_save_dir(prefs);
    let dir = PathBuf::from(&dir_str);
    if let Err(e) = fs::create_dir_all(&dir) {
        return SaveResult {
            task_id,
            ok: false,
            files: vec![],
            error: Some(format!("无法创建保存目录: {e}")),
        };
    }

    let item_type = d
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let medias = d
        .get("medias")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut seen_urls = HashSet::new();
    let mut imgs: Vec<(usize, String)> = medias
        .iter()
        .enumerate()
        .filter_map(|(i, m)| {
            let t = m.get("type").and_then(|v| v.as_str())?;
            let u = m.get("url").and_then(|v| v.as_str())?;
            if t == "image" && !u.is_empty() && seen_urls.insert(u.to_string()) {
                let idx = m.get("index").and_then(|v| v.as_u64()).unwrap_or(i as u64) as usize;
                Some((idx, u.to_string()))
            } else {
                None
            }
        })
        .collect();
    imgs.sort_by_key(|x| x.0);

    let is_image_post = item_type != "video" && !imgs.is_empty();
    let first_img_ext = imgs.first().map(|(_, u)| ext_of(u)).unwrap_or(".jpg");
    let mut stem = format!("{base}_{stamp}");
    for k in 0..100 {
        let cand = if k == 0 {
            stem.clone()
        } else {
            format!("{stem}_{k}")
        };
        let probe = dir.join(if is_image_post {
            format!("{cand}_01{first_img_ext}")
        } else {
            format!("{cand}.mp4")
        });
        if !probe.exists() {
            stem = cand;
            break;
        }
    }

    let sel: HashSet<&str> = req.selected.iter().map(|s| s.as_str()).collect();
    let mut jobs: Vec<(String, String)> = Vec::new();

    if sel.contains("media") {
        if is_image_post {
            for (i, (_, u)) in imgs.iter().enumerate() {
                jobs.push((format!("{stem}_{:02}{}", i + 1, ext_of(u)), u.clone()));
            }
        } else {
            let v_url = d
                .get("video")
                .and_then(|v| v.as_str())
                .or_else(|| {
                    medias
                        .first()
                        .and_then(|m| m.get("url"))
                        .and_then(|v| v.as_str())
                })
                .unwrap_or("");
            if !v_url.is_empty() {
                jobs.push((format!("{stem}.mp4"), v_url.to_string()));
            }
        }
    }

    if sel.contains("music") {
        let mu = d
            .get("music")
            .and_then(|m| m.get("url"))
            .and_then(|v| v.as_str())
            .or_else(|| d.get("audio").and_then(|v| v.as_str()))
            .unwrap_or("");
        if !mu.is_empty() {
            jobs.push((format!("{stem}.mp3"), mu.to_string()));
        }
    }

    if sel.contains("cover") {
        if let Some(cu) = d
            .get("cover")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            jobs.push((format!("{stem}_cover{}", ext_of(cu)), cu.to_string()));
        }
    }

    if sel.contains("music_cover") {
        if let Some(mc) = d
            .get("music")
            .and_then(|m| m.get("cover"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            jobs.push((format!("{stem}_music_cover{}", ext_of(mc)), mc.to_string()));
        }
    }

    if sel.contains("avatar") {
        if let Some(av) = d
            .get("author")
            .and_then(|a| a.get("avatar"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            jobs.push((format!("{stem}_avatar{}", ext_of(av)), av.to_string()));
        }
    }

    let wants_text = sel.contains("text") && !title.is_empty();
    if jobs.is_empty() && !wants_text {
        return SaveResult {
            task_id,
            ok: false,
            files: vec![],
            error: Some("所选资源均为空".to_string()),
        };
    }

    let mut files = Vec::with_capacity(jobs.len() + usize::from(wants_text));
    if jobs.len() <= 1 {
        for (name, url) in jobs {
            let dest = dir.join(&name);
            match download_stream(&url, &dest) {
                Ok(bytes) => {
                    log_line(data_dir, &format!("{tag} ok -> {name} ({bytes}B)"));
                    files.push(name);
                }
                Err(e) => {
                    log_line(data_dir, &format!("{tag} fail {name}: {e}"));
                }
            }
        }
    } else {
        let next_idx = AtomicUsize::new(0);
        let results: Mutex<Vec<(usize, String)>> = Mutex::new(Vec::with_capacity(jobs.len()));
        let workers = jobs.len().min(MAX_CONCURRENT_DOWNLOADS);
        let jobs_ref = &jobs;
        let dir_ref = &dir;
        let tag_ref = &tag;
        let next_ref = &next_idx;
        let results_ref = &results;

        std::thread::scope(|s| {
            for _ in 0..workers {
                s.spawn(move || loop {
                    let i = next_ref.fetch_add(1, Ordering::Relaxed);
                    if i >= jobs_ref.len() {
                        break;
                    }
                    let (ref name, ref url) = jobs_ref[i];
                    let dest = dir_ref.join(name);
                    match download_stream(url, &dest) {
                        Ok(bytes) => {
                            log_line(data_dir, &format!("{tag_ref} ok -> {name} ({bytes}B)"));
                            results_ref
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .push((i, name.clone()));
                        }
                        Err(e) => {
                            log_line(data_dir, &format!("{tag_ref} fail {name}: {e}"));
                        }
                    }
                });
            }
        });

        let mut ordered = results.into_inner().unwrap_or_else(|e| e.into_inner());
        ordered.sort_by_key(|(i, _)| *i);
        files.extend(ordered.into_iter().map(|(_, name)| name));
    }

    if wants_text {
        let txt_name = format!("{stem}.txt");
        if let Err(e) = fs::write(dir.join(&txt_name), format!("{title}\n")) {
            log_line(data_dir, &format!("{tag} fail text: {e}"));
        } else {
            files.push(txt_name);
        }
    }

    let ok = !files.is_empty();
    log_line(data_dir, &format!("{tag} DONE ok={ok} files={}", files.len()));
    SaveResult {
        task_id,
        ok,
        files,
        error: if ok {
            None
        } else {
            Some("全部文件下载失败".to_string())
        },
    }
}
