// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static LOG_LOCK: Mutex<()> = Mutex::new(());
static PREFS_IO_LOCK: Mutex<()> = Mutex::new(());

pub const DEFAULT_PARSE_API: &str = "https://parse.rcuts.com:8443/v1/parse";
pub const PREFS_SCHEMA_VERSION: u64 = 1;
pub const DEFAULT_ACCOUNT_ID: &str = "default";
pub const DEFAULT_ACCOUNT_NAME: &str = "默认账号";
const MAX_ACCOUNTS: usize = 20;
const MAX_ACCOUNT_NAME_CHARS: usize = 32;
const KNOWN_PREF_KEYS: [&str; 20] = [
    "media",
    "music",
    "cover",
    "music_cover",
    "avatar",
    "text",
    "saveDir",
    "parseApi",
    "skippedVersion",
    "disabled_scripts",
    "fullscreenShortcut",
    "abLoopEnabled",
    "abLoopAutoJump",
    "pipEnabled",
    "videoFilterEnabled",
    "liveRecordQuality",
    "hideLiveGiftBar",
    "autoCleanCacheOver500MB",
    "accounts",
    "activeAccountId",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountEntry {
    pub id: String,
    pub name: String,
    #[serde(rename = "profileName")]
    pub profile_name: String,
}

pub fn default_accounts() -> Vec<AccountEntry> {
    vec![AccountEntry {
        id: DEFAULT_ACCOUNT_ID.to_string(),
        name: DEFAULT_ACCOUNT_NAME.to_string(),
        profile_name: String::new(),
    }]
}

fn sanitize_account_name(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_ACCOUNT_NAME_CHARS)
        .collect()
}

fn is_valid_profile_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 48
        && !s.eq_ignore_ascii_case("default")
        && s.starts_with("dwd_")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn normalize_accounts(raw: Vec<AccountEntry>) -> Vec<AccountEntry> {
    let mut default_name = DEFAULT_ACCOUNT_NAME.to_string();
    let mut others: Vec<AccountEntry> = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    seen_ids.insert(DEFAULT_ACCOUNT_ID.to_string());

    for entry in raw {
        let id = entry.id.trim().to_string();
        if id.is_empty() {
            continue;
        }
        let clean_name = sanitize_account_name(&entry.name);
        if id == DEFAULT_ACCOUNT_ID {
            if !clean_name.is_empty() {
                default_name = clean_name;
            }
            continue;
        }
        if !seen_ids.insert(id.clone()) {
            continue;
        }
        let name = if clean_name.is_empty() {
            id.clone()
        } else {
            clean_name
        };
        let pn = entry.profile_name.trim().to_string();
        let profile_name = if is_valid_profile_name(&pn) {
            pn
        } else {
            let safe_id: String = id
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .take(36)
                .collect();
            format!(
                "dwd_acct_{}",
                if safe_id.is_empty() { "u" } else { &safe_id }
            )
        };
        others.push(AccountEntry {
            id,
            name,
            profile_name,
        });
        if others.len() >= MAX_ACCOUNTS - 1 {
            break;
        }
    }

    let mut out = Vec::with_capacity(1 + others.len());
    out.push(AccountEntry {
        id: DEFAULT_ACCOUNT_ID.to_string(),
        name: default_name,
        profile_name: String::new(),
    });
    out.extend(others);
    out
}

pub fn normalize_active_account_id(accounts: &[AccountEntry], active: &str) -> String {
    let trimmed = active.trim();
    if accounts.iter().any(|a| a.id == trimmed) {
        trimmed.to_string()
    } else {
        DEFAULT_ACCOUNT_ID.to_string()
    }
}

pub fn active_profile_name(prefs: &Prefs) -> String {
    prefs
        .accounts
        .iter()
        .find(|a| a.id == prefs.active_account_id)
        .map(|a| a.profile_name.clone())
        .unwrap_or_default()
}

pub fn add_account(prefs: &mut Prefs, raw_name: &str) -> Result<AccountEntry, String> {
    let name = sanitize_account_name(raw_name);
    if name.is_empty() {
        return Err("账号备注名不能为空".to_string());
    }
    if prefs.accounts.len() >= MAX_ACCOUNTS {
        return Err(format!("最多支持 {MAX_ACCOUNTS} 个账号"));
    }
    let base_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut id = format!("acct_{base_ts}");
    let mut suffix = 1u32;
    while prefs.accounts.iter().any(|a| a.id == id) {
        id = format!("acct_{base_ts}_{suffix}");
        suffix += 1;
    }
    let entry = AccountEntry {
        profile_name: format!("dwd_{id}"),
        id,
        name,
    };
    prefs.accounts.push(entry.clone());
    Ok(entry)
}

pub fn rename_account(prefs: &mut Prefs, id: &str, raw_name: &str) -> Result<AccountEntry, String> {
    let name = sanitize_account_name(raw_name);
    if name.is_empty() {
        return Err("账号备注名不能为空".to_string());
    }
    let target = id.trim();
    let Some(entry) = prefs.accounts.iter_mut().find(|a| a.id == target) else {
        return Err("未找到目标账号".to_string());
    };
    entry.name = name;
    Ok(entry.clone())
}

pub fn switch_account(prefs: &mut Prefs, id: &str) -> Result<AccountEntry, String> {
    let target = id.trim();
    let Some(entry) = prefs.accounts.iter().find(|a| a.id == target).cloned() else {
        return Err("未找到目标账号".to_string());
    };
    prefs.active_account_id = entry.id.clone();
    Ok(entry)
}

pub fn delete_account(prefs: &mut Prefs, id: &str) -> Result<(AccountEntry, bool), String> {
    let target = id.trim();
    if target == DEFAULT_ACCOUNT_ID {
        return Err("默认账号不可删除".to_string());
    }
    let Some(pos) = prefs.accounts.iter().position(|a| a.id == target) else {
        return Err("未找到目标账号".to_string());
    };
    let removed = prefs.accounts.remove(pos);
    let was_active = prefs.active_account_id == removed.id;
    if was_active {
        prefs.active_account_id = DEFAULT_ACCOUNT_ID.to_string();
    }
    Ok((removed, was_active))
}

pub fn normalize_live_record_quality(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "origin" => Some("origin".to_string()),
        "uhd" => Some("uhd".to_string()),
        "hd" => Some("hd".to_string()),
        "sd" => Some("sd".to_string()),
        "ld" => Some("ld".to_string()),
        _ => None,
    }
}

