// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
use crate::prefs::{log_line, resolve_parse_api, resolve_save_dir, Prefs};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const UA_IOS: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 13_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 aweme_8.3.1 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/zh Region/CN";
pub(crate) const UA_PC: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_CONCURRENT_DOWNLOADS: usize = 4;
const LOW_SPEED_WINDOW: Duration = Duration::from_secs(30);
const MIN_SPEED_BYTES_PER_SEC: u64 = 20 * 1024;
const DOWNLOAD_BODY_POLL: Duration = Duration::from_millis(500);
const DOWNLOAD_HEADERS_TIMEOUT: Duration = Duration::from_secs(45);
const DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const DOWNLOAD_RETRY_DELAY: Duration = Duration::from_millis(400);
const DOWNLOAD_MAX_ATTEMPTS: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DownloadPolicy {
    low_speed_window: Duration,
    min_bytes_per_sec: u64,
    body_poll_timeout: Duration,
    headers_timeout: Duration,
    retry_delay: Duration,
    max_attempts: usize,
}

const PRODUCTION_POLICY: DownloadPolicy = DownloadPolicy {
    low_speed_window: LOW_SPEED_WINDOW,
    min_bytes_per_sec: MIN_SPEED_BYTES_PER_SEC,
    body_poll_timeout: DOWNLOAD_BODY_POLL,
    headers_timeout: DOWNLOAD_HEADERS_TIMEOUT,
    retry_delay: DOWNLOAD_RETRY_DELAY,
    max_attempts: DOWNLOAD_MAX_ATTEMPTS,
};

static DOWNLOAD_RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static DOWNLOAD_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static SHARED_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static ACTIVE_STEMS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();

struct StemGuard(PathBuf);
impl Drop for StemGuard {
    fn drop(&mut self) {
        if let Some(lock) = ACTIVE_STEMS.get() {
            lock.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
        }
    }
}

pub fn shared_runtime() -> &'static tokio::runtime::Runtime {
    DOWNLOAD_RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_io()
            .enable_time()
            .thread_name("dwd-http-io")
            .build()
            .expect("failed to initialize shared HTTP runtime")
    })
}

/// Shared pooled HTTP client (respects system proxy) used by updater, GM_xmlhttpRequest,
/// and the parse API so the binary does not carry a duplicate HTTP/TLS stack.
pub fn shared_http_client() -> Result<reqwest::Client, String> {
    if let Some(client) = SHARED_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(DOWNLOAD_CONNECT_TIMEOUT)
        .build()
        .map_err(|e| format!("http client init: {e}"))?;
    Ok(SHARED_HTTP_CLIENT.get_or_init(|| client).clone())
}

fn download_runtime() -> &'static tokio::runtime::Runtime {
    shared_runtime()
}

fn download_client() -> Result<reqwest::Client, String> {
    if let Some(client) = DOWNLOAD_CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(DOWNLOAD_CONNECT_TIMEOUT)
        .no_proxy()
        .build()
        .map_err(|e| format!("http client init: {e}"))?;
    Ok(DOWNLOAD_CLIENT.get_or_init(|| client).clone())
}

