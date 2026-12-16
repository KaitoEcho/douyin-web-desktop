// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static LOG_LOCK: Mutex<()> = Mutex::new(());

pub const DEFAULT_PARSE_API: &str = "https://parse.rcuts.com:8443/v1/parse";

/// 默认关闭的增强类脚本：用户需在设置中显式开启，自行承担平台协议与使用风险。
pub const DEFAULT_DISABLED_SCRIPTS: &[&str] = &[
    "10-frequenk-enhancer.user.js",
    "17-glass-nav.js",
    "18-hide-assistant.js",
    "21-emoji-manager.js",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Prefs {
    pub media: bool,
    pub music: bool,
    pub cover: bool,
    pub music_cover: bool,
    pub avatar: bool,
    pub text: bool,
    #[serde(rename = "saveDir", skip_serializing_if = "Option::is_none")]
    pub save_dir: Option<String>,
    #[serde(rename = "parseApi", skip_serializing_if = "Option::is_none")]
    pub parse_api: Option<String>,
    #[serde(rename = "skippedVersion", skip_serializing_if = "Option::is_none")]
    pub skipped_version: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub disabled_scripts: Vec<String>,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            media: true,
            music: false,
            cover: false,
            music_cover: false,
            avatar: false,
            text: false,
            save_dir: None,
            parse_api: None,
            skipped_version: None,
            disabled_scripts: DEFAULT_DISABLED_SCRIPTS
                .iter()
                .map(|s| s.to_string())
                .collect(),
        }
    }
}

/// 返回本次下载使用的解析接口：用户自填的 http(s) 地址优先，空值/非法值回退默认接口。
pub fn resolve_parse_api(prefs: &Prefs) -> String {
    match prefs.parse_api.as_deref().map(str::trim) {
        Some(s) if s.starts_with("https://") || s.starts_with("http://") => s.to_string(),
        _ => DEFAULT_PARSE_API.to_string(),
    }
}

pub fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn resolve_app_dir() -> PathBuf {
    let base = exe_dir();
    if base.join("app").exists() {
        return base.join("app");
    }
    // 开发目录回退: src-launcher/target/... -> repo/app
    let mut cur = base.as_path();
    for _ in 0..5 {
        if cur.join("app").exists() {
            return cur.join("app");
        }
        match cur.parent() {
            Some(p) => cur = p,
            None => break,
        }
    }
    base.join("app")
}

pub fn resolve_data_dir() -> PathBuf {
    if let Ok(v) = std::env::var("DY_DATA_DIR") {
        let t = v.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    let portable_data = exe_dir().join("data");
    if portable_data.exists() {
        return portable_data;
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("DouyinWebDesktop");
    }
    portable_data
}

pub fn resolve_profile_dir(data_dir: &Path) -> PathBuf {
    if let Ok(v) = std::env::var("DY_PROFILE") {
        let t = v.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    data_dir.join("webview2-profile")
}

pub fn default_save_dir() -> String {
    if let Ok(v) = std::env::var("DY_SAVE_DIR") {
        let t = v.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    if Path::new("D:\\").exists() {
        return "D:\\Media\\Douyin".to_string();
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile)
            .join("Downloads")
            .join("Douyin")
            .to_string_lossy()
            .to_string();
    }
    "DouyinDownloads".to_string()
}

pub fn resolve_save_dir(prefs: &Prefs) -> String {
    if let Some(ref d) = prefs.save_dir {
        let t = d.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    default_save_dir()
}

pub fn prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join("download-preferences.json")
}

pub fn read_prefs(data_dir: &Path) -> Prefs {
    let p = prefs_path(data_dir);
    match fs::read_to_string(&p) {
        Ok(raw) => serde_json::from_str::<Prefs>(&raw).unwrap_or_default(),
        Err(_) => Prefs::default(),
    }
}

pub fn write_prefs(data_dir: &Path, prefs: &Prefs) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    let target = prefs_path(data_dir);
    let tmp = data_dir.join(format!("download-preferences.{}.tmp", std::process::id()));
    fs::write(&tmp, &json).map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        fs::write(&target, json).map_err(|e2| format!("{e}; fallback: {e2}"))?;
    }
    Ok(())
}

pub fn log_line(data_dir: &Path, msg: &str) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let log_file = data_dir.join("launcher.log");
    // 日志超过 2MB 自动轮转，防止长期运行膨胀
    if let Ok(meta) = fs::metadata(&log_file) {
        if meta.len() > 2 * 1024 * 1024 {
            let _ = fs::rename(&log_file, data_dir.join("launcher.log.old"));
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let open_res = OpenOptions::new().create(true).append(true).open(&log_file);
    let file = match open_res {
        Ok(f) => Ok(f),
        Err(_) => {
            let _ = fs::create_dir_all(data_dir);
            OpenOptions::new().create(true).append(true).open(&log_file)
        }
    };
    if let Ok(mut f) = file {
        let _ = writeln!(f, "[{ts}] {msg}");
    }
}
