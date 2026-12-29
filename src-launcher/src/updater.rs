// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG

use crate::downloader::{shared_http_client, shared_runtime};
use crate::prefs;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

const REPO: &str = "KaitoEcho/douyin-web-desktop";
const ASSET_NAME: &str = "Douyin-Web-Desktop-Portable.zip";
const SIG_ASSET_NAME: &str = "Douyin-Web-Desktop-Portable.zip.sig";
const UPDATER_PUBLIC_KEY_HEX: &str =
    "086f5c85231584f9ce9e60ab3724c3ccb4c4bbee68301605b352156c098fde76";
const MAX_ASSET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_EXTRACT_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 4000;
const TXN_DIR: &str = ".dwd-update";
const USER_AGENT: &str = concat!("DouyinWebDesktop/", env!("CARGO_PKG_VERSION"));

#[derive(Clone, Serialize, Deserialize)]
struct TxnEntry {
    name: String,
    had_old: bool,
    is_dir: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct Txn {
    state: String,
    from: String,
    to: String,
    entries: Vec<TxnEntry>,
}

struct ReleaseInfo {
    version: String,
    name: String,
    notes: String,
    release_url: String,
    asset_url: String,
    asset_size: u64,
    digest: Option<String>,
    sig_url: Option<String>,
}

pub enum Recovery {
    Continue,
    Exit,
}

fn fetch_latest_release() -> Result<ReleaseInfo, String> {
    let api = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let client = shared_http_client().map_err(|e| format!("检查更新失败：{e}"))?;
    let body = shared_runtime().block_on(async {
        let resp = client
            .get(&api)
            .timeout(Duration::from_secs(20))
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("检查更新失败：{e}"))?;
        let status = resp.status().as_u16();
        if status != 200 {
            return Err(format!("检查更新失败：HTTP {status}"));
        }
        resp.text()
            .await
            .map_err(|e| format!("更新信息读取失败：{e}"))
    })?;
    let v: Value =
        serde_json::from_str(&body).map_err(|e| format!("更新信息解析失败：{e}"))?;
    let tag = v
        .get("tag_name")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if tag.is_empty() {
        return Err("更新信息缺少版本号".into());
    }
    let version = tag.trim_start_matches(['v', 'V']).to_string();
    let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let notes = v.get("body").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let release_url = v
        .get("html_url")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let assets = v
        .get("assets")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();
    let asset = assets
        .iter()
        .find(|a| a.get("name").and_then(|x| x.as_str()) == Some(ASSET_NAME))
        .ok_or_else(|| "最新版本未找到便携包资源".to_string())?;
    let asset_url = asset
        .get("browser_download_url")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    if !asset_url.starts_with("https://github.com/") {
        return Err("更新资源地址不合法".into());
    }
    let asset_size = asset.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
    let digest = asset
        .get("digest")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let sig_url = assets
        .iter()
        .find(|a| a.get("name").and_then(|x| x.as_str()) == Some(SIG_ASSET_NAME))
        .and_then(|a| a.get("browser_download_url").and_then(|x| x.as_str()))
        .map(|s| s.to_string());
    if let Some(u) = &sig_url {
        if !u.starts_with("https://github.com/") {
            return Err("签名资源地址不合法".into());
        }
    }
    Ok(ReleaseInfo {
        version,
        name,
        notes,
        release_url,
        asset_url,
        asset_size,
        digest,
        sig_url,
    })
}

fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let base = s.trim().trim_start_matches(['v', 'V']);
    let base = base.split(['-', '+']).next().unwrap_or(base);
    let parts: Vec<&str> = base.split('.').collect();
    if parts.len() < 3 {
        return None;
    }
    Some((
        parts[0].parse().ok()?,
        parts[1].parse().ok()?,
        parts[2].parse().ok()?,
    ))
}

pub fn is_release_newer(latest: &str) -> bool {
    is_newer(latest, env!("CARGO_PKG_VERSION")).unwrap_or(false)
}