/// 默认关闭的增强类脚本：用户需在设置中显式开启，自行承担平台协议与使用风险。
pub const DEFAULT_DISABLED_SCRIPTS: &[&str] = &[
    "10-frequenk-enhancer.user.js",
    "17-glass-nav.js",
    "21-emoji-manager.js",
    "25-favorites-archive.user.js",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShortcutSpec {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub vk: u16,
    pub key: String,
}

/// 解析并校验全屏快捷键。字母、数字、Enter、空格必须搭配 Ctrl 或 Alt；
/// F1–F24 可单独使用（Alt+F4 留给系统关闭窗口）。
pub fn parse_fullscreen_shortcut(raw: &str) -> Option<ShortcutSpec> {
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut key: Option<String> = None;
    for part in raw.split('+') {
        match part {
            "Ctrl" if !ctrl => ctrl = true,
            "Alt" if !alt => alt = true,
            "Shift" if !shift => shift = true,
            "" | "Ctrl" | "Alt" | "Shift" => return None,
            other => {
                if key.is_some() {
                    return None;
                }
                key = Some(other.to_string());
            }
        }
    }
    let key = key?;
    let (vk, is_function_key) = match key.as_str() {
        "Enter" => (0x0D, false),
        "Space" => (0x20, false),
        _ if key.len() == 1 => {
            let b = key.as_bytes()[0];
            if b.is_ascii_uppercase() || b.is_ascii_digit() {
                (u16::from(b), false)
            } else {
                return None;
            }
        }
        _ => {
            let number: u8 = key.strip_prefix('F')?.parse().ok()?;
            if !(1..=24).contains(&number) || key != format!("F{number}") {
                return None;
            }
            (0x70 + u16::from(number) - 1, true)
        }
    };
    if !is_function_key && !ctrl && !alt {
        return None;
    }
    if alt && key == "F4" {
        return None;
    }
    Some(ShortcutSpec { ctrl, alt, shift, vk, key })
}

pub fn normalize_fullscreen_shortcut(raw: &str) -> Option<String> {
    let spec = parse_fullscreen_shortcut(raw.trim())?;
    let mut parts = Vec::with_capacity(4);
    if spec.ctrl {
        parts.push("Ctrl");
    }
    if spec.alt {
        parts.push("Alt");
    }
    if spec.shift {
        parts.push("Shift");
    }
    parts.push(&spec.key);
    Some(parts.join("+"))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    #[serde(rename = "fullscreenShortcut", skip_serializing_if = "Option::is_none")]
    pub fullscreen_shortcut: Option<String>,
    #[serde(rename = "abLoopEnabled")]
    pub ab_loop_enabled: bool,
    #[serde(rename = "abLoopAutoJump")]
    pub ab_loop_auto_jump: bool,
    #[serde(rename = "pipEnabled")]
    pub pip_enabled: bool,
    #[serde(rename = "videoFilterEnabled")]
    pub video_filter_enabled: bool,
    #[serde(rename = "liveRecordQuality", skip_serializing_if = "Option::is_none")]
    pub live_record_quality: Option<String>,
    #[serde(rename = "hideLiveGiftBar")]
    pub hide_live_gift_bar: bool,
    #[serde(rename = "autoCleanCacheOver500MB")]
    pub auto_clean_cache_over_500mb: bool,
    pub accounts: Vec<AccountEntry>,
    #[serde(rename = "activeAccountId")]
    pub active_account_id: String,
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
            fullscreen_shortcut: None,
            ab_loop_enabled: true,
            ab_loop_auto_jump: true,
            pip_enabled: false,
            video_filter_enabled: false,
            live_record_quality: Some("origin".to_string()),
            hide_live_gift_bar: false,
            auto_clean_cache_over_500mb: false,
            accounts: default_accounts(),
            active_account_id: DEFAULT_ACCOUNT_ID.to_string(),
            disabled_scripts: default_disabled_scripts(),
        }
    }
}

fn default_disabled_scripts() -> Vec<String> {
    DEFAULT_DISABLED_SCRIPTS
        .iter()
        .map(|s| s.to_string())
        .collect()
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
    let d_root = Path::new("D:\\");
    if d_root.exists()
        && fs::read_dir(d_root).is_ok()
        && fs::metadata(d_root)
            .map(|m| !m.permissions().readonly())
            .unwrap_or(false)
    {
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

fn is_known_pref_key(key: &str) -> bool {
    KNOWN_PREF_KEYS.contains(&key)
}

/// Validates every field independently; a wrong type only falls back for that
/// field and never discards the rest of the configuration.
fn prefs_from_data(data: &Map<String, Value>) -> Prefs {
    let defaults = Prefs::default();
    fn as_bool_or(data: &Map<String, Value>, key: &str, fallback: bool) -> bool {
        data.get(key).and_then(Value::as_bool).unwrap_or(fallback)
    }
    fn as_opt_string(data: &Map<String, Value>, key: &str) -> Option<String> {
        match data.get(key) {
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        }
    }
    let disabled_scripts = match data.get("disabled_scripts") {
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            let mut all_strings = true;
            for item in items {
                match item.as_str() {
                    Some(s) => out.push(s.to_string()),
                    None => {
                        all_strings = false;
                        break;
                    }
                }
            }
            if all_strings {
                // An explicitly stored empty array is a valid value and must not
                // be replaced by the default disabled list.
                out
            } else {
                defaults.disabled_scripts.clone()
            }
        }
        _ => defaults.disabled_scripts.clone(),
    };
    Prefs {
        media: as_bool_or(data, "media", defaults.media),
        music: as_bool_or(data, "music", defaults.music),
        cover: as_bool_or(data, "cover", defaults.cover),
        music_cover: as_bool_or(data, "music_cover", defaults.music_cover),
        avatar: as_bool_or(data, "avatar", defaults.avatar),
        text: as_bool_or(data, "text", defaults.text),
        save_dir: as_opt_string(data, "saveDir"),
        parse_api: as_opt_string(data, "parseApi"),
        skipped_version: as_opt_string(data, "skippedVersion"),
        fullscreen_shortcut: as_opt_string(data, "fullscreenShortcut")
            .and_then(|raw| normalize_fullscreen_shortcut(&raw)),
        ab_loop_enabled: as_bool_or(data, "abLoopEnabled", defaults.ab_loop_enabled),
        ab_loop_auto_jump: as_bool_or(data, "abLoopAutoJump", defaults.ab_loop_auto_jump),
        pip_enabled: as_bool_or(data, "pipEnabled", defaults.pip_enabled),
        video_filter_enabled: as_bool_or(data, "videoFilterEnabled", defaults.video_filter_enabled),
        live_record_quality: as_opt_string(data, "liveRecordQuality")
            .and_then(|raw| normalize_live_record_quality(&raw))
            .or(defaults.live_record_quality),
        hide_live_gift_bar: as_bool_or(data, "hideLiveGiftBar", defaults.hide_live_gift_bar),
        auto_clean_cache_over_500mb: as_bool_or(
            data,
            "autoCleanCacheOver500MB",
            defaults.auto_clean_cache_over_500mb,
        ),
        accounts: {
            let parsed = data
                .get("accounts")
                .and_then(|v| serde_json::from_value::<Vec<AccountEntry>>(v.clone()).ok())
                .unwrap_or_else(default_accounts);
            normalize_accounts(parsed)
        },
        active_account_id: {
            let parsed_accounts = data
                .get("accounts")
                .and_then(|v| serde_json::from_value::<Vec<AccountEntry>>(v.clone()).ok())
                .map(normalize_accounts)
                .unwrap_or_else(default_accounts);
            let raw_active = as_opt_string(data, "activeAccountId")
                .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());
            normalize_active_account_id(&parsed_accounts, &raw_active)
        },
        disabled_scripts,
    }
}