#[derive(Debug, Deserialize)]
pub struct SaveRequest {
    pub task_id: Option<String>,
    pub aweme_id: String,
    pub via: Option<String>,
    pub title: Option<String>,
    pub selected: Vec<String>,
    #[serde(rename = "directData", default)]
    pub direct_data: Option<Value>,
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

pub(crate) fn sanitize(s: &str) -> String {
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
    let client = shared_http_client()?;
    let body = serde_json::json!({
        "url": format!("https://www.douyin.com/video/{aweme_id}"),
        "sv": "1",
        "client": "ios-shortcut",
        "quality": quality,
    });
    let payload = serde_json::to_string(&body).map_err(|e| format!("encode json: {e}"))?;
    let mut last_err = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(400));
        }
        let resp_text = shared_runtime().block_on(async {
            let resp = client
                .post(parse_api)
                .timeout(Duration::from_secs(25))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .header(reqwest::header::USER_AGENT, UA_IOS)
                .body(payload.clone())
                .send()
                .await
                .map_err(|e| format!("parse http: {e}"))?;
            let status = resp.status();
            if !status.is_success() {
                return Err(format!("parse http: status {}", status.as_u16()));
            }
            resp.text().await.map_err(|e| format!("read body: {e}"))
        });
        let text = match resp_text {
            Ok(t) => t,
            Err(e) => {
                last_err = e;
                continue;
            }
        };
        let j: Value = match serde_json::from_str(&text) {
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

fn part_path(dest: &Path) -> PathBuf {
    PathBuf::from(format!("{}.part", dest.to_string_lossy()))
}

/// Removes this attempt's `.part` on every early return, error, or panic unwind.
/// A hard process kill cannot run Drop; the next attempt starts with File::create
/// (truncate) and only an explicit verified success ever reaches the rename.
struct PartFile {
    path: PathBuf,
    armed: bool,
}

impl PartFile {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for PartFile {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Sliding-window throughput check. It only counts bytes received inside the
/// last `window`, never the cumulative average since the download started.
struct ThroughputGuard {
    min_bytes_per_sec: u64,
    window: Duration,
    started: Instant,
    total_bytes: u64,
    samples: VecDeque<(Instant, u64)>,
}

impl ThroughputGuard {
    fn new(min_bytes_per_sec: u64, window: Duration, now: Instant) -> Self {
        let mut samples = VecDeque::new();
        samples.push_back((now, 0));
        Self {
            min_bytes_per_sec,
            window,
            started: now,
            total_bytes: 0,
            samples,
        }
    }

    fn record(&mut self, bytes: u64, now: Instant) {
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.samples.push_back((now, self.total_bytes));
    }

    fn slow_reason(&mut self, now: Instant) -> Option<String> {
        if now.saturating_duration_since(self.started) < self.window {
            return None;
        }
        let cutoff = now.checked_sub(self.window).unwrap_or(self.started);
        // Keep exactly one baseline sample older than the window so
        // window_bytes = total - baseline = bytes received in [cutoff, now].
        while self.samples.len() >= 2 && self.samples[1].0 < cutoff {
            self.samples.pop_front();
        }
        let baseline = self.samples.front().map(|x| x.1).unwrap_or(0);
        let window_bytes = self.total_bytes.saturating_sub(baseline);
        let enough = (window_bytes as u128).saturating_mul(1_000_000_000u128)
            >= (self.min_bytes_per_sec as u128).saturating_mul(self.window.as_nanos());
        if enough {
            return None;
        }
        let rate = window_bytes as f64 / self.window.as_secs_f64().max(f64::EPSILON);
        Some(format!(
            "low speed: {:.1} B/s < {} B/s over {:?} window ({} bytes)",
            rate,
            self.min_bytes_per_sec,
            self.window,
            window_bytes
        ))
    }
}

/// Content-Length describes the encoded body, so it must only be used when no
/// Content-Encoding header is present.
fn expected_content_length(
    has_content_encoding: bool,
    content_length: Option<u64>,
) -> Option<u64> {
    if has_content_encoding {
        None
    } else {
        content_length
    }
}

fn verify_download_length(bytes: u64, expected_len: Option<u64>) -> Result<u64, String> {
    if let Some(exp) = expected_len {
        if bytes != exp {
            return Err(format!(
                "length mismatch: expected {exp} bytes, got {bytes}"
            ));
        }
    }
    Ok(bytes)
}

struct TrackingWriter<W: Write> {
    inner: W,
    written: u64,
}

impl<W: Write> TrackingWriter<W> {
    fn new(inner: W) -> Self {
        Self { inner, written: 0 }
    }

    fn get_ref(&self) -> &W {
        &self.inner
    }
}

impl<W: Write> Write for TrackingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.written = self.written.saturating_add(n as u64);
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// Writes decoded body bytes to disk. `TrackingWriter` counts bytes actually
/// flushed into the BufWriter backing file (for gzip this is decoded size).
enum BodySink {
    Raw(TrackingWriter<BufWriter<File>>),
    Gzip(flate2::write::GzDecoder<TrackingWriter<BufWriter<File>>>),
}

impl BodySink {
    fn new(file: File, gzip: bool) -> Self {
        let writer = TrackingWriter::new(BufWriter::with_capacity(64 * 1024, file));
        if gzip {
            Self::Gzip(flate2::write::GzDecoder::new(writer))
        } else {
            Self::Raw(writer)
        }
    }

    fn write_chunk(&mut self, chunk: &[u8]) -> Result<(), String> {
        match self {
            Self::Raw(writer) => writer
                .write_all(chunk)
                .map_err(|e| format!("write: {e}")),
            Self::Gzip(decoder) => decoder
                .write_all(chunk)
                .map_err(|e| format!("write: {e}")),
        }
    }

    fn finish(self) -> Result<u64, String> {
        let mut writer = match self {
            Self::Raw(writer) => writer,
            Self::Gzip(decoder) => decoder
                .finish()
                .map_err(|e| format!("gzip finish: {e}"))?,
        };
        writer.flush().map_err(|e| format!("flush: {e}"))?;
        writer
            .get_ref()
            .get_ref()
            .sync_all()
            .map_err(|e| format!("sync: {e}"))?;
        Ok(writer.written)
    }
}

/// Async body delivery: headers/TTFB are bounded only by `headers_timeout` in
/// the caller, while each body chunk wait is bounded by `body_poll_timeout`.
/// A poll timeout only drops the pending `chunk()` future (safe with hyper's
/// h1/h2 body decoder, which keeps its framing state inside the connection);
/// it does not fail the download unless the sliding throughput window is low.
async fn download_once_async(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    policy: &DownloadPolicy,
) -> Result<u64, String> {
    let request = client
        .get(url)
        .header(reqwest::header::REFERER, "https://www.douyin.com/")
        .header(reqwest::header::USER_AGENT, UA_PC)
        .header(reqwest::header::ACCEPT_ENCODING, "gzip");
    let mut resp = match tokio::time::timeout(policy.headers_timeout, request.send()).await {
        Ok(Ok(resp)) => resp,
        Ok(Err(e)) => return Err(format!("http: {e}")),
        Err(_) => {
            return Err(format!(
                "headers timeout after {:?}",
                policy.headers_timeout
            ))
        }
    };
    let status = resp.status().as_u16();
    // No Range is sent, so only a complete 200 representation is acceptable;
    // an unsolicited 206 must not be mistaken for a complete file.
    if status != 200 {
        return Err(format!("http {status}"));
    }
    let content_encoding = resp
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let is_gzip = matches!(content_encoding.as_deref(), Some("gzip") | Some("x-gzip"));
    if let Some(enc) = content_encoding.as_deref() {
        if !matches!(enc, "gzip" | "x-gzip" | "identity") {
            return Err(format!("unsupported content-encoding: {enc}"));
        }
    }
    let expected_len =
        expected_content_length(content_encoding.is_some(), resp.content_length());
    if let Some(content_type) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        let ct = content_type.trim().to_ascii_lowercase();
        if ct.starts_with("text/html") || ct.starts_with("application/xhtml") {
            return Err(format!("unexpected html response (Content-Type: {content_type})"));
        }
    }

    let file = File::create(part).map_err(|e| format!("create file: {e}"))?;
    let mut sink = BodySink::new(file, is_gzip);
    let mut throughput = ThroughputGuard::new(
        policy.min_bytes_per_sec,
        policy.low_speed_window,
        Instant::now(),
    );
    let mut received: u64 = 0;
    loop {
        let next = match tokio::time::timeout(policy.body_poll_timeout, resp.chunk()).await {
            Ok(result) => result,
            Err(_) => {
                let now = Instant::now();
                if let Some(reason) = throughput.slow_reason(now) {
                    return Err(reason);
                }
                continue;
            }
        };
        match next {
            Ok(Some(chunk)) => {
                if chunk.is_empty() {
                    continue;
                }
                sink.write_chunk(chunk.as_ref())?;
                let now = Instant::now();
                received = received.saturating_add(chunk.len() as u64);
                // For gzip this counts compressed network progress; the final
                // reported size is the decoded byte count from BodySink.
                throughput.record(chunk.len() as u64, now);
                if let Some(reason) = throughput.slow_reason(now) {
                    return Err(reason);
                }
            }
            Ok(None) => break,
            Err(e) => {
                if let Some(exp) = expected_len {
                    if received < exp {
                        return Err(format!(
                            "length mismatch: expected {exp} bytes, got {received} (read error: {e})"
                        ));
                    }
                }
                return Err(format!("read: {e}"));
            }
        }
    }
    let bytes = sink.finish()?;
    if bytes == 0 {
        return Err("empty response body".to_string());
    }
    verify_download_length(bytes, expected_len)
}

/// 流式下载直接写临时 .part 文件，校验成功后原子重命名，不在内存中缓冲整段视频。
/// 每次尝试都从 0 重下（不发送 Range、不续写旧 `.part`），因此无需处理 206/回卷。
/// 连接/ TLS / TTFB / 响应头由 headers_timeout 约束；body 分块等待使用 body_poll_timeout
/// 只用于检查滑动窗口，没有按总时长杀健康慢速流的固定 deadline。
fn download_stream_once_with_policy(
    url: &str,
    dest: &Path,
    policy: &DownloadPolicy,
) -> Result<u64, String> {
    let part = part_path(dest);
    let mut guard = PartFile::new(part);
    let client = download_client()?;
    let part_for_async = guard.path().to_path_buf();
    let bytes = download_runtime().block_on(download_once_async(
        &client,
        url,
        &part_for_async,
        policy,
    ))?;
    fs::rename(guard.path(), dest).map_err(|e| format!("rename: {e}"))?;
    guard.disarm();
    Ok(bytes)
}

fn download_stream_with_policy(
    url: &str,
    dest: &Path,
    policy: &DownloadPolicy,
) -> Result<u64, String> {
    let attempts = policy.max_attempts.max(1);
    let mut first_err = String::new();
    let mut last_err = String::new();
    for attempt in 0..attempts {
        if attempt > 0 {
            std::thread::sleep(policy.retry_delay);
        }
        match download_stream_once_with_policy(url, dest, policy) {
            Ok(bytes) => return Ok(bytes),
            Err(e) => {
                if attempt == 0 {
                    first_err = e;
                } else {
                    last_err = e;
                }
            }
        }
    }
    if last_err.is_empty() {
        Err(first_err)
    } else {
        Err(format!("{first_err}; retry: {last_err}"))
    }
}

fn download_stream(url: &str, dest: &Path) -> Result<u64, String> {
    download_stream_with_policy(url, dest, &PRODUCTION_POLICY)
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
    let mut used_direct = false;
    let mut d = if let Some(direct) = req.direct_data.clone() {
        let direct_id = direct
            .get("id")
            .and_then(|v| {
                v.as_str()
                    .map(|s| s.to_string())
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .unwrap_or_default();
        if direct_id == id {
            used_direct = true;
            log_line(data_dir, &format!("{tag} resolved directly from in-page cache"));
            direct
        } else {
            match parse_once(&id, "all", &parse_api) {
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
            }
        }
    } else {
        match parse_once(&id, "all", &parse_api) {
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

    if !used_direct {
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
    let sel: HashSet<&str> = req.selected.iter().map(|s| s.as_str()).collect();
    let cover_ext = d
        .get("cover")
        .and_then(|v| v.as_str())
        .map(ext_of)
        .unwrap_or(".jpg");
    let music_cover_ext = d
        .get("music")
        .and_then(|m| m.get("cover"))
        .and_then(|v| v.as_str())
        .map(ext_of)
        .unwrap_or(".jpg");
    let avatar_ext = d
        .get("author")
        .and_then(|a| a.get("avatar"))
        .and_then(|v| v.as_str())
        .map(ext_of)
        .unwrap_or(".jpg");

    let (stem, _stem_guard) = {
        let active_set = ACTIVE_STEMS.get_or_init(|| Mutex::new(HashSet::new()));
        let mut active = active_set.lock().unwrap_or_else(|e| e.into_inner());
        let base_stem = format!("{base}_{stamp}");
        let mut chosen = format!("{base_stem}_{}", std::process::id());
        for k in 0..1000 {
            let cand = if k == 0 {
                base_stem.clone()
            } else {
                format!("{base_stem}_{k}")
            };
            let key = dir.join(&cand);
            if active.contains(&key) {
                continue;
            }
            let mut probes: Vec<String> = Vec::with_capacity(6);
            if sel.contains("media") {
                probes.push(if is_image_post {
                    format!("{cand}_01{first_img_ext}")
                } else {
                    format!("{cand}.mp4")
                });
            }
            if sel.contains("music") {
                probes.push(format!("{cand}.mp3"));
            }
            if sel.contains("cover") {
                probes.push(format!("{cand}_cover{cover_ext}"));
            }
            if sel.contains("music_cover") {
                probes.push(format!("{cand}_music_cover{music_cover_ext}"));
            }
            if sel.contains("avatar") {
                probes.push(format!("{cand}_avatar{avatar_ext}"));
            }
            if sel.contains("text") {
                probes.push(format!("{cand}.txt"));
            }
            if probes.is_empty() {
                probes.push(format!("{cand}.mp4"));
            }
            let collision = probes.iter().any(|name| {
                let p = dir.join(name);
                p.exists() || part_path(&p).exists()
            });
            if !collision {
                chosen = cand;
                break;
            }
        }
        let reserved = dir.join(&chosen);
        active.insert(reserved.clone());
        (chosen, StemGuard(reserved))
    };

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
    let total_jobs = jobs.len();
    if total_jobs == 0 && !wants_text {
        if used_direct {
            drop(_stem_guard);
            log_line(
                data_dir,
                &format!("{tag} direct cache lacked selected resources; falling back to parse API"),
            );
            let fallback_req = SaveRequest {
                task_id: req.task_id,
                aweme_id: req.aweme_id,
                via: req.via,
                title: req.title,
                selected: req.selected,
                direct_data: None,
            };
            return execute_save(fallback_req, prefs, data_dir);
        }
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

    let downloaded_jobs = files.len();
    if used_direct && total_jobs > 0 && downloaded_jobs == 0 {
        drop(_stem_guard);
        log_line(
            data_dir,
            &format!("{tag} direct download yielded 0 media files; falling back to parse API"),
        );
        let fallback_req = SaveRequest {
            task_id: req.task_id,
            aweme_id: req.aweme_id,
            via: req.via,
            title: req.title,
            selected: req.selected,
            direct_data: None,
        };
        return execute_save(fallback_req, prefs, data_dir);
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::atomic::AtomicU64;
    use std::sync::Arc;

    const TEST_WINDOW: Duration = Duration::from_millis(250);

    fn test_policy(max_attempts: usize) -> DownloadPolicy {
        DownloadPolicy {
            low_speed_window: TEST_WINDOW,
            min_bytes_per_sec: 20 * 1024,
            body_poll_timeout: Duration::from_millis(25),
            headers_timeout: Duration::from_secs(3),
            retry_delay: Duration::from_millis(20),
            max_attempts,
        }
    }

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "dwd-downloader-test-{}-{}-{}",
                tag,
                std::process::id(),
                seq
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        method: String,
        path: String,
        headers: Vec<(String, String)>,
    }

    impl RecordedRequest {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        }
    }

    struct TestServer {
        addr: SocketAddr,
        requests: Arc<Mutex<Vec<RecordedRequest>>>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl TestServer {
        fn url(&self) -> String {
            format!("http://{}/video.mp4", self.addr)
        }

        fn finish(mut self) -> Vec<RecordedRequest> {
            if let Some(h) = self.handle.take() {
                h.join().expect("test server thread panicked");
            }
            self.requests
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }
    }

    fn read_request(stream: &mut TcpStream) -> RecordedRequest {
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut data = Vec::new();
        let mut buf = [0u8; 1024];
        loop {
            if data.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => data.extend_from_slice(&buf[..n]),
                Err(e) => panic!("server failed to read request: {e}"),
            }
            if data.len() > 64 * 1024 {
                break;
            }
        }
        let text = String::from_utf8_lossy(&data);
        let mut lines = text.split("\r\n");
        let mut first = lines.next().unwrap_or("").split_whitespace();
        let method = first.next().unwrap_or("").to_string();
        let path = first.next().unwrap_or("").to_string();
        let mut headers = Vec::new();
        for line in lines {
            if line.is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
            }
        }
        RecordedRequest {
            method,
            path,
            headers,
        }
    }

    /// Acceptance helper: only 127.0.0.1:0, one OS thread per connection.
    fn spawn_server<F>(expected_conns: usize, handler: F) -> TestServer
    where
        F: Fn(TcpStream, usize, RecordedRequest) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let requests: Arc<Mutex<Vec<RecordedRequest>>> = Arc::new(Mutex::new(Vec::new()));
        let reqs = requests.clone();
        let handler = Arc::new(handler);
        let handle = std::thread::spawn(move || {
            let mut workers = Vec::new();
            let deadline = Instant::now() + Duration::from_secs(10);
            for i in 0..expected_conns {
                let mut stream = loop {
                    match listener.accept() {
                        Ok((s, _)) => break s,
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                            assert!(
                                Instant::now() < deadline,
                                "test server timed out waiting for connection {}",
                                i
                            );
                            std::thread::sleep(Duration::from_millis(2));
                        }
                        Err(e) => panic!("test server accept failed: {e}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                let _ = stream.set_nodelay(true);
                let req = read_request(&mut stream);
                reqs.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .push(req.clone());
                let h = handler.clone();
                workers.push(std::thread::spawn(move || h(stream, i, req)));
            }
            for w in workers {
                w.join().expect("test server handler panicked");
            }
        });
        TestServer {
            addr,
            requests,
            handle: Some(handle),
        }
    }

    fn write_all(stream: &mut TcpStream, bytes: &[u8]) {
        stream.write_all(bytes).unwrap();
        stream.flush().unwrap();
    }

    fn send_exact(stream: &mut TcpStream, body: &[u8]) {
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        write_all(stream, head.as_bytes());
        write_all(stream, body);
    }

    fn wait_for_disconnect(stream: &mut TcpStream, max: Duration) {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(50)));
        let deadline = Instant::now() + max;
        let mut b = [0u8; 64];
        while Instant::now() < deadline {
            match stream.read(&mut b) {
                Ok(0) => break,
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                    ) => {}
                Err(_) => break,
            }
        }
    }

    fn send_prefix_and_stall(stream: &mut TcpStream, declared_len: usize, prefix: &[u8]) {
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {declared_len}\r\nConnection: close\r\n\r\n"
        );
        write_all(stream, head.as_bytes());
        write_all(stream, prefix);
        wait_for_disconnect(stream, Duration::from_secs(5));
    }

    #[test]
    fn production_policy_keeps_30s_window_20kib_floor_and_4_workers() {
        assert_eq!(PRODUCTION_POLICY.low_speed_window, Duration::from_secs(30));
        assert_eq!(PRODUCTION_POLICY.min_bytes_per_sec, 20 * 1024);
        assert_eq!(PRODUCTION_POLICY.body_poll_timeout, Duration::from_millis(500));
        assert_eq!(PRODUCTION_POLICY.headers_timeout, Duration::from_secs(45));
        assert_eq!(PRODUCTION_POLICY.max_attempts, 2);
        assert_eq!(MAX_CONCURRENT_DOWNLOADS, 4);
    }

    #[test]
    fn localhost_normal_download_streams_exact_body_and_renames() {
        let body: Vec<u8> = (0..150_000u32).map(|i| (i % 251) as u8).collect();
        let body_for_server = body.clone();
        let server = spawn_server(1, move |mut s, _, _| {
            send_exact(&mut s, &body_for_server);
        });
        let td = TempDir::new("normal");
        let dest = td.path.join("video.mp4");
        let got = download_stream_with_policy(&server.url(), &dest, &test_policy(2)).unwrap();
        assert_eq!(got, body.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), body);
        assert!(!part_path(&dest).exists());
        let reqs = server.finish();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].method, "GET");
        assert_eq!(reqs[0].path, "/video.mp4");
        assert!(reqs[0].header("range").is_none());
    }

    #[test]
    fn short_body_against_content_length_fails_and_cleans_part() {
        let actual = vec![0x5Au8; 4096];
        let body_for_server = actual.clone();
        let server = spawn_server(1, move |mut s, _, _| {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 20000\r\nConnection: close\r\n\r\n";
            write_all(&mut s, head.as_bytes());
            write_all(&mut s, &body_for_server);
            // Returning drops the stream and closes the connection early, so the
            // client sees EOF/short read before the low-speed window can elapse.
        });
        let td = TempDir::new("short-body");
        let dest = td.path.join("video.mp4");
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(err.contains("length mismatch"), "unexpected error: {err}");
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn reader_length_mismatch_both_directions_cleans_part() {
        // Fewer bytes than expected and more bytes than expected are both
        // rejected by the final length check before rename can happen.
        for (bytes, expected) in [(4u64, Some(10u64)), (10u64, Some(4u64))] {
            let err = verify_download_length(bytes, expected).unwrap_err();
            assert!(err.contains("length mismatch"), "unexpected error: {err}");
        }
        assert_eq!(verify_download_length(10, Some(10)).unwrap(), 10);
        assert_eq!(verify_download_length(10, None).unwrap(), 10);
    }

    #[test]
    fn slow_speed_midway_aborts_within_test_window_and_cleans() {
        let server = spawn_server(1, move |mut s, _, _| {
            send_prefix_and_stall(&mut s, 100_000, &vec![0x11u8; 1024]);
        });
        let td = TempDir::new("slow-midway");
        let dest = td.path.join("video.mp4");
        let started = Instant::now();
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        let elapsed = started.elapsed();
        assert!(err.contains("low speed"), "unexpected error: {err}");
        assert!(elapsed >= TEST_WINDOW, "aborted before one window: {elapsed:?}");
        assert!(
            elapsed < Duration::from_secs(2),
            "slow test took too long: {elapsed:?}"
        );
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        let reqs = server.finish();
        assert_eq!(reqs.len(), 1);
        assert!(reqs[0].header("range").is_none());
    }

    #[test]
    fn fast_burst_then_stall_is_aborted_by_rolling_window() {
        // 64 KiB in the first window is far above 20 KiB/s * 250ms (~5 KiB),
        // and the cumulative average also stays high; only the sliding window
        // notices that no bytes arrive after the burst.
        let server = spawn_server(1, move |mut s, _, _| {
            send_prefix_and_stall(&mut s, 2_000_000, &vec![0x22u8; 64 * 1024]);
        });
        let td = TempDir::new("burst-then-stall");
        let dest = td.path.join("video.mp4");
        let started = Instant::now();
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        let elapsed = started.elapsed();
        assert!(err.contains("low speed"), "unexpected error: {err}");
        assert!(
            elapsed < Duration::from_secs(2),
            "rolling window detection took too long: {elapsed:?}"
        );
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn throughput_guard_is_sliding_window_not_cumulative_average() {
        let t0 = Instant::now();
        let mut guard = ThroughputGuard::new(20 * 1024, Duration::from_secs(30), t0);
        // 1,000,000 bytes burst then nothing. Over a 31s total span the cumulative
        // average is ~32 KB/s (above 20 KB/s), but the last 30s contain zero bytes.
        guard.record(1_000_000, t0);
        assert!(
            guard
                .slow_reason(t0 + Duration::from_secs(30))
                .is_none(),
            "burst is still inside the 30s window and above the floor"
        );
        let reason = guard
            .slow_reason(t0 + Duration::from_secs(30) + Duration::from_secs(1))
            .expect("burst slid out of the 30s window");
        assert!(reason.contains("low speed"), "{reason}");

        // A steady 30 KiB/s stream stays healthy after the first full window.
        let mut healthy = ThroughputGuard::new(20 * 1024, Duration::from_secs(30), t0);
        for s in 1..=60u64 {
            healthy.record(30 * 1024, t0 + Duration::from_secs(s));
            assert!(
                healthy
                    .slow_reason(t0 + Duration::from_secs(s))
                    .is_none(),
                "healthy stream flagged at second {s}"
            );
        }

        // Exactly at the floor is allowed; strictly below is low speed.
        let mut floor = ThroughputGuard::new(20 * 1024, Duration::from_secs(30), t0);
        floor.record(20 * 1024 * 30, t0 + Duration::from_secs(30));
        assert!(floor
            .slow_reason(t0 + Duration::from_secs(30))
            .is_none());
        let mut below = ThroughputGuard::new(20 * 1024, Duration::from_secs(30), t0);
        below.record(20 * 1024 * 30 - 1, t0 + Duration::from_secs(30));
        assert!(below
            .slow_reason(t0 + Duration::from_secs(30))
            .unwrap()
            .contains("low speed"));
    }

    #[test]
    fn retry_starts_from_scratch_without_range_and_discards_stale_part() {
        let fresh: Vec<u8> = (0..9_000u32).map(|i| (i % 197) as u8).collect();
        let fresh_for_server = fresh.clone();
        let server = spawn_server(2, move |mut s, idx, _| {
            if idx == 0 {
                send_prefix_and_stall(&mut s, 1_000_000, &vec![0xBBu8; 2048]);
            } else {
                send_exact(&mut s, &fresh_for_server);
            }
        });
        let td = TempDir::new("retry");
        let dest = td.path.join("video.mp4");
        let got = download_stream_with_policy(&server.url(), &dest, &test_policy(2)).unwrap();
        assert_eq!(got, fresh.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), fresh);
        assert!(!part_path(&dest).exists());
        let reqs = server.finish();
        assert_eq!(reqs.len(), 2);
        for req in &reqs {
            assert_eq!(req.method, "GET");
            assert!(
                req.header("range").is_none(),
                "retry must re-download from byte 0, never send Range"
            );
        }
    }

    #[test]
    fn brief_stall_longer_than_poll_interval_resumes_length_delimited_stream() {
        let body: Vec<u8> = (0..120_000u32).map(|i| (i % 239) as u8).collect();
        let body_len = body.len();
        let first = 8192usize;
        let part1 = body[..first].to_vec();
        let part2 = body[first..].to_vec();
        let server = spawn_server(1, move |mut s, _, _| {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_len
            );
            write_all(&mut s, head.as_bytes());
            write_all(&mut s, &part1);
            // Longer than the 25ms read-poll timeout (forcing timeout ticks),
            // shorter than the sliding window so the stream is still healthy.
            std::thread::sleep(Duration::from_millis(70));
            write_all(&mut s, &part2);
        });
        let td = TempDir::new("brief-stall");
        let dest = td.path.join("video.mp4");
        let got = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap();
        assert_eq!(got, body.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), body);
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn http_error_removes_stale_part_and_keeps_destination_absent() {
        let server = spawn_server(1, move |mut s, _, _| {
            write_all(
                &mut s,
                b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
        });
        let td = TempDir::new("http-error");
        let dest = td.path.join("video.mp4");
        fs::write(part_path(&dest), b"stale partial bytes").unwrap();
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(
            err.contains("http") && err.contains("500"),
            "unexpected error: {err}"
        );
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn unsolicited_206_partial_content_is_rejected_and_cleaned() {
        let server = spawn_server(1, move |mut s, _, _| {
            write_all(
                &mut s,
                b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-3/10\r\nContent-Length: 4\r\nConnection: close\r\n\r\nABCD",
            );
        });
        let td = TempDir::new("http-206");
        let dest = td.path.join("video.mp4");
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(err.contains("http 206"), "unexpected error: {err}");
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn cancelled_guard_and_panic_unwind_remove_part() {
        let td = TempDir::new("cancel-panic");
        let dest = td.path.join("video.mp4");
        let part = part_path(&dest);

        // Simulate cancellation dropping the guard while a partial file exists.
        {
            let guard = PartFile::new(part.clone());
            fs::write(guard.path(), b"half downloaded").unwrap();
            assert!(part.exists());
        }
        assert!(!part.exists());
        assert!(!dest.exists());

        // Simulate an unwind while the guard and BodySink are both live.
        let result = catch_unwind(AssertUnwindSafe(|| {
            let guard = PartFile::new(part.clone());
            let file = File::create(guard.path()).unwrap();
            let mut sink = BodySink::new(file, false);
            sink.write_chunk(&vec![0x33u8; 4096]).unwrap();
            panic!("simulated interrupt while streaming");
        }));
        assert!(result.is_err(), "simulated interrupt should unwind");
        assert!(
            !part.exists(),
            "Drop guard must remove the part file during unwind"
        );
        assert!(!dest.exists());
    }

    #[test]
    fn content_length_is_ignored_when_content_encoding_is_present() {
        assert_eq!(expected_content_length(true, Some(999)), None);
        assert_eq!(expected_content_length(false, Some(999)), Some(999));
        assert_eq!(expected_content_length(false, None), None);

        // Chunked + Content-Encoding: identity keeps the Content-Encoding header and
        // carries a bogus Content-Length; ureq frames by chunked and our expected
        // length must be None, so the decoded body succeeds without a CL mismatch.
        let chunks: [&[u8]; 2] = [b"chunk-one-", b"chunk-two-0123456789"];
        let mut wire = Vec::new();
        for c in chunks {
            wire.extend_from_slice(format!("{:x}\r\n", c.len()).as_bytes());
            wire.extend_from_slice(c);
            wire.extend_from_slice(b"\r\n");
        }
        wire.extend_from_slice(b"0\r\n\r\n");
        let server = spawn_server(1, move |mut s, _, _| {
            let head = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Encoding: identity\r\nContent-Length: 999\r\nConnection: close\r\n\r\n";
            write_all(&mut s, head.as_bytes());
            write_all(&mut s, &wire);
        });
        let td = TempDir::new("encoded-chunked");
        let dest = td.path.join("video.mp4");
        let got = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap();
        let expected = b"chunk-one-chunk-two-0123456789";
        assert_eq!(got, expected.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), expected);
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn gzip_encoded_body_is_validated_by_decoded_length_not_compressed_length() {
        let payload = "gzip-payload-for-download-robustness-test-0123456789".repeat(20);
        let expected = payload.as_bytes().to_vec();
        // gzip("gzip-payload..." x20): 1040 decoded bytes, 81 compressed bytes.
        let compressed: Vec<u8> = vec![
            0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0a, 0x4b, 0xaf, 0xca, 0x2c,
            0xd0, 0x2d, 0x48, 0xac, 0xcc, 0xc9, 0x4f, 0x4c, 0xd1, 0x4d, 0xcb, 0x2f, 0xd2, 0x4d,
            0xc9, 0x2f, 0xcf, 0x03, 0x73, 0x8a, 0xf2, 0x93, 0x4a, 0x8b, 0x4b, 0xf2, 0x52, 0x8b,
            0x8b, 0x75, 0x4b, 0x52, 0x8b, 0x4b, 0x74, 0x0d, 0x0c, 0x8d, 0x8c, 0x4d, 0x4c, 0xcd,
            0xcc, 0x2d, 0x2c, 0xd3, 0x47, 0xf5, 0x8c, 0x86, 0xc1, 0x68, 0x3a, 0x30, 0x1d, 0x8e,
            0x61, 0x00, 0x00, 0xb9, 0xda, 0x74, 0x90, 0x10, 0x04, 0x00, 0x00,
        ];
        assert_eq!(compressed.len(), 81);
        assert_eq!(expected.len(), 1040);
        let compressed_for_server = compressed.clone();
        let server = spawn_server(1, move |mut s, _, _| {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                compressed_for_server.len()
            );
            write_all(&mut s, head.as_bytes());
            write_all(&mut s, &compressed_for_server);
        });
        let td = TempDir::new("gzip");
        let dest = td.path.join("video.mp4");
        let got = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap();
        assert_eq!(got, expected.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), expected);
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn delayed_response_headers_600_to_1000ms_succeed_despite_short_body_poll() {
        let body: Vec<u8> = (0..48_000u32).map(|i| (i % 211) as u8).collect();
        let body_for_server = body.clone();
        let server = spawn_server(1, move |mut s, _, _| {
            std::thread::sleep(Duration::from_millis(800));
            send_exact(&mut s, &body_for_server);
        });
        let td = TempDir::new("delayed-headers");
        let dest = td.path.join("video.mp4");
        let policy = test_policy(1);
        assert_eq!(policy.body_poll_timeout, Duration::from_millis(25));
        let started = Instant::now();
        let got = download_stream_with_policy(&server.url(), &dest, &policy).unwrap();
        let elapsed = started.elapsed();
        assert!(
            elapsed >= Duration::from_millis(750),
            "server delay was not exercised: {elapsed:?}"
        );
        assert_eq!(got, body.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), body);
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn headers_phase_timeout_is_separate_and_enforced() {
        let server = spawn_server(1, move |mut s, _, _| {
            std::thread::sleep(Duration::from_millis(700));
            // The client has already timed out and closed; ignore write errors.
            let _ = s.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 4\r\nConnection: close\r\n\r\nABCD",
            );
        });
        let td = TempDir::new("headers-timeout");
        let dest = td.path.join("video.mp4");
        let mut policy = test_policy(1);
        policy.headers_timeout = Duration::from_millis(150);
        let started = Instant::now();
        let err = download_stream_with_policy(&server.url(), &dest, &policy).unwrap_err();
        let elapsed = started.elapsed();
        assert!(err.contains("headers timeout"), "unexpected error: {err}");
        assert!(
            elapsed < Duration::from_millis(600),
            "headers timeout was not enforced promptly: {elapsed:?}"
        );
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn chunked_stream_with_600ms_gaps_at_33kib_per_sec_is_not_failed_by_body_poll() {
        let chunk_size = 20 * 1024usize;
        let chunk_count = 5usize;
        let mut body = Vec::with_capacity(chunk_size * chunk_count);
        for i in 0..(chunk_size * chunk_count) {
            body.push((i % 251) as u8);
        }
        let body_for_server = body.clone();
        let server = spawn_server(1, move |mut s, _, _| {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            write_all(&mut s, head.as_bytes());
            for i in 0..chunk_count {
                if i > 0 {
                    // ~20 KiB every 600ms = ~33 KiB/s, above the 20 KiB/s floor,
                    // but each gap is longer than the 500ms body poll timeout.
                    std::thread::sleep(Duration::from_millis(600));
                }
                let chunk = &body_for_server[i * chunk_size..(i + 1) * chunk_size];
                write_all(&mut s, format!("{:x}\r\n", chunk.len()).as_bytes());
                write_all(&mut s, chunk);
                write_all(&mut s, b"\r\n");
            }
            write_all(&mut s, b"0\r\n\r\n");
        });
        let td = TempDir::new("chunked-healthy-gaps");
        let dest = td.path.join("video.mp4");
        let policy = DownloadPolicy {
            low_speed_window: Duration::from_secs(1),
            min_bytes_per_sec: 20 * 1024,
            body_poll_timeout: Duration::from_millis(500),
            headers_timeout: Duration::from_secs(3),
            retry_delay: Duration::from_millis(20),
            max_attempts: 1,
        };
        let started = Instant::now();
        let got = download_stream_with_policy(&server.url(), &dest, &policy).unwrap();
        let elapsed = started.elapsed();
        assert!(
            elapsed >= Duration::from_millis(2200),
            "600ms gaps were not exercised: {elapsed:?}"
        );
        assert_eq!(got, body.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), body);
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn truncated_chunked_payload_fails_and_cleans_part() {
        let server = spawn_server(1, move |mut s, _, _| {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            write_all(&mut s, head.as_bytes());
            // Declares a 1000-byte chunk (0x3e8) but sends only 500 bytes and
            // closes gracefully without the rest or the terminating chunk.
            write_all(&mut s, b"3e8\r\n");
            write_all(&mut s, &vec![0x44u8; 500]);
        });
        let td = TempDir::new("chunked-truncated-payload");
        let dest = td.path.join("video.mp4");
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(
            err.contains("read") || err.contains("length mismatch"),
            "unexpected error: {err}"
        );
        assert!(!dest.exists(), "truncated chunked body must not be renamed");
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn chunked_body_without_terminating_chunk_fails_and_cleans_part() {
        let server = spawn_server(1, move |mut s, _, _| {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            write_all(&mut s, head.as_bytes());
            // Complete data chunk, but EOF arrives before the required 0-length
            // terminator, so the message is still incomplete.
            write_all(&mut s, b"2\r\nAB\r\n");
        });
        let td = TempDir::new("chunked-missing-terminator");
        let dest = td.path.join("video.mp4");
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(
            err.contains("read") || err.contains("length mismatch"),
            "unexpected error: {err}"
        );
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn sustained_healthy_stream_outlives_headers_timeout_without_total_deadline() {
        let chunk_size = 4096usize;
        let chunk_count = 20usize;
        let mut body = Vec::with_capacity(chunk_size * chunk_count);
        for i in 0..(chunk_size * chunk_count) {
            body.push((i % 233) as u8);
        }
        let body_for_server = body.clone();
        let server = spawn_server(1, move |mut s, _, _| {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_for_server.len()
            );
            write_all(&mut s, head.as_bytes());
            for (i, chunk) in body_for_server.chunks(chunk_size).enumerate() {
                if i > 0 {
                    std::thread::sleep(Duration::from_millis(50));
                }
                write_all(&mut s, chunk);
            }
        });
        let td = TempDir::new("no-total-deadline");
        let dest = td.path.join("video.mp4");
        let mut policy = test_policy(1);
        // Headers come back immediately; the healthy body (~80 KiB/s) keeps
        // running long after headers_timeout. There is no overall deadline.
        policy.headers_timeout = Duration::from_millis(150);
        policy.body_poll_timeout = Duration::from_millis(50);
        let started = Instant::now();
        let got = download_stream_with_policy(&server.url(), &dest, &policy).unwrap();
        let elapsed = started.elapsed();
        assert!(
            elapsed >= Duration::from_millis(800),
            "body did not outlive headers_timeout: {elapsed:?}"
        );
        assert_eq!(got, body.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), body);
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn empty_200_body_is_rejected_and_cleans_part() {
        let server = spawn_server(1, move |mut s, _, _| {
            write_all(
                &mut s,
                b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
        });
        let td = TempDir::new("empty-200");
        let dest = td.path.join("video.mp4");
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(err.contains("empty response body"), "unexpected error: {err}");
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }

    #[test]
    fn html_error_page_with_200_is_rejected_and_cleans_part() {
        let page = b"<html><body>captcha challenge</body></html>";
        let page_for_server = page.to_vec();
        let server = spawn_server(1, move |mut s, _, _| {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                page_for_server.len()
            );
            write_all(&mut s, head.as_bytes());
            write_all(&mut s, &page_for_server);
        });
        let td = TempDir::new("html-200");
        let dest = td.path.join("video.mp4");
        fs::write(part_path(&dest), b"stale partial").unwrap();
        let err = download_stream_with_policy(&server.url(), &dest, &test_policy(1)).unwrap_err();
        assert!(err.contains("unexpected html"), "unexpected error: {err}");
        assert!(!dest.exists());
        assert!(!part_path(&dest).exists());
        server.finish();
    }
}