fn is_newer(latest: &str, current: &str) -> Result<bool, String> {
    let l = parse_version(latest).ok_or_else(|| format!("无法解析最新版本号：{latest}"))?;
    let c = parse_version(current).ok_or_else(|| format!("无法解析当前版本号：{current}"))?;
    Ok(l > c)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn verify_release_signature(zip: &[u8], sig_b64: &str) -> Result<(), String> {
    let sig_bytes = base64::engine::general_purpose::STANDARD
        .decode(sig_b64.trim())
        .map_err(|e| format!("更新签名格式无效：{e}"))?;
    if sig_bytes.len() != 64 {
        return Err("更新签名长度无效".into());
    }
    let sig_arr: [u8; 64] = sig_bytes
        .as_slice()
        .try_into()
        .map_err(|_| "更新签名长度无效".to_string())?;
    let sig = Signature::from_bytes(&sig_arr);
    let pk_bytes = hex::decode(UPDATER_PUBLIC_KEY_HEX).map_err(|e| format!("公钥解析失败：{e}"))?;
    let pk_arr: [u8; 32] = pk_bytes
        .as_slice()
        .try_into()
        .map_err(|_| "公钥长度无效".to_string())?;
    let vk = VerifyingKey::from_bytes(&pk_arr).map_err(|e| format!("公钥无效：{e}"))?;
    vk.verify_strict(zip, &sig)
        .map_err(|_| "更新包签名校验失败，已取消更新".to_string())
}

fn record_error(data_dir: &Path, msg: &str) {
    let _ = fs::create_dir_all(data_dir);
    let _ = fs::write(data_dir.join("update-error.txt"), msg);
    prefs::log_line(data_dir, &format!("[update] error: {msg}"));
}

fn cleanup_dir(dir: &Path) {
    let _ = fs::remove_dir_all(dir);
}

fn txn_dir(target: &Path) -> PathBuf {
    target.join(TXN_DIR)
}

fn state_path(target: &Path) -> PathBuf {
    txn_dir(target).join("state.json")
}

fn load_txn(target: &Path) -> Option<Txn> {
    let raw = fs::read_to_string(state_path(target)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_txn(target: &Path, txn: &Txn) -> Result<(), String> {
    fs::create_dir_all(txn_dir(target)).map_err(|e| format!("写入更新状态失败：{e}"))?;
    let raw = serde_json::to_string_pretty(txn).map_err(|e| e.to_string())?;
    let tmp = txn_dir(target).join("state.json.tmp");
    fs::write(&tmp, raw).map_err(|e| format!("写入更新状态失败：{e}"))?;
    fs::rename(&tmp, state_path(target)).map_err(|e| format!("写入更新状态失败：{e}"))?;
    Ok(())
}

pub fn check_update() -> Value {
    let result = fetch_latest_release().and_then(|r| {
        let has = is_newer(&r.version, env!("CARGO_PKG_VERSION"))?;
        Ok(json!({
            "ok": true,
            "current": env!("CARGO_PKG_VERSION"),
            "latest": r.version,
            "hasUpdate": has,
            "signed": r.sig_url.is_some(),
            "name": r.name,
            "notes": r.notes,
            "releaseUrl": r.release_url
        }))
    });
    match result {
        Ok(v) => v,
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

fn download_bytes(url: &str, expected_size: u64, timeout_secs: u64) -> Result<Vec<u8>, String> {
    let client = shared_http_client().map_err(|e| format!("下载失败：{e}"))?;
    let data = shared_runtime().block_on(async {
        let mut resp = client
            .get(url)
            .timeout(Duration::from_secs(timeout_secs))
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .send()
            .await
            .map_err(|e| format!("下载失败：{e}"))?;
        let status = resp.status().as_u16();
        if status != 200 {
            return Err(format!("下载失败：HTTP {status}"));
        }
        let mut buf = Vec::with_capacity((expected_size as usize).min(8 * 1024 * 1024));
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("读取更新包失败：{e}"))?
        {
            if (buf.len() as u64).saturating_add(chunk.len() as u64) > MAX_ASSET_BYTES {
                return Err("更新包超过大小上限".into());
            }
            buf.extend_from_slice(&chunk);
        }
        Ok(buf)
    })?;
    if expected_size > 0 && data.len() as u64 != expected_size {
        return Err("更新包大小与发布信息不一致".into());
    }
    Ok(data)
}

fn download_with_retry(url: &str, expected_size: u64) -> Result<Vec<u8>, String> {
    download_with_retry_opts(url, expected_size, 120, 3, 600)
}

fn download_signature(url: &str) -> Result<Vec<u8>, String> {
    download_with_retry_opts(url, 0, 30, 4, 800)
}

fn download_with_retry_opts(
    url: &str,
    expected_size: u64,
    timeout_secs: u64,
    attempts: u32,
    base_delay_ms: u64,
) -> Result<Vec<u8>, String> {
    let mut last_err = String::from("下载失败");
    for attempt in 0..attempts {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(base_delay_ms * (1u64 << (attempt - 1))));
        }
        match download_bytes(url, expected_size, timeout_secs) {
            Ok(data) => return Ok(data),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

fn extract_zip(zip_path: &Path, stage: &Path) -> Result<(), String> {
    fs::create_dir_all(stage).map_err(|e| format!("创建解压目录失败：{e}"))?;
    let file = File::open(zip_path).map_err(|e| format!("打开更新包失败：{e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("更新包损坏，无法解压：{e}"))?;
    let mut total: u64 = 0;
    let mut count: usize = 0;
    for i in 0..archive.len() {
        count += 1;
        if count > MAX_ENTRIES {
            return Err("更新包文件数量异常，已取消更新".into());
        }
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取更新包条目失败：{e}"))?;
        let relpath = entry
            .enclosed_name()
            .ok_or_else(|| "更新包含非法路径，已取消更新".to_string())?;
        if relpath.components().any(|c| {
            matches!(
                c,
                Component::RootDir | Component::Prefix(_) | Component::ParentDir
            )
        }) {
            return Err("更新包含非法路径，已取消更新".into());
        }
        let is_protected = |c: Component<'_>| {
            let s = c.as_os_str().to_string_lossy();
            s.eq_ignore_ascii_case("data") || s.eq_ignore_ascii_case(TXN_DIR)
        };
        let mut comps = relpath.components();
        if comps.next().map(is_protected).unwrap_or(false)
            || comps.next().map(is_protected).unwrap_or(false)
        {
            return Err("更新包包含受保护目录，已取消更新".into());
        }
        let out_path = stage.join(&relpath);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败：{e}"))?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
        let mut out = File::create(&out_path).map_err(|e| format!("写入文件失败：{e}"))?;
        let remaining = MAX_EXTRACT_BYTES.saturating_sub(total);
        let copied = io::copy(&mut (&mut entry).take(remaining + 1), &mut out)
            .map_err(|e| format!("解压文件失败：{e}"))?;
        total += copied;
        if total > MAX_EXTRACT_BYTES {
            return Err("更新包解压后超过大小上限，已取消更新".into());
        }
        out.flush().map_err(|e| format!("写入文件失败：{e}"))?;
    }
    unwrap_single_top_dir(stage)?;
    Ok(())
}

/// If an archive wraps all files in a single top-level directory (e.g. `DouyinWebDesktop/`),
/// hoist its contents up into `stage` so downstream staging/copy logic handles both layouts.
fn unwrap_single_top_dir(stage: &Path) -> Result<(), String> {
    if stage.join("DouyinLaunch.exe").is_file() {
        return Ok(());
    }
    let entries: Vec<PathBuf> = fs::read_dir(stage)
        .map_err(|e| format!("读取解压目录失败：{e}"))?
        .flatten()
        .map(|e| e.path())
        .collect();
    if entries.len() != 1 || !entries[0].is_dir() {
        return Ok(());
    }
    let wrapper = &entries[0];
    if !wrapper.join("DouyinLaunch.exe").is_file() {
        return Ok(());
    }
    let tmp_wrapper = stage.join(".unwrap-tmp");
    fs::rename(wrapper, &tmp_wrapper).map_err(|e| format!("暂存顶层目录失败：{e}"))?;
    let children: Vec<(String, PathBuf)> = fs::read_dir(&tmp_wrapper)
        .map_err(|e| format!("读取顶层目录失败：{e}"))?
        .flatten()
        .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
        .collect();
    for (name, src) in children {
        let dst = stage.join(&name);
        fs::rename(&src, &dst).map_err(|e| format!("展开更新目录失败：{e}"))?;
    }
    let _ = fs::remove_dir(&tmp_wrapper);
    Ok(())
}

fn remove_path(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(p),
        Ok(_) => fs::remove_file(p),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

fn copy_path(src: &Path, dst: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(src)?;
    if meta.is_dir() {
        fs::create_dir_all(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_path(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
    }
    Ok(())
}

fn move_path(src: &Path, dst: &Path) -> io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            copy_path(src, dst)?;
            remove_path(src)?;
            Ok(())
        }
    }
}

fn backup_file(src: &Path, backup: &Path) -> Result<(), String> {
    if let Some(parent) = backup.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建备份目录失败：{e}"))?;
    }
    let tmp = backup.with_extension("bak-tmp");
    let _ = fs::remove_file(&tmp);
    fs::copy(src, &tmp).map_err(|e| format!("备份 {} 失败：{e}", src.display()))?;
    fs::rename(&tmp, backup).map_err(|e| format!("写入备份 {} 失败：{e}", backup.display()))?;
    Ok(())
}

fn replace_file(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(src, dst).map_err(|e| format!("替换 {} 失败：{e}", dst.display()))?;
            fs::remove_file(src).map_err(|e| format!("清理临时文件失败：{e}"))?;
            Ok(())
        }
    }
}

fn rollback_files(target: &Path, txn: &Txn) -> Result<(), String> {
    let backup = txn_dir(target).join("backup");
    for entry in txn.entries.iter().rev() {
        let bak = backup.join(&entry.name);
        let dst = target.join(&entry.name);
        if bak.exists() {
            remove_path(&dst).map_err(|e| format!("清理 {} 失败：{e}", entry.name))?;
            move_path(&bak, &dst).map_err(|e| format!("恢复 {} 失败：{e}", entry.name))?;
        } else if !entry.had_old {
            remove_path(&dst).map_err(|e| format!("清理 {} 失败：{e}", entry.name))?;
        }
    }
    Ok(())
}

fn rollback_and_finalize(target: &Path, txn: &mut Txn) -> Result<(), String> {
    match rollback_files(target, txn) {
        Ok(()) => {
            let _ = fs::remove_dir_all(txn_dir(target));
            Ok(())
        }
        Err(e) => {
            txn.state = "rollback_failed".into();
            let _ = save_txn(target, txn);
            Err(format!(
                "回滚失败：{e}；旧版备份保留在 {}",
                txn_dir(target).join("backup").display()
            ))
        }
    }
}

fn apply_transaction(target: &Path) -> Result<(), String> {
    let mut txn = load_txn(target).ok_or_else(|| "更新状态缺失".to_string())?;
    if txn.state != "prepared" && txn.state != "applying" {
        return Err(format!("更新状态异常：{}", txn.state));
    }
    let dir = txn_dir(target);
    let stage = dir.join("stage");
    let backup = dir.join("backup");
    fs::create_dir_all(&backup).map_err(|e| format!("创建备份目录失败：{e}"))?;
    txn.state = "applying".into();
    save_txn(target, &txn)?;

    let result = (|| -> Result<(), String> {
        for entry in &txn.entries {
            let src = stage.join(&entry.name);
            let dst = target.join(&entry.name);
            if !src.exists() {
                return Err(format!("更新文件缺失：{}", entry.name));
            }
            let bak = backup.join(&entry.name);
            if entry.had_old {
                if entry.is_dir {
                    if bak.exists() {
                        remove_path(&bak).map_err(|e| format!("清理旧备份失败：{e}"))?;
                    }
                    move_path(&dst, &bak).map_err(|e| format!("备份 {} 失败：{e}", entry.name))?;
                    move_path(&src, &dst).map_err(|e| format!("写入 {} 失败：{e}", entry.name))?;
                } else {
                    backup_file(&dst, &bak)
                        .map_err(|e| format!("备份 {} 失败：{e}", entry.name))?;
                    if entry.name.eq_ignore_ascii_case("DouyinLaunch.exe") {
                        // 程序本体只做原子 rename（带短暂重试抵御杀软扫描锁）；不做可能截断目标 exe 的 copy 回退，
                        // 失败时保留旧 exe 与完整备份。
                        let mut last_err = None;
                        for attempt in 0..6 {
                            if attempt > 0 {
                                std::thread::sleep(Duration::from_millis(200));
                            }
                            match fs::rename(&src, &dst) {
                                Ok(()) => {
                                    last_err = None;
                                    break;
                                }
                                Err(e) => last_err = Some(e),
                            }
                        }
                        if let Some(e) = last_err {
                            return Err(format!("替换 {} 失败：{e}", entry.name));
                        }
                    } else {
                        replace_file(&src, &dst)
                            .map_err(|e| format!("替换 {} 失败：{e}", entry.name))?;
                    }
                }
            } else {
                move_path(&src, &dst).map_err(|e| format!("写入 {} 失败：{e}", entry.name))?;
            }
        }
        if !target.join("DouyinLaunch.exe").is_file() {
            return Err("替换后未找到新程序".into());
        }
        Ok(())
    })();

    if let Err(e) = result {
        return match rollback_and_finalize(target, &mut txn) {
            Ok(()) => Err(e),
            Err(re) => Err(format!("{e}；{re}")),
        };
    }
    txn.state = "applied".into();
    save_txn(target, &txn)?;
    let _ = fs::remove_dir_all(&stage);
    Ok(())
}

fn spawn_update_helper(exe_src: &Path, args: &[String]) -> Result<(), String> {
    let helper_dir = std::env::temp_dir().join(format!(
        "DouyinWebDesktopUpdater-{}",
        std::process::id()
    ));
    if helper_dir.exists() {
        let _ = fs::remove_dir_all(&helper_dir);
    }
    fs::create_dir_all(&helper_dir).map_err(|e| format!("创建更新程序目录失败：{e}"))?;
    let updater_exe = helper_dir.join("DouyinLaunch.exe");
    fs::copy(exe_src, &updater_exe).map_err(|e| format!("准备更新程序失败：{e}"))?;
    let mut cmd = Command::new(&updater_exe);
    for a in args {
        cmd.arg(a);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.spawn().map_err(|e| format!("启动更新程序失败：{e}"))?;
    Ok(())
}

fn prefetch_update_for_release(data_dir: &Path, rel: &ReleaseInfo) -> Result<(), String> {
    if !is_newer(&rel.version, env!("CARGO_PKG_VERSION"))? {
        return Err("已是最新版本".into());
    }
    let sig_url = rel
        .sig_url
        .clone()
        .ok_or_else(|| "该版本未提供更新签名".to_string())?;
    let expected = rel
        .digest
        .as_deref()
        .and_then(|s| s.strip_prefix("sha256:"))
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| s.len() == 64)
        .ok_or_else(|| "发布资源缺少 SHA256 校验值".to_string())?;
    if rel.asset_size == 0 || rel.asset_size > MAX_ASSET_BYTES {
        return Err("安装包大小异常".into());
    }
    let data = download_with_retry(&rel.asset_url, rel.asset_size)?;
    if sha256_hex(&data) != expected {
        return Err("更新包 SHA256 校验失败".into());
    }
    let sig_b64 = download_signature(&sig_url)?;
    let sig_text = String::from_utf8(sig_b64).map_err(|_| "更新签名不是有效文本".to_string())?;
    verify_release_signature(&data, &sig_text)?;
    let cache_dir = data_dir.join("update-cache");
    fs::create_dir_all(&cache_dir).map_err(|e| format!("写入更新缓存失败：{e}"))?;
    let target = cache_dir.join(format!("{}.zip", rel.version));
    let tmp = cache_dir.join(format!("{}.zip.tmp", rel.version));
    fs::write(&tmp, &data).map_err(|e| format!("写入更新缓存失败：{e}"))?;
    fs::rename(&tmp, &target).map_err(|e| format!("写入更新缓存失败：{e}"))?;
    if let Ok(entries) = fs::read_dir(&cache_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.ends_with(".zip") && name != format!("{}.zip", rel.version) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

pub fn background_check_and_prefetch(data_dir: &Path) {
    let stamp = data_dir.join("update-check.json");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(raw) = fs::read_to_string(&stamp) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            let ts = v.get("ts").and_then(|x| x.as_u64()).unwrap_or(0);
            if now.saturating_sub(ts) < 86400 {
                return;
            }
        }
    }
    let mut out = json!({ "ts": now, "hasUpdate": false });
    if let Ok(rel) = fetch_latest_release() {
        let newer = is_newer(&rel.version, env!("CARGO_PKG_VERSION")).unwrap_or(false);
        let signed = rel.sig_url.is_some();
        let skipped = prefs::read_prefs(data_dir).skipped_version;
        let skipped_this = skipped.as_deref() == Some(rel.version.as_str());
        let mut prefetched = false;
        if newer && signed && !skipped_this {
            prefetched = prefetch_update_for_release(data_dir, &rel).is_ok();
        }
        out = json!({
            "ts": now,
            "latest": rel.version,
            "hasUpdate": newer && !skipped_this,
            "signed": signed,
            "prefetched": prefetched,
            "name": rel.name,
            "notes": rel.notes
        });
    }
    let _ = fs::create_dir_all(data_dir);
    let _ = fs::write(&stamp, out.to_string());
}

pub fn prepare_update(data_dir: &Path) -> Result<Value, String> {
    let current_exe = std::env::current_exe().map_err(|e| format!("无法定位当前程序：{e}"))?;
    let target_dir = current_exe
        .parent()
        .ok_or_else(|| "无法定位程序目录".to_string())?
        .to_path_buf();
    let rel = fetch_latest_release()?;
    if !is_newer(&rel.version, env!("CARGO_PKG_VERSION"))? {
        return Err(format!("已是最新版本 v{}", env!("CARGO_PKG_VERSION")));
    }
    let sig_url = rel
        .sig_url
        .clone()
        .ok_or_else(|| "该版本未提供更新签名，已取消自动更新，请手动下载".to_string())?;
    let expected = rel
        .digest
        .as_deref()
        .and_then(|s| s.strip_prefix("sha256:"))
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| s.len() == 64)
        .ok_or_else(|| "发布资源缺少 SHA256 校验值，已取消自动更新".to_string())?;
    if rel.asset_size == 0 || rel.asset_size > MAX_ASSET_BYTES {
        return Err("安装包大小异常，已取消更新".into());
    }
    if !target_dir.is_dir() {
        return Err("无法定位安装目录".into());
    }
    let dir = txn_dir(&target_dir);
    if dir.exists() {
        // 下载阶段失败可能留下空的 .dwd-update（没有事务状态文件），
        // 这不代表已开始替换文件，清理后允许直接重试，无需重启。
        if !state_path(&target_dir).exists() {
            cleanup_dir(&dir);
        }
        if dir.exists() {
            return Err("检测到未完成的更新，请重启程序后再试".into());
        }
    }
    let _ = fs::remove_file(data_dir.join("update-error.txt"));
    fs::create_dir_all(&dir).map_err(|e| format!("安装目录不可写，无法自动更新：{e}"))?;

    let result = (|| -> Result<Value, String> {
        let zip_path = dir.join("package.zip");
        let cache_path = data_dir.join("update-cache").join(format!("{}.zip", rel.version));
        let cached = fs::read(&cache_path)
            .ok()
            .filter(|d| d.len() as u64 == rel.asset_size && sha256_hex(d) == expected);
        let data = match cached {
            Some(d) => d,
            None => download_with_retry(&rel.asset_url, rel.asset_size)?,
        };
        let actual = sha256_hex(&data);
        if actual != expected {
            return Err("更新包 SHA256 校验失败，已取消更新".into());
        }
        let sig_b64 = download_signature(&sig_url)
            .map_err(|e| format!("下载更新签名失败：{e}"))?;
        let sig_text = String::from_utf8(sig_b64).map_err(|_| "更新签名不是有效文本".to_string())?;
        verify_release_signature(&data, &sig_text)?;
        fs::write(&zip_path, &data).map_err(|e| format!("保存更新包失败：{e}"))?;
        drop(data);

        let stage = dir.join("stage");
        extract_zip(&zip_path, &stage)?;
        if !stage.join("DouyinLaunch.exe").is_file()
            || !stage.join("app").join("userscripts").is_dir()
        {
            return Err("更新包结构不正确，已取消更新".into());
        }
        let mut entries: Vec<TxnEntry> = Vec::new();
        for entry in fs::read_dir(&stage).map_err(|e| format!("读取更新目录失败：{e}"))? {
            let entry = entry.map_err(|e| format!("读取更新目录失败：{e}"))?;
            let name = entry.file_name().to_string_lossy().to_string();
            if name == "." || name == ".." || name.eq_ignore_ascii_case("data") {
                continue;
            }
            let meta = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
            entries.push(TxnEntry {
                had_old: target_dir.join(&name).exists(),
                name,
                is_dir: meta.is_dir(),
            });
        }
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        if let Some(pos) = entries
            .iter()
            .position(|e| e.name.eq_ignore_ascii_case("DouyinLaunch.exe"))
        {
            let exe = entries.remove(pos);
            entries.push(exe);
        }
        let txn = Txn {
            state: "prepared".into(),
            from: env!("CARGO_PKG_VERSION").to_string(),
            to: rel.version.clone(),
            entries,
        };
        save_txn(&target_dir, &txn)?;

        spawn_update_helper(
            &stage.join("DouyinLaunch.exe"),
            &[
                "--apply-update".into(),
                target_dir.to_string_lossy().to_string(),
                std::process::id().to_string(),
                data_dir.to_string_lossy().to_string(),
            ],
        )?;
        prefs::log_line(
            data_dir,
            &format!("[update] staged v{} target={}", rel.version, target_dir.display()),
        );
        Ok(json!({
            "ok": true,
            "version": rel.version,
            "restarting": true
        }))
    })();

    if result.is_err() {
        cleanup_dir(&dir);
    }
    result
}

pub fn wait_for_pid(pid: u32, timeout_ms: u32) -> bool {
    if pid == 0 {
        return true;
    }
    unsafe {
        match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            Ok(handle) => {
                let r = WaitForSingleObject(handle, timeout_ms);
                let _ = CloseHandle(handle);
                r == WAIT_OBJECT_0
            }
            Err(_) => true,
        }
    }
}

fn launch_target(target: &Path) {
    let exe = target.join("DouyinLaunch.exe");
    if exe.is_file() {
        let _ = Command::new(exe).current_dir(target).spawn();
    }
}

pub fn run_apply_update(args: &[String]) -> i32 {
    let mut positional: Vec<String> = Vec::new();
    let mut restart = true;
    for a in args {
        if a == "--apply-update" {
            continue;
        }
        if a == "--no-restart" {
            restart = false;
            continue;
        }
        positional.push(a.clone());
    }
    if positional.len() < 2 {
        return 2;
    }
    let target = PathBuf::from(&positional[0]);
    let wait_pid: u32 = positional[1].parse().unwrap_or(0);
    let data_dir = positional
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| target.join("data"));
    if !target.is_dir() {
        return 3;
    }
    if !wait_for_pid(wait_pid, 30_000) {
        return 4;
    }
    std::thread::sleep(Duration::from_millis(300));
    match apply_transaction(&target) {
        Ok(()) => {
            if restart {
                let exe = target.join("DouyinLaunch.exe");
                match Command::new(&exe).current_dir(&target).spawn() {
                    Ok(_) => 0,
                    Err(e) => {
                        record_error(&data_dir, &format!("启动新版本失败：{e}"));
                        if let Some(mut t) = load_txn(&target) {
                            match rollback_and_finalize(&target, &mut t) {
                                Ok(()) => launch_target(&target),
                                Err(re) => record_error(
                                    &data_dir,
                                    &format!("启动新版本失败且回滚失败：{re}"),
                                ),
                            }
                        }
                        1
                    }
                }
            } else {
                0
            }
        }
        Err(e) => {
            let rollback_failed = load_txn(&target)
                .map(|t| t.state == "rollback_failed")
                .unwrap_or(false);
            record_error(&data_dir, &e);
            if restart && !rollback_failed {
                launch_target(&target);
            }
            1
        }
    }
}