/// Applies a partial or full JSON object update from the renderer onto `current`.
/// - Omitted keys preserve `current`'s value.
/// - Explicit `null` or empty string on optional string fields (`saveDir`, `parseApi`,
///   `skippedVersion`, `fullscreenShortcut`) clears them to `None`.
/// - Malformed individual fields fall back to `current` instead of rejecting the whole save.
pub fn merge_prefs_patch(current: &Prefs, raw_json: &str) -> Result<Prefs, String> {
    let root: Value = serde_json::from_str(raw_json).map_err(|e| e.to_string())?;
    let obj = root
        .as_object()
        .ok_or_else(|| "prefs payload must be a JSON object".to_string())?;
    let mut next = current.clone();

    fn patch_bool(obj: &Map<String, Value>, key: &str, target: &mut bool) {
        if let Some(v) = obj.get(key).and_then(Value::as_bool) {
            *target = v;
        }
    }
    fn patch_opt_string(obj: &Map<String, Value>, key: &str, target: &mut Option<String>) {
        if let Some(v) = obj.get(key) {
            match v {
                Value::Null => *target = None,
                Value::String(s) => {
                    let trimmed = s.trim();
                    if trimmed.is_empty() {
                        *target = None;
                    } else {
                        *target = Some(s.clone());
                    }
                }
                _ => {}
            }
        }
    }

    patch_bool(obj, "media", &mut next.media);
    patch_bool(obj, "music", &mut next.music);
    patch_bool(obj, "cover", &mut next.cover);
    patch_bool(obj, "music_cover", &mut next.music_cover);
    patch_bool(obj, "avatar", &mut next.avatar);
    patch_bool(obj, "text", &mut next.text);
    patch_bool(obj, "abLoopEnabled", &mut next.ab_loop_enabled);
    patch_bool(obj, "abLoopAutoJump", &mut next.ab_loop_auto_jump);
    patch_bool(obj, "pipEnabled", &mut next.pip_enabled);
    patch_bool(obj, "videoFilterEnabled", &mut next.video_filter_enabled);
    patch_bool(obj, "hideLiveGiftBar", &mut next.hide_live_gift_bar);
    patch_bool(
        obj,
        "autoCleanCacheOver500MB",
        &mut next.auto_clean_cache_over_500mb,
    );

    patch_opt_string(obj, "saveDir", &mut next.save_dir);
    patch_opt_string(obj, "parseApi", &mut next.parse_api);
    patch_opt_string(obj, "skippedVersion", &mut next.skipped_version);
    if let Some(v) = obj.get("fullscreenShortcut") {
        match v {
            Value::Null => next.fullscreen_shortcut = None,
            Value::String(s) if s.trim().is_empty() => next.fullscreen_shortcut = None,
            Value::String(s) => {
                if let Some(norm) = normalize_fullscreen_shortcut(s) {
                    next.fullscreen_shortcut = Some(norm);
                }
            }
            _ => {}
        }
    }

    if let Some(v) = obj.get("liveRecordQuality") {
        match v {
            Value::Null => next.live_record_quality = Some("origin".to_string()),
            Value::String(s) if s.trim().is_empty() => next.live_record_quality = Some("origin".to_string()),
            Value::String(s) => {
                if let Some(norm) = normalize_live_record_quality(s) {
                    next.live_record_quality = Some(norm);
                }
            }
            _ => {}
        }
    }

    if let Some(v) = obj.get("accounts") {
        if let Ok(parsed) = serde_json::from_value::<Vec<AccountEntry>>(v.clone()) {
            next.accounts = normalize_accounts(parsed);
            next.active_account_id =
                normalize_active_account_id(&next.accounts, &next.active_account_id);
        }
    }
    if let Some(Value::String(s)) = obj.get("activeAccountId") {
        next.active_account_id = normalize_active_account_id(&next.accounts, s);
    }

    if let Some(Value::Array(items)) = obj.get("disabled_scripts") {
        let mut out = Vec::with_capacity(items.len());
        let mut all_strings = true;
        for item in items {
            match item.as_str() {
                Some(s) => out.push(s.to_string()),
                None => {
                    all_strings = false;
                    break;
                }
            }
        }
        if all_strings {
            next.disabled_scripts = out;
        }
    }

    Ok(next)
}

fn unknown_fields(data: &Map<String, Value>) -> Map<String, Value> {
    let mut unknown = Map::new();
    for (k, v) in data {
        if !is_known_pref_key(k) {
            unknown.insert(k.clone(), v.clone());
        }
    }
    unknown
}

struct DecodedPrefs {
    prefs: Prefs,
    legacy_v0: bool,
    legacy_envelope: bool,
    top_unknown: Map<String, Value>,
    data_unknown: Map<String, Value>,
}

/// Accepts the v2.2.7 flat JSON (v0), the downgrade-compatible flat v1 shape
/// `{ "schemaVersion": 1, ...prefs }`, and the temporary v1 envelope written by
/// early R&D builds. Flat v1 is canonical because v2.2.7 ignores the extra
/// `schemaVersion` key and can still read every known preference.
fn decode_prefs(raw: &str) -> Option<DecodedPrefs> {
    let root: Value = serde_json::from_str(raw).ok()?;
    let obj = root.as_object()?;
    match obj.get("schemaVersion") {
        None => Some(DecodedPrefs {
            prefs: prefs_from_data(obj),
            legacy_v0: true,
            legacy_envelope: false,
            top_unknown: Map::new(),
            data_unknown: unknown_fields(obj),
        }),
        Some(version_value) => {
            let version = version_value.as_u64()?;
            if version > PREFS_SCHEMA_VERSION {
                return None;
            }
            if let Some(data) = obj.get("data") {
                let data = data.as_object()?;
                let mut top_unknown = Map::new();
                for (k, v) in obj {
                    if k != "schemaVersion" && k != "data" {
                        top_unknown.insert(k.clone(), v.clone());
                    }
                }
                Some(DecodedPrefs {
                    prefs: prefs_from_data(data),
                    legacy_v0: version == 0,
                    legacy_envelope: version == PREFS_SCHEMA_VERSION,
                    top_unknown,
                    data_unknown: unknown_fields(data),
                })
            } else {
                Some(DecodedPrefs {
                    prefs: prefs_from_data(obj),
                    legacy_v0: version == 0,
                    legacy_envelope: false,
                    top_unknown: Map::new(),
                    data_unknown: unknown_fields(obj),
                })
            }
        }
    }
}

fn build_flat_document(
    prefs: &Prefs,
    top_unknown: &Map<String, Value>,
    data_unknown: &Map<String, Value>,
) -> Value {
    let mut root = match serde_json::to_value(prefs) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    };
    // Persist disabled_scripts explicitly so an intentional empty list
    // round-trips instead of being omitted and later mistaken for
    // "missing -> defaults".
    root.insert(
        "disabled_scripts".to_string(),
        Value::Array(
            prefs
                .disabled_scripts
                .iter()
                .cloned()
                .map(Value::String)
                .collect(),
        ),
    );
    for source in [top_unknown, data_unknown] {
        for (k, v) in source {
            if k != "schemaVersion" && k != "data" && !is_known_pref_key(k) {
                root.insert(k.clone(), v.clone());
            }
        }
    }
    root.insert(
        "schemaVersion".to_string(),
        Value::from(PREFS_SCHEMA_VERSION),
    );
    Value::Object(root)
}