pub fn run_rollback_update(args: &[String]) -> i32 {
    let mut positional: Vec<String> = Vec::new();
    let mut restart = true;
    for a in args {
        if a == "--rollback-update" {
            continue;
        }
        if a == "--no-restart" {
            restart = false;
            continue;
        }
        positional.push(a.clone());
    }
    if positional.len() < 2 {
        return 2;
    }
    let target = PathBuf::from(&positional[0]);
    let wait_pid: u32 = positional[1].parse().unwrap_or(0);
    let data_dir = positional
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| target.join("data"));
    if !target.is_dir() {
        return 3;
    }
    if !wait_for_pid(wait_pid, 30_000) {
        return 4;
    }
    std::thread::sleep(Duration::from_millis(300));
    let ok = match load_txn(&target) {
        Some(mut txn) => rollback_and_finalize(&target, &mut txn).is_ok(),
        None => false,
    };
    record_error(
        &data_dir,
        if ok {
            "新版本启动未确认，已自动回滚到上一个版本"
        } else {
            "新版本启动未确认，自动回滚失败；旧版备份已保留在 .dwd-update/backup"
        },
    );
    if restart && ok {
        launch_target(&target);
    }
    if ok {
        0
    } else {
        1
    }
}

fn spawn_rollback_helper(target: &Path, data_dir: &Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位当前程序：{e}"))?;
    spawn_update_helper(
        &exe,
        &[
            "--rollback-update".into(),
            target.to_string_lossy().to_string(),
            std::process::id().to_string(),
            data_dir.to_string_lossy().to_string(),
        ],
    )
}

pub fn recover_on_startup(target: &Path, data_dir: &Path) -> Recovery {
    let dir = txn_dir(target);
    if !dir.exists() {
        return Recovery::Continue;
    }
    let txn = match load_txn(target) {
        Some(t) => t,
        None => {
            let backup_dir = dir.join("backup");
            if !state_path(target).exists() || !backup_dir.exists() {
                prefs::log_line(data_dir, "[update] 更新状态文件损坏且无备份，已清理残留目录");
                cleanup_dir(&dir);
            } else {
                prefs::log_line(data_dir, "[update] 更新状态文件损坏，已保留备份目录");
            }
            return Recovery::Continue;
        }
    };
    let cur = env!("CARGO_PKG_VERSION");
    match txn.state.as_str() {
        "prepared" => {
            let _ = fs::remove_dir_all(&dir);
            Recovery::Continue
        }
        "applying" | "applied" if cur == txn.to => {
            let mut t = txn.clone();
            t.state = "booting".into();
            if save_txn(target, &t).is_err() {
                prefs::log_line(data_dir, "[update] 无法写入启动确认状态");
            }
            Recovery::Continue
        }
        "applying" | "applied" => {
            prefs::log_line(data_dir, "[update] 恢复未完成的替换操作");
            let mut t = txn.clone();
            if let Err(e) = rollback_and_finalize(target, &mut t) {
                record_error(data_dir, &e);
            }
            Recovery::Continue
        }
        "booting" if cur == txn.to => match spawn_rollback_helper(target, data_dir) {
            Ok(()) => Recovery::Exit,
            Err(e) => {
                prefs::log_line(data_dir, &format!("[update] 启动回滚程序失败：{e}"));
                record_error(data_dir, &format!("启动回滚程序失败：{e}"));
                Recovery::Continue
            }
        },
        "booting" => {
            let mut t = txn.clone();
            if let Err(e) = rollback_and_finalize(target, &mut t) {
                record_error(data_dir, &e);
            }
            Recovery::Continue
        }
        "rollback_failed" => {
            if cur == txn.to {
                match spawn_rollback_helper(target, data_dir) {
                    Ok(()) => Recovery::Exit,
                    Err(e) => {
                        record_error(data_dir, &format!("重试回滚失败：{e}"));
                        Recovery::Continue
                    }
                }
            } else {
                let mut t = txn.clone();
                if let Err(e) = rollback_and_finalize(target, &mut t) {
                    record_error(data_dir, &e);
                }
                Recovery::Continue
            }
        }
        _ => Recovery::Continue,
    }
}