fn write_prefs_locked(data_dir: &Path, prefs: &Prefs) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let target = prefs_path(data_dir);
    let existing = fs::read_to_string(&target)
        .ok()
        .and_then(|raw| decode_prefs(&raw));
    let empty = Map::new();
    let (top_unknown, data_unknown) = match &existing {
        Some(decoded) => (&decoded.top_unknown, &decoded.data_unknown),
        None => (&empty, &empty),
    };
    let document = build_flat_document(prefs, top_unknown, data_unknown);
    let json = serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?;
    let tmp = data_dir.join(format!("download-preferences.{}.tmp", std::process::id()));
    {
        let mut f = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        let _ = f.sync_all();
    }
    // Retry rename briefly for transient antivirus/indexer locks on Windows
    // before falling back to direct write.
    let mut last_err = None;
    for attempt in 0..3 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        match fs::rename(&tmp, &target) {
            Ok(()) => return Ok(()),
            Err(e) => last_err = Some(e),
        }
    }
    let _ = fs::remove_file(&tmp);
    let e = last_err.map(|e| e.to_string()).unwrap_or_default();
    fs::write(&target, json).map_err(|e2| format!("{e}; fallback: {e2}"))?;
    Ok(())
}

pub fn read_prefs(data_dir: &Path) -> Prefs {
    let _guard = PREFS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let raw = match fs::read_to_string(prefs_path(data_dir)) {
        Ok(raw) => raw,
        Err(_) => return Prefs::default(),
    };
    let decoded = match decode_prefs(&raw) {
        Some(decoded) => decoded,
        None => return Prefs::default(),
    };
    if decoded.legacy_v0 || decoded.legacy_envelope {
        let label = if decoded.legacy_v0 { "v0" } else { "v1-envelope" };
        match write_prefs_locked(data_dir, &decoded.prefs) {
            Ok(()) => log_line(data_dir, &format!("prefs migration: {label}->flat v1")),
            Err(e) => log_line(data_dir, &format!("prefs migration {label}->flat v1 failed: {e}")),
        }
    }
    decoded.prefs
}

pub fn write_prefs(data_dir: &Path, prefs: &Prefs) -> Result<(), String> {
    let _guard = PREFS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    write_prefs_locked(data_dir, prefs)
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

pub const CACHE_CLEANUP_MARKER: &str = ".clean-cache-on-start";
pub const CACHE_CLEANUP_RESULT: &str = "cache-cleanup-result.json";
pub const CACHE_WARN_THRESHOLD_BYTES: u64 = 500 * 1024 * 1024;
const SAFE_CACHE_REL_PATHS: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "Media Cache",
    "Service Worker/CacheStorage",
    "Service Worker/ScriptCache",
];

#[derive(Debug, Clone, Default)]
pub struct CacheInfo {
    pub cleanable_bytes: u64,
    pub cache_and_code_cache_bytes: u64,
    pub exceeds_threshold: bool,
    pub data_bytes: u64,
    pub log_bytes: u64,
    pub last_cleaned_bytes: Option<u64>,
}

pub fn cache_and_code_cache_bytes(profile_dir: &Path) -> u64 {
    let def = cache_default_dir(profile_dir);
    dir_size_bytes(&def.join("Cache")).saturating_add(dir_size_bytes(&def.join("Code Cache")))
}

pub fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.file_type().is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return meta.len();
    }
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        total = total.saturating_add(dir_size_bytes(&entry.path()));
    }
    total
}

fn cache_default_dir(profile_dir: &Path) -> PathBuf {
    profile_dir.join("EBWebView").join("Default")
}

pub fn inspect_cache(data_dir: &Path, profile_dir: &Path) -> CacheInfo {
    let def = cache_default_dir(profile_dir);
    let mut cleanable = 0u64;
    let mut cache_and_code = 0u64;
    for rel in SAFE_CACHE_REL_PATHS {
        let sz = dir_size_bytes(&def.join(rel));
        cleanable = cleanable.saturating_add(sz);
        if *rel == "Cache" || *rel == "Code Cache" {
            cache_and_code = cache_and_code.saturating_add(sz);
        }
    }
    let log_old = data_dir.join("launcher.log.old");
    let log_old_bytes = dir_size_bytes(&log_old);
    let log_bytes = dir_size_bytes(&data_dir.join("launcher.log")).saturating_add(log_old_bytes);
    cleanable = cleanable.saturating_add(log_old_bytes);
    let last_cleaned_bytes = fs::read_to_string(data_dir.join(CACHE_CLEANUP_RESULT))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("freedBytes").and_then(|n| n.as_u64()));
    CacheInfo {
        cleanable_bytes: cleanable,
        cache_and_code_cache_bytes: cache_and_code,
        exceeds_threshold: cache_and_code > CACHE_WARN_THRESHOLD_BYTES,
        data_bytes: dir_size_bytes(data_dir),
        log_bytes,
        last_cleaned_bytes,
    }
}

pub fn request_cache_cleanup(data_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    fs::write(data_dir.join(CACHE_CLEANUP_MARKER), b"1")
        .map_err(|e| format!("写入清理标记失败：{e}"))
}