pub fn confirm_boot(target: &Path, data_dir: &Path) {
    if let Some(txn) = load_txn(target) {
        if (txn.state == "booting" || txn.state == "applied")
            && txn.to == env!("CARGO_PKG_VERSION")
        {
            let _ = fs::remove_dir_all(txn_dir(target));
            let _ = fs::remove_file(data_dir.join("update-error.txt"));
            let _ = fs::remove_file(data_dir.join("update-check.json"));
            let _ = fs::remove_dir_all(data_dir.join("update-cache"));
        }
    }
}

pub fn cleanup_stale_temp() {
    let tmp = std::env::temp_dir();
    let Ok(entries) = fs::read_dir(&tmp) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("DouyinWebDesktopUpdate-")
            && !name.starts_with("DouyinWebDesktopUpdater-")
        {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let old = meta
            .modified()
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d.as_secs() > 3600)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_release_signature() {
        let msg = b"dwd-update-selftest";
        let sig = "2Nv9korkfRxRAeAhMYYgemgKAu33RB/XTv9LjAIw3a7nT4iv6tLygwjitQDFv7h7k6Op4ZJ1NKJB4yBTqHIgDg==";
        assert!(verify_release_signature(msg, sig).is_ok());
        assert!(verify_release_signature(b"dwd-update-selftest!", sig).is_err());
    }
}