/// Safely removes only allowlisted regenerable WebView2 caches before WebView2 starts.
/// Preserves Cookies, Local Storage, Session Storage, IndexedDB, Preferences, Login Data, Web Data.
pub fn cleanup_caches_if_requested(
    data_dir: &Path,
    profile_dir: &Path,
    force: bool,
) -> Option<u64> {
    let marker = data_dir.join(CACHE_CLEANUP_MARKER);
    let has_marker = marker.is_file();
    if has_marker {
        let _ = fs::remove_file(&marker);
    }
    if !force && !has_marker {
        return None;
    }
    let def = cache_default_dir(profile_dir);
    let mut freed = 0u64;
    for rel in SAFE_CACHE_REL_PATHS {
        let target = def.join(rel);
        if !target.exists() {
            continue;
        }
        let before = dir_size_bytes(&target);
        let mut removed = false;
        for attempt in 0..3 {
            let res = if target.is_dir() {
                fs::remove_dir_all(&target)
            } else {
                fs::remove_file(&target)
            };
            if res.is_ok() || !target.exists() {
                removed = true;
                break;
            }
            if attempt < 2 {
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        if removed {
            freed = freed.saturating_add(before);
        } else {
            let after = dir_size_bytes(&target);
            freed = freed.saturating_add(before.saturating_sub(after));
        }
    }
    let log_old = data_dir.join("launcher.log.old");
    if log_old.is_file() {
        let sz = dir_size_bytes(&log_old);
        if fs::remove_file(&log_old).is_ok() {
            freed = freed.saturating_add(sz);
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = fs::create_dir_all(data_dir);
    let result = serde_json::json!({ "freedBytes": freed, "at": ts });
    let _ = fs::write(
        data_dir.join(CACHE_CLEANUP_RESULT),
        serde_json::to_string(&result).unwrap_or_default(),
    );
    log_line(data_dir, &format!("[cache] cleaned bytes={freed}"));
    Some(freed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    static PREFS_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let seq = PREFS_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "dwd-prefs-test-{}-{}-{}",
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

    fn default_scripts() -> Vec<String> {
        DEFAULT_DISABLED_SCRIPTS
            .iter()
            .map(|s| s.to_string())
            .collect()
    }

    fn write_raw(dir: &TempDir, value: &Value) {
        fs::write(prefs_path(&dir.path), serde_json::to_string_pretty(value).unwrap()).unwrap();
    }

    fn read_raw(dir: &TempDir) -> Value {
        serde_json::from_str(&fs::read_to_string(prefs_path(&dir.path)).unwrap()).unwrap()
    }

    #[test]
    fn defaults_on_missing_or_corrupt_file_without_overwriting_corrupt_bytes() {
        let td = TempDir::new("defaults");
        let p = read_prefs(&td.path);
        assert_eq!(p, Prefs::default());
        assert!(p.media);
        assert!(!p.music && !p.cover && !p.music_cover && !p.avatar && !p.text);
        assert_eq!(p.save_dir, None);
        assert_eq!(p.parse_api, None);
        assert_eq!(p.skipped_version, None);
        assert!(p.ab_loop_enabled && p.ab_loop_auto_jump);
        assert!(!p.pip_enabled);
        assert_eq!(p.disabled_scripts, default_scripts());
        assert!(
            !prefs_path(&td.path).exists(),
            "reading a missing file must return defaults without creating it"
        );

        let corrupt = "{ this is not valid json";
        fs::write(prefs_path(&td.path), corrupt).unwrap();
        assert_eq!(read_prefs(&td.path), Prefs::default());
        assert_eq!(
            fs::read_to_string(prefs_path(&td.path)).unwrap(),
            corrupt,
            "a corrupt file must not be destructively rewritten on read"
        );
    }

    #[test]
    fn flat_v0_is_auto_migrated_to_flat_v1_and_all_values_preserved() {
        let td = TempDir::new("v0-migration");
        let legacy = json!({
            "media": false,
            "music": true,
            "cover": true,
            "music_cover": true,
            "avatar": true,
            "text": true,
            "saveDir": "D:\\Media\\DouyinTest",
            "parseApi": "https://parse.example.invalid/v1/parse",
            "skippedVersion": "2.2.7",
            "disabled_scripts": ["17-glass-nav.js", "custom.js"]
        });
        write_raw(&td, &legacy);

        let p = read_prefs(&td.path);
        assert!(!p.media && p.music && p.cover && p.music_cover && p.avatar && p.text);
        assert_eq!(p.save_dir.as_deref(), Some("D:\\Media\\DouyinTest"));
        assert_eq!(
            p.parse_api.as_deref(),
            Some("https://parse.example.invalid/v1/parse")
        );
        assert_eq!(p.skipped_version.as_deref(), Some("2.2.7"));
        assert_eq!(p.disabled_scripts, vec!["17-glass-nav.js", "custom.js"]);
        assert_eq!(resolve_save_dir(&p), "D:\\Media\\DouyinTest");
        assert_eq!(resolve_parse_api(&p), "https://parse.example.invalid/v1/parse");

        let stored = read_raw(&td);
        assert_eq!(
            stored.get("schemaVersion").and_then(Value::as_u64),
            Some(PREFS_SCHEMA_VERSION)
        );
        assert!(stored.get("data").is_none(), "canonical storage is flat, not an envelope");
        assert_eq!(stored["media"], json!(false));
        assert_eq!(stored["media"], json!(false));
        assert_eq!(stored["music"], json!(true));
        assert_eq!(stored["cover"], json!(true));
        assert_eq!(stored["music_cover"], json!(true));
        assert_eq!(stored["avatar"], json!(true));
        assert_eq!(stored["text"], json!(true));
        assert_eq!(stored["saveDir"], json!("D:\\Media\\DouyinTest"));
        assert_eq!(
            stored["parseApi"],
            json!("https://parse.example.invalid/v1/parse")
        );
        assert_eq!(stored["skippedVersion"], json!("2.2.7"));
        assert_eq!(
            stored["disabled_scripts"],
            json!(["17-glass-nav.js", "custom.js"])
        );
        let log = fs::read_to_string(td.path.join("launcher.log")).unwrap_or_default();
        assert!(log.contains("prefs migration: v0->flat v1"), "log was: {log}");
        assert_eq!(read_prefs(&td.path), p, "second read of v1 is stable");
    }

    #[test]
    fn flat_v1_roundtrip_and_rpc_serialization() {
        let td = TempDir::new("envelope-roundtrip");
        let p = Prefs {
            media: false,
            music: true,
            cover: true,
            music_cover: true,
            avatar: true,
            text: true,
            save_dir: Some("D:\\Media\\R&D 测试".to_string()),
            parse_api: Some("https://parse.example.invalid/v1".to_string()),
            skipped_version: Some("2.2.8-test".to_string()),
            fullscreen_shortcut: Some("Ctrl+Alt+F".to_string()),
            ab_loop_enabled: false,
            ab_loop_auto_jump: false,
            pip_enabled: true,
            video_filter_enabled: true,
            live_record_quality: Some("uhd".to_string()),
            hide_live_gift_bar: true,
            auto_clean_cache_over_500mb: true,
            accounts: default_accounts(),
            active_account_id: DEFAULT_ACCOUNT_ID.to_string(),
            disabled_scripts: vec![],
        };
        write_prefs(&td.path, &p).unwrap();
        let stored = read_raw(&td);
        let root = stored.as_object().unwrap();
        assert_eq!(root.len(), 21, "flat v1 stores schemaVersion plus the twenty preference keys");
        assert_eq!(root["schemaVersion"], json!(PREFS_SCHEMA_VERSION));
        assert!(root.get("data").is_none(), "canonical storage is flat, not an envelope");
        assert_eq!(
            stored["disabled_scripts"],
            json!([]),
            "explicit empty disabled list must be stored, not skipped"
        );
        assert_eq!(stored["saveDir"], json!("D:\\Media\\R&D 测试"));
        assert_eq!(stored["parseApi"], json!("https://parse.example.invalid/v1"));
        assert_eq!(stored["skippedVersion"], json!("2.2.8-test"));
        assert_eq!(stored["fullscreenShortcut"], json!("Ctrl+Alt+F"));
        assert_eq!(stored["abLoopEnabled"], json!(false));
        assert_eq!(stored["abLoopAutoJump"], json!(false));
        assert_eq!(stored["pipEnabled"], json!(true));
        assert_eq!(read_prefs(&td.path), p, "empty list survives roundtrip");

        // Outward RPC / init-script serialization stays flat (no schemaVersion field).
        let flat = serde_json::to_value(&p).unwrap();
        assert!(flat.get("schemaVersion").is_none());
        assert!(flat.get("data").is_none());
        assert_eq!(flat["media"], json!(false));
        assert_eq!(flat["saveDir"], json!("D:\\Media\\R&D 测试"));
        assert_eq!(flat["parseApi"], json!("https://parse.example.invalid/v1"));
        assert_eq!(flat["skippedVersion"], json!("2.2.8-test"));
        assert_eq!(flat["fullscreenShortcut"], json!("Ctrl+Alt+F"));
        assert_eq!(flat["abLoopEnabled"], json!(false));
        assert_eq!(flat["abLoopAutoJump"], json!(false));
        assert_eq!(flat["pipEnabled"], json!(true));

        // Updating a field keeps flat v1 and all other values.
        let mut p2 = p.clone();
        p2.music = false;
        p2.disabled_scripts = vec!["custom.js".to_string()];
        write_prefs(&td.path, &p2).unwrap();
        let stored2 = read_raw(&td);
        assert_eq!(stored2["schemaVersion"], json!(1));
        assert_eq!(stored2["disabled_scripts"], json!(["custom.js"]));
        assert_eq!(read_prefs(&td.path), p2);

        // Options that are None remain None and are omitted from stored data.
        let defaults = Prefs::default();
        write_prefs(&td.path, &defaults).unwrap();
        let stored_defaults = read_raw(&td);
        assert!(stored_defaults.get("saveDir").is_none());
        assert!(stored_defaults.get("parseApi").is_none());
        assert!(stored_defaults.get("skippedVersion").is_none());
        assert_eq!(read_prefs(&td.path), defaults);
    }

    #[test]
    fn bad_fields_fall_back_per_field_in_v0_and_v1() {
        let td = TempDir::new("bad-fields");
        let legacy = json!({
            "media": "yes",
            "music": 1,
            "cover": true,
            "music_cover": "true",
            "avatar": true,
            "text": null,
            "saveDir": 42,
            "parseApi": "https://ok.example.invalid/parse",
            "skippedVersion": ["2.2.7"],
            "disabled_scripts": ["ok.js", 123],
            "unknownX": {"keep": true}
        });
        write_raw(&td, &legacy);
        let p = read_prefs(&td.path);
        assert!(p.media, "bad media falls back to default true");
        assert!(!p.music, "bad music falls back to default false");
        assert!(p.cover, "valid cover is not reset by other bad fields");
        assert!(!p.music_cover);
        assert!(p.avatar, "valid avatar is kept");
        assert!(!p.text);
        assert_eq!(p.save_dir, None);
        assert_eq!(p.parse_api.as_deref(), Some("https://ok.example.invalid/parse"));
        assert_eq!(p.skipped_version, None);
        assert_eq!(
            p.disabled_scripts,
            default_scripts(),
            "array with a non-string item falls back to the default list"
        );
        let stored = read_raw(&td);
        assert_eq!(stored["schemaVersion"], json!(1));
        assert_eq!(stored["media"], json!(true));
        assert_eq!(stored["music"], json!(false));
        assert_eq!(stored["cover"], json!(true));
        assert_eq!(stored["avatar"], json!(true));
        assert_eq!(
            stored["parseApi"],
            json!("https://ok.example.invalid/parse")
        );
        assert!(stored.get("saveDir").is_none());
        assert!(stored.get("skippedVersion").is_none());
        assert_eq!(stored["disabled_scripts"], json!(default_scripts()));
        assert_eq!(
            stored["unknownX"],
            json!({"keep": true}),
            "unknown field survives sanitizing migration"
        );

        // Legacy v1 envelope with several bad fields: valid siblings survive and
        // reading migrates it to downgrade-compatible flat v1 with sanitized values.
        let v1 = json!({
            "schemaVersion": 1,
            "data": {
                "media": false,
                "music": true,
                "cover": "bad",
                "avatar": true,
                "saveDir": null,
                "parseApi": 123,
                "skippedVersion": "2.2.8",
                "disabled_scripts": [],
                "futureField": {"nested": [1, 2, 3]}
            }
        });
        write_raw(&td, &v1);
        let p1 = read_prefs(&td.path);
        let migrated = read_raw(&td);
        assert_eq!(migrated["schemaVersion"], json!(1));
        assert!(migrated.get("data").is_none(), "envelope migrates to flat v1");
        assert_eq!(migrated["media"], json!(false));
        assert_eq!(migrated["avatar"], json!(true));
        assert_eq!(migrated["futureField"], json!({"nested": [1, 2, 3]}));
        assert!(!p1.media);
        assert!(p1.music);
        assert!(!p1.cover, "bad cover falls back to default");
        assert!(p1.avatar);
        assert_eq!(p1.save_dir, None);
        assert_eq!(p1.parse_api, None);
        assert_eq!(p1.skipped_version.as_deref(), Some("2.2.8"));
        assert_eq!(p1.disabled_scripts, Vec::<String>::new());
        let mut updated = p1.clone();
        updated.cover = true;
        write_prefs(&td.path, &updated).unwrap();
        let stored1 = read_raw(&td);
        assert_eq!(stored1["cover"], json!(true));
        assert_eq!(stored1["media"], json!(false));
        assert_eq!(stored1["avatar"], json!(true));
        assert_eq!(stored1["skippedVersion"], json!("2.2.8"));
        assert_eq!(stored1["disabled_scripts"], json!([]));
        assert!(stored1.get("parseApi").is_none());
        assert_eq!(
            stored1["futureField"],
            json!({"nested": [1, 2, 3]})
        );
    }

    #[test]
    fn unknown_fields_survive_migration_and_subsequent_writes() {
        let td = TempDir::new("unknown-fields");
        let legacy = json!({
            "media": false,
            "music": false,
            "futureFlag": {"nested": [1, 2, 3]},
            "anotherUnknown": "keep-me",
            "nullUnknown": null
        });
        write_raw(&td, &legacy);
        let mut p = read_prefs(&td.path);
        assert!(!p.media && !p.music);
        let stored = read_raw(&td);
        assert_eq!(stored["futureFlag"], json!({"nested": [1, 2, 3]}));
        assert_eq!(stored["anotherUnknown"], json!("keep-me"));
        assert_eq!(stored["nullUnknown"], json!(null));

        p.music = true;
        p.cover = true;
        p.disabled_scripts = vec!["custom.js".to_string()];
        write_prefs(&td.path, &p).unwrap();
        let stored2 = read_raw(&td);
        assert_eq!(stored2["schemaVersion"], json!(1));
        assert!(!stored2["media"].as_bool().unwrap());
        assert_eq!(stored2["music"], json!(true));
        assert_eq!(stored2["cover"], json!(true));
        assert_eq!(stored2["disabled_scripts"], json!(["custom.js"]));
        assert_eq!(stored2["futureFlag"], json!({"nested": [1, 2, 3]}));
        assert_eq!(stored2["anotherUnknown"], json!("keep-me"));
        assert_eq!(stored2["nullUnknown"], json!(null));
        assert_eq!(read_prefs(&td.path), p);

        // Unknown top-level envelope fields are preserved too.
        let v1 = json!({
            "schemaVersion": 1,
            "topFuture": {"protocol": 2},
            "data": {
                "media": true,
                "music": false,
                "futureFlag": [true, "yes"]
            }
        });
        write_raw(&td, &v1);
        let mut p2 = read_prefs(&td.path);
        p2.skipped_version = Some("2.2.8".to_string());
        write_prefs(&td.path, &p2).unwrap();
        let stored3 = read_raw(&td);
        assert_eq!(stored3["schemaVersion"], json!(1));
        assert_eq!(stored3["topFuture"], json!({"protocol": 2}));
        assert_eq!(stored3["futureFlag"], json!([true, "yes"]));
        assert_eq!(stored3["media"], json!(true));
        assert_eq!(stored3["music"], json!(false));
        assert_eq!(stored3["skippedVersion"], json!("2.2.8"));
        assert_eq!(read_prefs(&td.path), p2);
    }

    #[test]
    fn flat_v1_is_readable_by_the_old_struct_and_future_versions_are_not_overwritten() {
        let td = TempDir::new("downgrade-compatible");
        let p = Prefs {
            media: false,
            music: true,
            cover: true,
            disabled_scripts: vec![],
            save_dir: Some("D:\\Media\\兼容测试".to_string()),
            ..Prefs::default()
        };
        write_prefs(&td.path, &p).unwrap();
        let raw = fs::read_to_string(prefs_path(&td.path)).unwrap();
        let stored: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(stored["schemaVersion"], json!(1));
        assert!(stored.get("data").is_none());
        // v2.2.7 uses the plain Prefs struct without denying unknown fields.
        let old_reader: Prefs = serde_json::from_str(&raw).unwrap();
        assert_eq!(old_reader, p);

        let future = json!({"schemaVersion": 99, "media": false, "futureOnly": true});
        write_raw(&td, &future);
        let before = fs::read_to_string(prefs_path(&td.path)).unwrap();
        assert_eq!(read_prefs(&td.path), Prefs::default());
        assert_eq!(
            fs::read_to_string(prefs_path(&td.path)).unwrap(),
            before,
            "unknown future schema must be left untouched on read"
        );
    }

    #[test]
    fn fullscreen_shortcut_normalizes_and_rejects_plain_typing_keys() {
        assert_eq!(normalize_fullscreen_shortcut("F11").as_deref(), Some("F11"));
        assert_eq!(
            normalize_fullscreen_shortcut("Shift+Alt+Ctrl+KeyF").as_deref(),
            None
        );
        let spec = parse_fullscreen_shortcut("Shift+Alt+Ctrl+F").unwrap();
        assert_eq!(normalize_fullscreen_shortcut("Shift+Alt+Ctrl+F").as_deref(), Some("Ctrl+Alt+Shift+F"));
        assert!(spec.ctrl && spec.alt && spec.shift && spec.vk == b'F' as u16);
        assert_eq!(normalize_fullscreen_shortcut("Alt+Enter").as_deref(), Some("Alt+Enter"));
        assert_eq!(normalize_fullscreen_shortcut("Ctrl+Shift+Space").as_deref(), Some("Ctrl+Shift+Space"));
        assert_eq!(normalize_fullscreen_shortcut("Ctrl+7").as_deref(), Some("Ctrl+7"));
        assert!(parse_fullscreen_shortcut("F1").is_some());
        assert_eq!(parse_fullscreen_shortcut("F24").unwrap().vk, 0x87);
        for invalid in ["", "F", "F0", "F25", "F011", "A", "Shift+A", "7", "Enter", "Space", "Alt+F4", "Ctrl+Ctrl+F", "Ctrl+Alt+Delete"] {
            assert_eq!(normalize_fullscreen_shortcut(invalid), None, "{invalid} must be rejected");
        }
    }

    #[test]
    fn removed_assistant_script_is_not_default_disabled() {
        assert_eq!(DEFAULT_DISABLED_SCRIPTS.len(), 4);
        assert!(!DEFAULT_DISABLED_SCRIPTS.contains(&"18-hide-assistant.js"));
        assert!(DEFAULT_DISABLED_SCRIPTS.contains(&"25-favorites-archive.user.js"));
    }

    #[test]
    fn empty_disabled_scripts_survive_shortcut_only_rpc_roundtrip() {
        let td = TempDir::new("shortcut-keeps-empty-disabled-scripts");
        let p = Prefs {
            disabled_scripts: vec![],
            ..Prefs::default()
        };
        // The host sends this serialization to the page on every document start.
        let mut outgoing = serde_json::to_value(&p).unwrap();
        assert_eq!(outgoing["disabled_scripts"], json!([]));
        // Saving only the fullscreen shortcut clones the page's prefs and sends them back.
        outgoing["fullscreenShortcut"] = json!("Ctrl+Alt+F");
        let request: Prefs = serde_json::from_value(outgoing).unwrap();
        assert!(request.disabled_scripts.is_empty(), "empty list must not become the default-disabled list");
        write_prefs(&td.path, &request).unwrap();
        let loaded = read_prefs(&td.path);
        assert!(loaded.disabled_scripts.is_empty());
        assert_eq!(loaded.fullscreen_shortcut.as_deref(), Some("Ctrl+Alt+F"));
    }

    #[test]
    fn merge_prefs_patch_preserves_omitted_and_clears_explicit_null_or_empty() {
        let cur = Prefs {
            save_dir: Some("D:\\Media\\Douyin".to_string()),
            parse_api: Some("https://parse.example.invalid/v1".to_string()),
            skipped_version: Some("2.7.0".to_string()),
            fullscreen_shortcut: Some("Ctrl+Alt+F".to_string()),
            video_filter_enabled: false,
            disabled_scripts: vec![],
            ..Prefs::default()
        };

        // Omitted optional fields stay preserved; videoFilterEnabled updates cleanly.
        let p1 = merge_prefs_patch(&cur, r#"{"videoFilterEnabled":true}"#).unwrap();
        assert!(p1.video_filter_enabled);
        assert_eq!(p1.save_dir.as_deref(), Some("D:\\Media\\Douyin"));
        assert_eq!(p1.parse_api.as_deref(), Some("https://parse.example.invalid/v1"));
        assert_eq!(p1.skipped_version.as_deref(), Some("2.7.0"));
        assert_eq!(p1.fullscreen_shortcut.as_deref(), Some("Ctrl+Alt+F"));
        assert!(p1.disabled_scripts.is_empty());

        // Explicit null or empty string clears optional fields; malformed field falls back safely.
        let p2 = merge_prefs_patch(
            &p1,
            r#"{"parseApi":"","saveDir":null,"skippedVersion":"","fullscreenShortcut":null,"media":"not-a-bool"}"#,
        )
        .unwrap();
        assert!(p2.parse_api.is_none());
        assert!(p2.save_dir.is_none());
        assert!(p2.skipped_version.is_none());
        assert!(p2.fullscreen_shortcut.is_none());
        assert_eq!(p2.media, p1.media);
    }

    #[test]
    fn cache_cleanup_removes_only_regenerable_caches_and_preserves_user_data() {
        let td = TempDir::new("safe-cache-cleanup");
        let data = td.path.join("data");
        let prof = data.join("webview2-profile");
        let def = prof.join("EBWebView").join("Default");
        for rel in [
            "Cache",
            "Code Cache",
            "GPUCache",
            "DawnGraphiteCache",
            "DawnWebGPUCache",
            "Media Cache",
            "Service Worker/CacheStorage",
            "Service Worker/ScriptCache",
        ] {
            let p = def.join(rel);
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join("blob.bin"), vec![1u8; 1024]).unwrap();
        }
        fs::write(data.join("launcher.log.old"), vec![2u8; 512]).unwrap();
        let net = def.join("Network");
        let ls = def.join("Local Storage");
        let idb = def.join("IndexedDB");
        let ss = def.join("Session Storage");
        let sw_db = def.join("Service Worker/Database");
        for p in [&net, &ls, &idb, &ss, &sw_db] {
            fs::create_dir_all(p).unwrap();
        }
        fs::write(net.join("Cookies"), b"cookie-data").unwrap();
        fs::write(ls.join("leveldb"), b"ls-data").unwrap();
        fs::write(idb.join("archive"), b"idb-data").unwrap();
        fs::write(ss.join("sess"), b"ss-data").unwrap();
        fs::write(sw_db.join("db"), b"sw-db").unwrap();
        fs::write(def.join("Preferences"), b"{}").unwrap();
        fs::write(def.join("Login Data"), b"login").unwrap();
        fs::write(def.join("Web Data"), b"web").unwrap();
        fs::write(data.join("download-preferences.json"), b"{}").unwrap();

        let before = inspect_cache(&data, &prof);
        assert_eq!(before.cleanable_bytes, 8 * 1024 + 512);
        assert!(cleanup_caches_if_requested(&data, &prof, false).is_none());
        assert!(def.join("Cache/blob.bin").exists());

        request_cache_cleanup(&data).unwrap();
        let freed = cleanup_caches_if_requested(&data, &prof, false).unwrap();
        assert_eq!(freed, 8 * 1024 + 512);
        assert!(!data.join(CACHE_CLEANUP_MARKER).exists());
        assert!(!def.join("Cache").exists());
        assert!(!def.join("Code Cache").exists());
        assert!(!def.join("Service Worker/CacheStorage").exists());
        assert!(!data.join("launcher.log.old").exists());
        assert_eq!(fs::read(net.join("Cookies")).unwrap(), b"cookie-data");
        assert_eq!(fs::read(ls.join("leveldb")).unwrap(), b"ls-data");
        assert_eq!(fs::read(idb.join("archive")).unwrap(), b"idb-data");
        assert_eq!(fs::read(ss.join("sess")).unwrap(), b"ss-data");
        assert_eq!(fs::read(sw_db.join("db")).unwrap(), b"sw-db");
        assert!(def.join("Preferences").exists());
        assert!(def.join("Login Data").exists());
        assert!(def.join("Web Data").exists());
        assert!(data.join("download-preferences.json").exists());
        let after = inspect_cache(&data, &prof);
        assert_eq!(after.cleanable_bytes, 0);
        assert_eq!(after.last_cleaned_bytes, Some(8 * 1024 + 512));
    }

    #[test]
    fn accounts_crud_and_legacy_fallback() {
        let mut p = Prefs::default();
        assert_eq!(p.accounts.len(), 1);
        assert_eq!(p.accounts[0].id, DEFAULT_ACCOUNT_ID);
        assert_eq!(p.accounts[0].profile_name, "");
        assert_eq!(p.active_account_id, DEFAULT_ACCOUNT_ID);
        assert_eq!(active_profile_name(&p), "");

        assert!(add_account(&mut p, "   ").is_err());
        let a2 = add_account(&mut p, "  工作号  ").unwrap();
        assert_eq!(a2.name, "工作号");
        assert!(a2.profile_name.starts_with("dwd_acct_"));
        assert!(a2.profile_name.is_ascii());

        let renamed = rename_account(&mut p, &a2.id, "备用大号").unwrap();
        assert_eq!(renamed.name, "备用大号");
        assert!(rename_account(&mut p, &a2.id, "  ").is_err());

        let switched = switch_account(&mut p, &a2.id).unwrap();
        assert_eq!(switched.id, a2.id);
        assert_eq!(p.active_account_id, a2.id);
        assert_eq!(active_profile_name(&p), a2.profile_name);
        assert!(switch_account(&mut p, "nonexistent").is_err());

        assert!(delete_account(&mut p, DEFAULT_ACCOUNT_ID).is_err());
        let (removed, was_active) = delete_account(&mut p, &a2.id).unwrap();
        assert_eq!(removed.id, a2.id);
        assert!(was_active);
        assert_eq!(p.active_account_id, DEFAULT_ACCOUNT_ID);
        assert_eq!(p.accounts.len(), 1);

        // Legacy config without accounts/activeAccountId or with invalid activeAccountId falls back cleanly
        let legacy: Map<String, Value> = serde_json::from_value(json!({
            "media": true,
            "activeAccountId": "ghost_id"
        }))
        .unwrap();
        let loaded = prefs_from_data(&legacy);
        assert_eq!(loaded.accounts.len(), 1);
        assert_eq!(loaded.accounts[0].id, DEFAULT_ACCOUNT_ID);
        assert_eq!(loaded.active_account_id, DEFAULT_ACCOUNT_ID);

        // Invalid profile names (traversal / Default) and duplicate IDs are sanitized
        let dirty = normalize_accounts(vec![
            AccountEntry { id: "a1".into(), name: "  <script>测试超长备注名123456789012345678901234567890".into(), profile_name: "../Default".into() },
            AccountEntry { id: "a1".into(), name: "dup".into(), profile_name: "dwd_dup".into() },
        ]);
        assert_eq!(dirty.len(), 2);
        assert_eq!(dirty[0].id, DEFAULT_ACCOUNT_ID);
        assert!(dirty[1].profile_name.starts_with("dwd_acct_"));
        assert_eq!(dirty[1].name.chars().count(), MAX_ACCOUNT_NAME_CHARS);
    }

    #[test]
    fn auto_clean_cache_pref_persists_and_cache_and_code_cache_sums_only_two_dirs() {
        let cur = Prefs::default();
        assert!(!cur.auto_clean_cache_over_500mb);
        let patched = merge_prefs_patch(&cur, r#"{"autoCleanCacheOver500MB": true}"#).unwrap();
        assert!(patched.auto_clean_cache_over_500mb);

        let td = TempDir::new("cache-threshold");
        let prof = td.path.join("profile");
        let def = prof.join("EBWebView").join("Default");
        fs::create_dir_all(def.join("Cache")).unwrap();
        fs::create_dir_all(def.join("Code Cache")).unwrap();
        fs::create_dir_all(def.join("GPUCache")).unwrap();
        fs::write(def.join("Cache").join("a.bin"), vec![1u8; 1024]).unwrap();
        fs::write(def.join("Code Cache").join("b.bin"), vec![2u8; 2048]).unwrap();
        fs::write(def.join("GPUCache").join("c.bin"), vec![3u8; 4096]).unwrap();

        assert_eq!(cache_and_code_cache_bytes(&prof), 3072);
        let info = inspect_cache(&td.path, &prof);
        assert_eq!(info.cache_and_code_cache_bytes, 3072);
        assert_eq!(info.cleanable_bytes, 7168);
        assert!(!info.exceeds_threshold);
    }
}
