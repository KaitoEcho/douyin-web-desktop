// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod downloader;
mod live_recorder;
mod prefs;
mod updater;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicPtr, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_COLOR_NONE,
    DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DEFAULT, DWMWCP_DONOTROUND, DWM_WINDOW_CORNER_PREFERENCE,
};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateFontW, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint, FillRect,
    GetMonitorInfoW, InvalidateRect, MonitorFromRect, MonitorFromWindow, SelectObject, SetBkMode,
    SetTextColor, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH,
    DT_CENTER, DT_SINGLELINE, DT_VCENTER, FF_DONTCARE, FW_NORMAL, HBRUSH, MONITORINFO,
    MONITOR_DEFAULTTONEAREST, OUT_DEFAULT_PRECIS, PAINTSTRUCT, TRANSPARENT,
};
use windows::Win32::System::Com::*;
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, ShellExecuteW, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS,
    SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::*;

const WINDOW_CLASS: PCWSTR = w!("DouyinWebDesktopWindow");
const WINDOW_TITLE: PCWSTR = w!("抖音（非官方）");
const TARGET_URL: &str = "https://www.douyin.com/?recommend=1";
const WM_APP_POST_JSON: u32 = WM_APP + 1;
const WM_APP_PIP_WHEEL: u32 = WM_APP + 2;
const WM_DWD_SWITCH_ACCOUNT: u32 = WM_APP + 21;
const WM_DWD_INJECT_SCRIPT: u32 = WM_APP + 22;
const WM_DWD_FALLBACK_T1: u32 = WM_APP + 23;
const PIP_PIN_TIMER_ID: usize = 0x4450;
const SPLASH_HIDE_TIMER_ID: usize = 0x4451;
const SPLASH_CONTENT_DELAY_MS: u32 = 120;
const SPLASH_FALLBACK_MS: u32 = 6000;
const PIP_PIN_MAX_HOLD_MS: u64 = 8000;
const PIP_PIN_RELEASE_GRACE_MS: u64 = 1200;
static TRACE_T0: OnceLock<Instant> = OnceLock::new();
static WEBVIEW_BROWSER_PID: AtomicU32 = AtomicU32::new(0);
static PIP_MONOTONIC_T0: OnceLock<Instant> = OnceLock::new();
static PIP_MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
static PIP_WHEEL_HOOK: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
static PIP_LAST_WHEEL_TICK: AtomicU64 = AtomicU64::new(0);
static PIP_LAST_CLICK_MS: AtomicU64 = AtomicU64::new(0);
static PIP_LAST_CLICK_CLOSE_CORNER: AtomicBool = AtomicBool::new(false);
static LAST_RENDER_CRASH_MS: AtomicU64 = AtomicU64::new(0);
static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

struct UpdateInProgressGuard;
impl Drop for UpdateInProgressGuard {
    fn drop(&mut self) {
        UPDATE_IN_PROGRESS.store(false, Ordering::Release);
    }
}

fn monotonic_ms() -> u64 {
    PIP_MONOTONIC_T0
        .get_or_init(Instant::now)
        .elapsed()
        .as_millis() as u64
}

fn uninstall_pip_wheel_hook() {
    let raw = PIP_WHEEL_HOOK.swap(std::ptr::null_mut(), Ordering::AcqRel);
    if !raw.is_null() {
        unsafe {
            let _ = UnhookWindowsHookEx(HHOOK(raw));
        }
    }
}

unsafe extern "system" fn pip_mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let mut consumed = false;
    if code >= 0 && (wparam.0 as u32 == WM_MOUSEWHEEL || wparam.0 as u32 == WM_LBUTTONUP) {
        let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
        let main_hwnd = PIP_MAIN_HWND.load(Ordering::Relaxed);
        if main_hwnd != 0 {
            // O(1) PID match against cached ICoreWebView2::BrowserProcessId() — no Toolhelp32
            // snapshot inside WH_MOUSE_LL, avoiding LowLevelHooksTimeout stalls.
            if let Some(pip) = owned_visible_pip_window() {
                let hit = unsafe { WindowFromPoint(info.pt) };
                let mut rect = RECT::default();
                if !hit.0.is_null()
                    && unsafe { GetAncestor(hit, GA_ROOT) } == pip
                    && GetWindowRect(pip, &mut rect).is_ok()
                {
                    let inside = info.pt.x >= rect.left
                        && info.pt.x <= rect.right
                        && info.pt.y >= rect.top
                        && info.pt.y <= rect.bottom;
                    if inside {
                        if wparam.0 as u32 == WM_LBUTTONUP {
                            // Passively record whether a click on the PiP window landed in
                            // Chromium's top-right Close (X) corner vs Back-to-Tab area.
                            // Scale close-corner size gently for 150%-200% DPI physical rects.
                            let min_side = (rect.right - rect.left).min(rect.bottom - rect.top);
                            let close_box = (min_side / 4).clamp(64, 110);
                            let in_close_corner = info.pt.x >= rect.right - close_box
                                && info.pt.y <= rect.top + close_box;
                            PIP_LAST_CLICK_CLOSE_CORNER.store(in_close_corner, Ordering::Relaxed);
                            PIP_LAST_CLICK_MS.store(monotonic_ms().max(1), Ordering::Release);
                        } else {
                            let delta = ((info.mouseData >> 16) as u16 as i16) as i32;
                            if delta != 0 {
                                // Chromium's native PiP overlay resets its 2.5s controls auto-hide
                                // timer on every wheel event. Swallow the wheel after handling it
                                // here so continuous scrolling doesn't keep the controls scrim
                                // (about 40% black over the whole PiP frame) alive.
                                consumed = true;
                                let now = monotonic_ms();
                                let last = PIP_LAST_WHEEL_TICK.load(Ordering::Relaxed);
                                if now.saturating_sub(last) >= 650 {
                                    PIP_LAST_WHEEL_TICK.store(now, Ordering::Relaxed);
                                    let dir: usize = if delta > 0 { 1 } else { usize::MAX };
                                    let _ = PostMessageW(
                                        Some(HWND(main_hwnd as *mut core::ffi::c_void)),
                                        WM_APP_PIP_WHEEL,
                                        WPARAM(dir),
                                        LPARAM(0),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if consumed {
        return LRESULT(1);
    }
    CallNextHookEx(None, code, wparam, lparam)
}

fn install_pip_wheel_hook() -> i32 {
    if !PIP_WHEEL_HOOK.load(Ordering::Acquire).is_null() {
        return 0;
    }
    let hmod = unsafe { GetModuleHandleW(None).unwrap_or_default() };
    match unsafe {
        SetWindowsHookExW(
            WH_MOUSE_LL,
            Some(pip_mouse_hook),
            Some(HINSTANCE(hmod.0)),
            0,
        )
    } {
        Ok(hook) => {
            PIP_WHEEL_HOOK.store(hook.0, Ordering::Release);
            0
        }
        Err(e) => {
            PIP_WHEEL_HOOK.store(std::ptr::null_mut(), Ordering::Release);
            e.code().0
        }
    }
}

fn set_pip_wheel_active(active: bool, hwnd: HWND, data_dir: &Path) {
    if active {
        PIP_MAIN_HWND.store(hwnd.0 as isize, Ordering::Relaxed);
        let code = install_pip_wheel_hook();
        if code != 0 {
            prefs::log_line(data_dir, &format!("[pip] wheel hook install failed code={code}"));
        }
    } else {
        PIP_MAIN_HWND.store(0, Ordering::Relaxed);
        uninstall_pip_wheel_hook();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PipRect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl PipRect {
    fn from_window(pip: HWND) -> Option<Self> {
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(pip, &mut rect) }.is_err() {
            return None;
        }
        let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
        (w > 0 && h > 0).then_some(Self {
            x: rect.left,
            y: rect.top,
            w,
            h,
        })
    }

    fn right(self) -> i32 {
        self.x + self.w
    }

    fn bottom(self) -> i32 {
        self.y + self.h
    }

    fn has_aspect(self, num: i32, den: i32) -> bool {
        self.h > 0 && (self.w as f64 / self.h as f64 - num as f64 / den as f64).abs() <= 0.01
    }

    /// 把 Chromium 原生给出的竖屏矩形拟合到 9:16，右下角锚定。
    /// 不缩小原生宽高：Chromium 会把窄于其最小宽度的窗口重新夹回（实测 150% DPI 下
    /// 最小宽 426 物理像素），缩窄会与宿主 pin 每 25ms 互相覆盖。非 9:16 时保持
    /// 原生宽度、把高度增加到 round(宽×16/9)；原生高度已经够高时保持高度、按 9:16 取宽。
    fn fit_portrait_9_16(self) -> Self {
        if self.has_aspect(9, 16) {
            self
        } else {
            let long = self.h.max(((self.w as f64) * 16.0 / 9.0).round() as i32);
            let w = (((long as f64) * 9.0 / 16.0).round() as i32).max(self.w);
            Self {
                x: self.right() - w,
                y: self.bottom() - long,
                w,
                h: long,
            }
        }
    }
    fn clamp_to_work_area(self, work: RECT) -> Self {
        let max_w = (work.right - work.left).max(1);
        let max_h = (work.bottom - work.top).max(1);
        let w = self.w.min(max_w);
        let h = self.h.min(max_h);
        let x = self.x.clamp(work.left, work.right - w);
        let y = self.y.clamp(work.top, work.bottom - h);
        Self { x, y, w, h }
    }

    fn clamp_to_nearest_monitor(self) -> Self {
        let r = RECT {
            left: self.x,
            top: self.y,
            right: self.right(),
            bottom: self.bottom(),
        };
        unsafe {
            let monitor = MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(monitor, &mut info).as_bool() {
                self.clamp_to_work_area(info.rcWork)
            } else {
                self
            }
        }
    }
}

#[derive(Clone, Copy)]
struct PipPin {
    rect: PipRect,
    until: Instant,
    /// 方向刚切换、该方向还没有记住的布局：先不覆盖，等 Chromium 给出原生新方向矩形。
    adopt_native: bool,
    pending_seen: Option<PipRect>,
}

fn owned_visible_pip_window() -> Option<HWND> {
    let browser_pid = WEBVIEW_BROWSER_PID.load(Ordering::Relaxed);
    if browser_pid == 0 {
        return None;
    }
    for title in [w!("画中画"), w!("Picture in picture")] {
        let mut after: Option<HWND> = None;
        while let Ok(pip) =
            unsafe { FindWindowExW(None, after, w!("Chrome_WidgetWin_1"), title) }
        {
            after = Some(pip);
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(pip, Some(&mut pid)) };
            if pid == browser_pid && unsafe { IsWindowVisible(pip).as_bool() } {
                return Some(pip);
            }
        }
    }
    None
}

fn stop_pip_pin(state: &AppState) {
    if state.pip_pin.get().is_some() {
        state.pip_pin.set(None);
        state.pip_candidate.set(None);
        unsafe {
            let _ = KillTimer(Some(state.hwnd), PIP_PIN_TIMER_ID);
        }
        prefs::log_line(&state.data_dir, "[pip] pin end");
    }
}

fn remember_pip_layout(state: &AppState, portrait: bool, rect: PipRect) {
    if portrait {
        state.pip_layout_portrait.set(Some(rect));
    } else {
        state.pip_layout_landscape.set(Some(rect));
    }
}

/// 手动进入时该方向已有记忆就沿用；首次见到该方向才采纳 Chromium 原生矩形。
/// 返回值第二项表示是否首次记住（仅用于日志区分 normalize / restore）。
fn manual_pip_layout(
    remembered: Option<PipRect>,
    native: PipRect,
    portrait: bool,
) -> (PipRect, bool) {
    let fitted = if portrait {
        native.fit_portrait_9_16()
    } else {
        native
    };
    match remembered {
        Some(saved) => (saved, false),
        None => (fitted, true),
    }
}

fn install_pip_pin(state: &AppState, rect: PipRect, until: Instant) -> bool {
    state.pip_pin.set(Some(PipPin {
        rect,
        until,
        adopt_native: false,
        pending_seen: None,
    }));
    let timer = unsafe { SetTimer(Some(state.hwnd), PIP_PIN_TIMER_ID, 25, None) };
    if timer == 0 {
        state.pip_pin.set(None);
        return false;
    }
    true
}

/// 宿主收到滚轮命令、页面尚未确认是否真正切条前，只记住此刻的窗口矩形，不启动定时器。
fn remember_pip_candidate(state: &AppState) {
    if state.pip_pin.get().is_some() {
        return;
    }
    if let Some(rect) = owned_visible_pip_window().and_then(PipRect::from_window) {
        state.pip_candidate.set(Some(rect));
    }
}

/// 页面确认真正开始切条后，记住当前 PiP 窗口矩形，抵消 Chromium 按新视频自然尺寸重算窗口大小/位置。
fn arm_pip_pin(state: &AppState) {
    let deadline = Instant::now() + Duration::from_millis(PIP_PIN_MAX_HOLD_MS);
    if let Some(mut pin) = state.pip_pin.get() {
        pin.until = deadline;
        state.pip_pin.set(Some(pin));
        return;
    }
    // 页面确认消息可能晚于它同步调用 exitPictureInPicture()：优先用宿主在滚轮时刻
    // 捕获的候选矩形；若窗口仍可见则读取实时矩形（用户可能刚手动移动/缩放过）。
    let live_rect = owned_visible_pip_window().and_then(PipRect::from_window);
    let Some(rect) = live_rect.or(state.pip_candidate.get()) else {
        return;
    };
    // 此刻仍在播放旧视频：方向只认进入/激活时由视频自然尺寸确认的 pip_portrait，
    // 不按窗口形状猜测（用户可以把竖屏视频的小窗手动拉成宽扁形）。
    remember_pip_layout(state, state.pip_portrait.get(), rect);
    state.pip_candidate.set(None);
    if !install_pip_pin(state, rect, deadline) {
        return;
    }
    prefs::log_line(
        &state.data_dir,
        &format!(
            "[pip] pin start rect={},{} {}x{}",
            rect.x, rect.y, rect.w, rect.h
        ),
    );
}

/// 新 PiP 已进入后只再保留短暂宽限期，等 Chromium 完成最后一次自然尺寸布局后释放窗口。
fn release_pip_pin(state: &AppState) {
    if let Some(mut pin) = state.pip_pin.get() {
        let grace = Instant::now() + Duration::from_millis(PIP_PIN_RELEASE_GRACE_MS);
        if pin.until > grace {
            pin.until = grace;
        }
        state.pip_pin.set(Some(pin));
    }
}

fn enforce_pip_pin(state: &AppState) {
    let Some(mut pin) = state.pip_pin.get() else {
        return;
    };
    if Instant::now() >= pin.until {
        stop_pip_pin(state);
        return;
    }
    let Some(pip) = owned_visible_pip_window() else {
        return;
    };
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(pip, &mut rect) }.is_err() {
        return;
    }
    let seen_rect = PipRect {
        x: rect.left,
        y: rect.top,
        w: rect.right - rect.left,
        h: rect.bottom - rect.top,
    };
    if pin.adopt_native {
        let portrait = state.pip_portrait.get();
        if (seen_rect.h > seen_rect.w) != portrait {
            pin.pending_seen = None;
            state.pip_pin.set(Some(pin));
            return;
        }
        // 连续两次（相隔一个 25ms tick）看到同一个原生新方向矩形才采纳，避开切窗瞬态。
        if pin.pending_seen != Some(seen_rect) {
            pin.pending_seen = Some(seen_rect);
            state.pip_pin.set(Some(pin));
            return;
        }
        let target = if portrait {
            seen_rect.fit_portrait_9_16()
        } else {
            seen_rect
        };
        remember_pip_layout(state, portrait, target);
        pin.rect = target;
        pin.adopt_native = false;
        pin.pending_seen = None;
        state.pip_pin.set(Some(pin));
        prefs::log_line(
            &state.data_dir,
            &format!(
                "[pip] layout portrait={portrait} native={},{} {}x{} target={},{} {}x{}",
                seen_rect.x,
                seen_rect.y,
                seen_rect.w,
                seen_rect.h,
                target.x,
                target.y,
                target.w,
                target.h
            ),
        );
    }
    if rect.left == pin.rect.x
        && rect.top == pin.rect.y
        && rect.right - rect.left == pin.rect.w
        && rect.bottom - rect.top == pin.rect.h
    {
        return;
    }
    let seen = format!(
        "{},{} {}x{}",
        rect.left,
        rect.top,
        rect.right - rect.left,
        rect.bottom - rect.top
    );
    let ok = unsafe {
        SetWindowPos(
            pip,
            None,
            pin.rect.x,
            pin.rect.y,
            pin.rect.w,
            pin.rect.h,
            SWP_NOZORDER | SWP_NOACTIVATE,
        )
    }
    .is_ok();
    prefs::log_line(
        &state.data_dir,
        &format!(
            "[pip] pin restore seen=[{}] -> {},{} {}x{} ok={ok}",
            seen, pin.rect.x, pin.rect.y, pin.rect.w, pin.rect.h
        ),
    );
}

/// 页面在新视频进入 PiP 前上报其自然方向；若与当前窗口方向不同，切到该方向记住的布局。
/// 该方向从未见过时不抢先用旧方向矩形改写窗口，而是等 Chromium 按自然尺寸给出原生矩形后采纳。
fn set_pip_orientation(state: &AppState, portrait: bool) {
    let previous = state.pip_portrait.get();
    state.pip_portrait.set(portrait);
    if previous == portrait {
        return;
    }
    let Some(pin) = state.pip_pin.get() else {
        return;
    };
    let remembered = if portrait {
        state.pip_layout_portrait.get()
    } else {
        state.pip_layout_landscape.get()
    };
    if let Some(target) = remembered.map(PipRect::clamp_to_nearest_monitor) {
        state.pip_pin.set(Some(PipPin {
            rect: target,
            until: pin.until,
            adopt_native: false,
            pending_seen: None,
        }));
        prefs::log_line(
            &state.data_dir,
            &format!(
                "[pip] layout portrait={portrait} target={},{} {}x{}",
                target.x, target.y, target.w, target.h
            ),
        );
    } else {
        state.pip_pin.set(Some(PipPin {
            rect: pin.rect,
            until: pin.until,
            adopt_native: true,
            pending_seen: None,
        }));
        prefs::log_line(
            &state.data_dir,
            &format!("[pip] layout portrait={portrait} adopt-native"),
        );
    }
}

/// 用户直接点击进入 PiP（没有切条 pin）时沿用该方向已记住的布局；首次进入则采纳原生矩形并记住。
/// 竖屏非 9:16 时锚定右下角拟合，且不缩小 Chromium 的原生宽高。
fn record_manual_pip_layout(state: &AppState) {
    let Some(rect) = owned_visible_pip_window().and_then(PipRect::from_window) else {
        return;
    };
    let portrait = state.pip_portrait.get();
    let remembered = if portrait {
        state.pip_layout_portrait.get()
    } else {
        state.pip_layout_landscape.get()
    };
    let (target, first_sight) = manual_pip_layout(
        remembered.map(PipRect::clamp_to_nearest_monitor),
        rect,
        portrait,
    );
    if first_sight {
        remember_pip_layout(state, portrait, target);
    }
    if target == rect {
        prefs::log_line(
            &state.data_dir,
            &format!(
                "[pip] layout portrait={portrait} rect={},{} {}x{}",
                target.x, target.y, target.w, target.h
            ),
        );
        return;
    }
    let until = Instant::now() + Duration::from_millis(PIP_PIN_RELEASE_GRACE_MS);
    if install_pip_pin(state, target, until) {
        let action = if first_sight { "normalize" } else { "restore" };
        prefs::log_line(
            &state.data_dir,
            &format!(
                "[pip] layout portrait={portrait} {action} native={},{} {}x{} target={},{} {}x{}",
                rect.x, rect.y, rect.w, rect.h, target.x, target.y, target.w, target.h
            ),
        );
    }
}

fn call_pip_cmd(wv: &ICoreWebView2, cmd: &str) {
    // The input is real user input (PiP window wheel or media key) but targets
    // Chromium's overlay rather than the page DOM. Mark the page command as
    // user-initiated so requestPictureInPicture() is allowed after leaving PiP.
    let expression = format!("window.__DWD_PIP_CMD__&&window.__DWD_PIP_CMD__('{cmd}')");
    let params = json!({
        "expression": expression,
        "userGesture": true,
        "awaitPromise": true
    })
    .to_string();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
    let _ = unsafe {
        wv.CallDevToolsProtocolMethod(
            &HSTRING::from("Runtime.evaluate"),
            &HSTRING::from(params),
            &handler,
        )
    };
}

fn trace_enabled() -> bool {
    static EN: OnceLock<bool> = OnceLock::new();
    *EN.get_or_init(|| matches!(std::env::var("DY_STARTUP_TRACE").as_deref(), Ok("1")))
}

fn trace(data_dir: &Path, label: &str) {
    if !trace_enabled() {
        return;
    }
    let t0 = TRACE_T0.get_or_init(Instant::now);
    let ms = t0.elapsed().as_millis();
    prefs::log_line(data_dir, &format!("[trace] +{ms}ms {label}"));
}

fn startup_log(data_dir: &Path, label: &str) {
    let t0 = TRACE_T0.get_or_init(Instant::now);
    prefs::log_line(data_dir, &format!("[startup] +{}ms {label}", t0.elapsed().as_millis()));
}

#[derive(Debug, PartialEq, Eq)]
struct UserscriptsProbe {
    readable: usize,
    enabled: usize,
}

/// 启动前确认 exe 旁的 app/userscripts 存在且至少能读到一个可读 UTF-8 .js，
/// 同时把已启用的脚本内容一并带出，避免后台构建 init bundle 时二次同步读盘。
fn probe_and_load_userscripts(
    app_dir: &Path,
    prefs: &prefs::Prefs,
) -> std::result::Result<(UserscriptsProbe, Vec<(String, String)>), String> {
    let dir = app_dir.join("userscripts");
    let entries = fs::read_dir(&dir).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("找不到脚本目录：{}", dir.display())
        } else {
            format!("无法读取脚本目录：{}（{e}）", dir.display())
        }
    })?;
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("js"))
        .collect();
    files.sort();

    let mut readable = 0usize;
    let mut enabled = 0usize;
    let mut loaded: Vec<(String, String)> = Vec::new();
    for path in files {
        let Ok(code) = fs::read_to_string(&path) else {
            continue;
        };
        readable += 1;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown.js")
            .to_string();
        if !prefs
            .disabled_scripts
            .iter()
            .any(|d| d.as_str() == name.as_str())
        {
            enabled += 1;
            loaded.push((name, code));
        }
    }
    if readable == 0 {
        return Err(format!("脚本目录中没有可读的 .js 文件：{}", dir.display()));
    }
    if enabled == 0 {
        return Err(format!(
            "脚本目录中的 .js 全部被偏好设置禁用：{}",
            dir.display()
        ));
    }
    Ok((UserscriptsProbe { readable, enabled }, loaded))
}

#[cfg(test)]
fn probe_userscripts(
    app_dir: &Path,
    prefs: &prefs::Prefs,
) -> std::result::Result<UserscriptsProbe, String> {
    probe_and_load_userscripts(app_dir, prefs).map(|(probe, _)| probe)
}

fn show_userscripts_missing_dialog(data_dir: &Path, reason: &str) {
    let log_path = data_dir.join("launcher.log");
    let text = format!(
        "未找到程序运行所需的用户脚本，右下角功能按钮和增强脚本无法加载。\r\n\r\n{reason}\r\n\r\n请将下载的 ZIP 压缩包完整解压到同一个文件夹后再运行，确保 DouyinLaunch.exe 旁边有 app 文件夹（其中包含 userscripts 子文件夹和 .js 脚本）。\r\n\r\n不要直接在压缩包里双击 DouyinLaunch.exe，也不要只把 exe 单独拖出来运行。\r\n\r\n点击“确定”后程序将退出。\r\n日志：{}",
        log_path.display()
    );
    let text_h = HSTRING::from(text);
    let caption_h = HSTRING::from("抖音桌面版 · 缺少脚本文件");
    unsafe {
        let _ = MessageBoxW(
            None,
            &text_h,
            &caption_h,
            MB_OK | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST,
        );
    }
}

struct AppState {
    hwnd: HWND,
    app_dir: PathBuf,
    data_dir: PathBuf,
    profile_dir: PathBuf,
    prefs: Arc<Mutex<prefs::Prefs>>,
    script_store: Arc<Vec<(String, String)>>,
    nav_generation: Cell<u64>,
    injected_groups: RefCell<HashSet<String>>,
    cache_alert_checked: Cell<bool>,
    init_script: RefCell<Option<std::thread::JoinHandle<String>>>,
    environment: RefCell<Option<ICoreWebView2Environment>>,
    controller: RefCell<Option<ICoreWebView2Controller>>,
    webview: RefCell<Option<ICoreWebView2>>,
    fullscreen_backup: RefCell<Option<FullscreenBackup>>,
    pip_active: Cell<bool>,
    pip_pin: Cell<Option<PipPin>>,
    pip_candidate: Cell<Option<PipRect>>,
    pip_portrait: Cell<bool>,
    pip_layout_landscape: Cell<Option<PipRect>>,
    pip_layout_portrait: Cell<Option<PipRect>>,
    minimized: Cell<bool>,
    splash_active: Cell<bool>,
    splash_icon: HICON,
}

fn dismiss_splash(state: &AppState) {
    if !state.splash_active.replace(false) {
        return;
    }
    unsafe {
        let _ = KillTimer(Some(state.hwnd), SPLASH_HIDE_TIMER_ID);
    }
    if let Some(ctrl) = state.controller.borrow().as_ref() {
        let mut rc = RECT::default();
        unsafe {
            let _ = GetClientRect(state.hwnd, &mut rc);
            let _ = ctrl.SetBounds(rc);
            let _ = ctrl.SetIsVisible(true);
        }
    }
    unsafe {
        let _ = InvalidateRect(Some(state.hwnd), None, false);
    }
    startup_log(&state.data_dir, "splash dismissed");
}

fn paint_splash(hwnd: HWND, icon: HICON) {
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let hdc = BeginPaint(hwnd, &mut ps);
        if hdc.is_invalid() {
            return;
        }
        let mut rc = RECT::default();
        let _ = GetClientRect(hwnd, &mut rc);
        let bg = CreateSolidBrush(COLORREF(0x00100F0F));
        let _ = FillRect(hdc, &rc, bg);
        let _ = DeleteObject(bg.into());

        let cx = (rc.left + rc.right) / 2;
        let cy = (rc.top + rc.bottom) / 2;
        let has_icon = !icon.is_invalid();
        if has_icon {
            let icon_size = 48;
            let _ = DrawIconEx(
                hdc,
                cx - icon_size / 2,
                cy - icon_size - 6,
                icon,
                icon_size,
                icon_size,
                0,
                None,
                DI_NORMAL,
            );
        }

        let font_name = w!("Microsoft YaHei UI");
        let hfont = CreateFontW(
            -15,
            0,
            0,
            0,
            FW_NORMAL.0 as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            CLEARTYPE_QUALITY,
            (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
            font_name,
        );
        let old_font = if !hfont.is_invalid() {
            Some(SelectObject(hdc, hfont.into()))
        } else {
            None
        };
        let _ = SetBkMode(hdc, TRANSPARENT);
        let _ = SetTextColor(hdc, COLORREF(0x00AAA1A1));
        let mut text_rc = RECT {
            left: rc.left,
            top: if has_icon { cy + 8 } else { cy - 14 },
            right: rc.right,
            bottom: if has_icon { cy + 36 } else { cy + 14 },
        };
        let mut label: Vec<u16> = "正在连接抖音…".encode_utf16().collect();
        let _ = DrawTextW(
            hdc,
            &mut label,
            &mut text_rc,
            DT_CENTER | DT_SINGLELINE | DT_VCENTER,
        );
        if let Some(prev) = old_font {
            let _ = SelectObject(hdc, prev);
        }
        if !hfont.is_invalid() {
            let _ = DeleteObject(hfont.into());
        }
        let _ = EndPaint(hwnd, &ps);
    }
}

struct FullscreenBackup {
    style: isize,
    placement: WINDOWPLACEMENT,
}

#[derive(Debug, Deserialize)]
struct HttpReq {
    method: Option<String>,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    #[serde(rename = "responseType")]
    response_type: Option<String>,
    timeout: Option<u64>,
}

struct SwitchAccountPayload {
    profile_name: String,
    cleanup_profile: Option<String>,
}

struct InjectScriptPayload {
    nav_gen: u64,
    group: String,
    name: String,
    code: String,
}

fn post_inject_script(hwnd_raw: usize, payload: InjectScriptPayload) {
    let ptr = Box::into_raw(Box::new(payload)) as isize;
    if unsafe {
        PostMessageW(
            Some(HWND(hwnd_raw as *mut _)),
            WM_DWD_INJECT_SCRIPT,
            WPARAM(0),
            LPARAM(ptr),
        )
    }
    .is_err()
    {
        unsafe {
            drop(Box::from_raw(ptr as *mut InjectScriptPayload));
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScriptTier {
    T0,
    T1,
    T2Emoji,
    T2Im,
    T2Live,
}

fn classify_script_tier(name: &str) -> ScriptTier {
    match name {
        "00-gm-shim.js" | "11-akface-fullscreen.user.js" => ScriptTier::T0,
        "21-emoji-manager.js" => ScriptTier::T2Emoji,
        "26-im-batch-react.user.js"
        | "27-im-chat-export.user.js"
        | "28-im-video8-fallback.user.js" => ScriptTier::T2Im,
        "29-live-record.user.js" => ScriptTier::T2Live,
        _ => ScriptTier::T1,
    }
}

fn t1_batch_index(name: &str) -> usize {
    match name {
        "16-save-video.js" | "22-ab-loop.user.js" | "23-pip.user.js" => 0,
        "10-frequenk-enhancer.user.js" => 1,
        _ => 2,
    }
}

fn wrap_injected_script(tier: &str, name: &str, code: &str, tracing: bool) -> String {
    let name_js = serde_json::to_string(name).unwrap_or_else(|_| "\"unknown.js\"".to_string());
    if tracing {
        format!(
            "(function(){{if(window.top!==window.self)return;try{{var __dqs=performance.now();\n{code}\n;try{{window.__dqTrace&&window.__dqTrace(\"script {tier} \"+{name_js},__dqs);}}catch(e){{}}}}catch(e){{console.error(\"[inject {tier}] \"+{name_js},e)}}}})();"
        )
    } else {
        format!(
            "(function(){{if(window.top!==window.self)return;try{{\n{code}\n;}}catch(e){{console.error(\"[inject {tier}] \"+{name_js},e)}}}})();"
        )
    }
}

fn dispatch_script_group(state: &Rc<AppState>, group: &str) {
    let target_tier = match group {
        "t1" => ScriptTier::T1,
        "emoji" => ScriptTier::T2Emoji,
        "im" => ScriptTier::T2Im,
        "live" => ScriptTier::T2Live,
        _ => return,
    };
    if !state.injected_groups.borrow_mut().insert(group.to_string()) {
        return;
    }
    let disabled: HashSet<String> = state
        .prefs
        .lock()
        .map(|g| g.disabled_scripts.iter().cloned().collect())
        .unwrap_or_default();
    let mut selected: Vec<(usize, String, String)> = state
        .script_store
        .iter()
        .filter(|(name, _)| classify_script_tier(name) == target_tier && !disabled.contains(name))
        .map(|(name, code)| {
            let batch = if target_tier == ScriptTier::T1 {
                t1_batch_index(name)
            } else {
                0
            };
            (batch, name.clone(), code.clone())
        })
        .collect();
    if selected.is_empty() {
        return;
    }
    selected.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let names_log: Vec<&str> = selected.iter().map(|(_, n, _)| n.as_str()).collect();
    prefs::log_line(
        &state.data_dir,
        &format!("[inject] dispatch group={group} scripts=[{}]", names_log.join(",")),
    );
    let nav_gen = state.nav_generation.get();
    let hwnd_raw = state.hwnd.0 as usize;
    let group_s = group.to_string();
    let tracing = trace_enabled();
    if target_tier == ScriptTier::T1 {
        std::thread::spawn(move || {
            let mut last_batch = 0usize;
            for (idx, (batch, name, code)) in selected.into_iter().enumerate() {
                if idx > 0 && batch != last_batch {
                    std::thread::sleep(Duration::from_millis(25));
                }
                last_batch = batch;
                let wrapped = wrap_injected_script(&group_s, &name, &code, tracing);
                post_inject_script(
                    hwnd_raw,
                    InjectScriptPayload {
                        nav_gen,
                        group: group_s.clone(),
                        name,
                        code: wrapped,
                    },
                );
            }
        });
    } else {
        for (_, name, code) in selected {
            let wrapped = wrap_injected_script(&group_s, &name, &code, tracing);
            post_inject_script(
                hwnd_raw,
                InjectScriptPayload {
                    nav_gen,
                    group: group_s.clone(),
                    name,
                    code: wrapped,
                },
            );
        }
    }
}

fn post_switch_account(hwnd: HWND, profile_name: String, cleanup_profile: Option<String>) {
    let boxed = Box::new(SwitchAccountPayload {
        profile_name,
        cleanup_profile,
    });
    let ptr = Box::into_raw(boxed) as isize;
    if unsafe { PostMessageW(Some(hwnd), WM_DWD_SWITCH_ACCOUNT, WPARAM(0), LPARAM(ptr)) }.is_err() {
        unsafe {
            drop(Box::from_raw(ptr as *mut SwitchAccountPayload));
        }
    }
}

fn is_safe_removable_profile_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 48 {
        return false;
    }
    if trimmed.eq_ignore_ascii_case("default") || trimmed.contains("..") {
        return false;
    }
    if !trimmed.starts_with("dwd_") {
        return false;
    }
    trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn cleanup_profile_dir_async(profile_dir: PathBuf, data_dir: PathBuf, profile_name: String, delay_ms: u64) {
    if !is_safe_removable_profile_name(&profile_name) {
        if !profile_name.trim().is_empty() {
            prefs::log_line(
                &data_dir,
                &format!("[account] refused unsafe profile dir cleanup: {profile_name}"),
            );
        }
        return;
    }
    std::thread::spawn(move || {
        if delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(delay_ms));
        }
        let target = profile_dir.join("EBWebView").join(&profile_name);
        if target.exists() {
            match fs::remove_dir_all(&target) {
                Ok(()) => prefs::log_line(&data_dir, &format!("[account] cleaned profile dir {}", profile_name)),
                Err(e) => prefs::log_line(&data_dir, &format!("[account] skip profile dir cleanup {}: {e}", profile_name)),
            }
        }
    });
}

fn post_json_to_ui(hwnd_raw: usize, val: Value) {
    let json_str = val.to_string();
    let boxed = Box::new(json_str);
    let ptr = Box::into_raw(boxed) as isize;
    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
    if unsafe { PostMessageW(Some(hwnd), WM_APP_POST_JSON, WPARAM(0), LPARAM(ptr)) }.is_err() {
        unsafe {
            drop(Box::from_raw(ptr as *mut String));
        }
    }
}

fn send_rpc_reply(webview: &ICoreWebView2, id: u64, ok: bool, result: Value) {
    let msg = json!({ "type": "rpc", "id": id, "ok": ok, "result": result });
    let s = HSTRING::from(msg.to_string());
    unsafe {
        let _ = webview.PostWebMessageAsJson(&s);
    }
}

fn apply_native_caption_colors(hwnd: HWND) {
    // 原生标题栏跟随抖音顶栏的深色 #161823；旧版 Windows 不支持的颜色属性会被忽略。
    let rgb = |r: u8, g: u8, b: u8| -> u32 {
        u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16)
    };
    let dark = BOOL(1);
    let caption = rgb(22, 24, 35);
    let text = caption;
    let border = rgb(22, 24, 35);
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&dark as *const BOOL).cast(),
            std::mem::size_of::<BOOL>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR,
            (&caption as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TEXT_COLOR,
            (&text as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            (&border as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
    }
}

fn set_borderless_fullscreen(state: &AppState, enable: bool) -> bool {
    let hwnd = state.hwnd;
    unsafe {
        if !enable {
            let Some(backup) = state.fullscreen_backup.borrow_mut().take() else {
                return false;
            };
            let corners = DWMWCP_DEFAULT;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&corners as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
                std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
            );
            SetWindowLongPtrW(hwnd, GWL_STYLE, backup.style);
            let _ = SetWindowPlacement(hwnd, &backup.placement);
            apply_native_caption_colors(hwnd);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED | SWP_NOOWNERZORDER,
            );
            let _ = SetForegroundWindow(hwnd);
            return false;
        }

        if state.fullscreen_backup.borrow().is_some() {
            return true;
        }
        let mut placement = WINDOWPLACEMENT {
            length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        if GetWindowPlacement(hwnd, &mut placement).is_err() {
            return false;
        }
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return false;
        }
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        *state.fullscreen_backup.borrow_mut() = Some(FullscreenBackup { style, placement });

        let corners = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&corners as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
            std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );
        let no_border = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            (&no_border as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        SetWindowLongPtrW(
            hwnd,
            GWL_STYLE,
            (WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN).0 as isize,
        );
        let screen = info.rcMonitor;
        let shown = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            screen.left,
            screen.top,
            screen.right - screen.left,
            screen.bottom - screen.top,
            SWP_FRAMECHANGED | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
        );
        if shown.is_err() {
            let backup = state.fullscreen_backup.borrow_mut().take();
            let corners = DWMWCP_DEFAULT;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&corners as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
                std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
            );
            if let Some(backup) = backup {
                SetWindowLongPtrW(hwnd, GWL_STYLE, backup.style);
                let _ = SetWindowPlacement(hwnd, &backup.placement);
                apply_native_caption_colors(hwnd);
            }
            return false;
        }
        let _ = SetForegroundWindow(hwnd);
        true
    }
}

fn shortcut_modifiers_match(spec: &prefs::ShortcutSpec) -> bool {
    let down = |vk: u16| unsafe { GetKeyState(i32::from(vk)) < 0 };
    spec.ctrl == down(VK_CONTROL.0)
        && spec.alt == down(VK_MENU.0)
        && spec.shift == down(VK_SHIFT.0)
}

unsafe fn take_com_string(pw: PWSTR) -> String {
    let text = unsafe { pw.to_string() }.unwrap_or_default();
    unsafe { CoTaskMemFree(Some(pw.0 as *const _)) };
    text
}

fn is_douyin_login_cookie(name: &str, value: &str) -> bool {
    const NAMES: [&str; 6] = ["sessionid", "sessionid_ss", "sid_tt", "sid_guard", "uid_tt", "uid_tt_ss"];
    !value.is_empty() && NAMES.contains(&name)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportedCookie {
    domain: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    expiration_date: Option<f64>,
    host_only: bool,
    http_only: bool,
    name: String,
    path: String,
    same_site: String,
    secure: bool,
    session: bool,
    store_id: String,
    value: String,
}

impl Drop for ExportedCookie {
    fn drop(&mut self) {
        // Best-effort wipe of secret values before releasing the allocation.
        unsafe { self.value.as_bytes_mut().fill(0) };
    }
}

fn same_site_label(kind: COREWEBVIEW2_COOKIE_SAME_SITE_KIND) -> &'static str {
    if kind == COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT {
        "strict"
    } else if kind == COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX {
        "lax"
    } else {
        "no_restriction"
    }
}

fn copy_text_to_clipboard(owner: HWND, text: &str) -> std::result::Result<(), ()> {
    let mut wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = wide.len() * std::mem::size_of::<u16>();
    unsafe {
        let Ok(handle) = GlobalAlloc(GMEM_MOVEABLE, bytes) else { return Err(()) };
        let memory = GlobalLock(handle) as *mut u16;
        if memory.is_null() {
            let _ = GlobalFree(Some(handle));
            return Err(());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), memory, wide.len());
        let _ = GlobalUnlock(handle);
        if OpenClipboard(Some(owner)).is_err() {
            let _ = GlobalFree(Some(handle));
            return Err(());
        }
        if EmptyClipboard().is_err() {
            let _ = CloseClipboard();
            let _ = GlobalFree(Some(handle));
            return Err(());
        }
        let result = SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(handle.0)));
        let _ = CloseClipboard();
        if result.is_err() {
            let _ = GlobalFree(Some(handle));
            return Err(());
        }
    }
    wide.fill(0);
    Ok(())
}

/* 读取专用于 www.douyin.com 的当前 WebView2 Cookie，直接由本机写入系统剪贴板。
 * Cookie 明文不返回给页面、不写磁盘、不记日志；RPC 只回传个数和复制结果。 */
fn copy_douyin_cookies_to_clipboard(webview: &ICoreWebView2, owner: HWND, rpc_id: u64) {
    let Ok(wv2) = webview.cast::<ICoreWebView2_2>() else {
        send_rpc_reply(webview, rpc_id, true, json!({ "ok": false, "error": "当前 WebView2 不支持 Cookie 读取" }));
        return;
    };
    let Ok(manager) = (unsafe { wv2.CookieManager() }) else {
        send_rpc_reply(webview, rpc_id, true, json!({ "ok": false, "error": "无法访问当前会话的 Cookie" }));
        return;
    };
    let reply_target = webview.clone();
    let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
        if result.is_err() {
            send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "读取登录 Cookie 失败" }));
            return Ok(());
        }
        let Some(list) = list else {
            send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "当前会话没有可读取的 Cookie" }));
            return Ok(());
        };
        let mut count = 0u32;
        if unsafe { list.Count(&mut count) }.is_err() {
            send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "枚举 Cookie 失败" }));
            return Ok(());
        }
        let mut exported: Vec<ExportedCookie> = Vec::new();
        let mut logged_in = false;
        for index in 0..count {
            let Ok(cookie) = (unsafe { list.GetValueAtIndex(index) }) else { continue };
            let mut name_pw = PWSTR::null();
            let mut value_pw = PWSTR::null();
            let mut domain_pw = PWSTR::null();
            let mut path_pw = PWSTR::null();
            let name_ok = unsafe { cookie.Name(&mut name_pw) }.is_ok();
            let value_ok = unsafe { cookie.Value(&mut value_pw) }.is_ok();
            let domain_ok = unsafe { cookie.Domain(&mut domain_pw) }.is_ok();
            let path_ok = unsafe { cookie.Path(&mut path_pw) }.is_ok();
            let name = if name_ok { unsafe { take_com_string(name_pw) } } else { String::new() };
            let value = if value_ok { unsafe { take_com_string(value_pw) } } else { String::new() };
            let domain = if domain_ok { unsafe { take_com_string(domain_pw) } } else { String::new() };
            let mut path = if path_ok { unsafe { take_com_string(path_pw) } } else { String::new() };
            if !name.is_empty() && !domain.is_empty() {
                if is_douyin_login_cookie(&name, &value) { logged_in = true; }
                if path.is_empty() { path = "/".to_string(); }
                let mut expires = 0f64;
                let expires_ok = unsafe { cookie.Expires(&mut expires) }.is_ok();
                let mut http_only = windows::core::BOOL::default();
                let mut secure = windows::core::BOOL::default();
                let mut session = windows::core::BOOL::default();
                let _ = unsafe { cookie.IsHttpOnly(&mut http_only) };
                let _ = unsafe { cookie.IsSecure(&mut secure) };
                let _ = unsafe { cookie.IsSession(&mut session) };
                let mut same_site = COREWEBVIEW2_COOKIE_SAME_SITE_KIND::default();
                let _ = unsafe { cookie.SameSite(&mut same_site) };
                let is_session = session.as_bool();
                exported.push(ExportedCookie {
                    domain: domain.clone(),
                    expiration_date: if is_session || !expires_ok || !expires.is_finite() || expires <= 0.0 { None } else { Some(expires) },
                    host_only: !domain.starts_with('.'),
                    http_only: http_only.as_bool(),
                    name,
                    path,
                    same_site: same_site_label(same_site).to_string(),
                    secure: secure.as_bool(),
                    session: is_session,
                    store_id: "0".to_string(),
                    value,
                });
            }
        }
        let cookie_count = exported.len();
        if cookie_count == 0 {
            send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "当前会话未读取到抖音 Cookie，请确认已登录后再试" }));
        } else if !logged_in {
            send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "未检测到登录 Cookie（sessionid 等）；请先在当前封装包内登录抖音账号，再重试" }));
        } else {
            let Ok(mut json) = serde_json::to_string(&exported) else {
                send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "生成 Cookie JSON 失败" }));
                return Ok(());
            };
            let copied = copy_text_to_clipboard(owner, &json).is_ok();
            unsafe { json.as_bytes_mut().fill(0) };
            json.clear();
            if copied {
                send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": true, "count": cookie_count, "loginDetected": true, "copiedToClipboard": true }));
            } else {
                send_rpc_reply(&reply_target, rpc_id, true, json!({ "ok": false, "error": "已读取登录 Cookie，但系统剪贴板被其他程序占用，未完成复制，请重试" }));
            }
        }
        Ok(())
    }));
    let uri = HSTRING::from("https://www.douyin.com/");
    if unsafe { manager.GetCookies(&uri, &handler) }.is_err() {
        send_rpc_reply(webview, rpc_id, true, json!({ "ok": false, "error": "请求读取当前会话 Cookie 失败" }));
    }
}

fn is_douyin_url(uri: &str) -> bool {
    let rest = uri
        .strip_prefix("https://")
        .or_else(|| uri.strip_prefix("http://"));
    let Some(rest) = rest else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority
        .rsplit('@')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    host == "douyin.com"
        || host.ends_with(".douyin.com")
        || host == "iesdouyin.com"
        || host.ends_with(".iesdouyin.com")
}

fn set_memory_target_low(webview: &ICoreWebView2, low: bool) {
    if let Ok(wv19) = webview.cast::<ICoreWebView2_19>() {
        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        unsafe {
            let _ = wv19.SetMemoryUsageTargetLevel(level);
        }
    }
}

fn pick_folder_dialog(hwnd: HWND) -> Option<String> {
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let opts = dialog.GetOptions().ok()?;
        let _ = dialog.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
        let _ = dialog.SetTitle(w!("选择抖音下载保存位置"));
        if dialog.Show(Some(hwnd)).is_err() {
            return None;
        }
        let item = dialog.GetResult().ok()?;
        let pwstr: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path = pwstr.to_string().ok();
        CoTaskMemFree(Some(pwstr.0 as *const _));
        path
    }
}

fn validate_writable_dir(dir: &str) -> std::result::Result<(), String> {
    let p = Path::new(dir);
    fs::create_dir_all(p).map_err(|e| e.to_string())?;
    let probe = p.join(format!(".dy-probe-{}", std::process::id()));
    fs::write(&probe, b"ok").map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

fn execute_http(req: HttpReq) -> std::result::Result<Value, String> {
    let trimmed_url = req.url.trim();
    if !(trimmed_url.starts_with("https://") || trimmed_url.starts_with("http://")) {
        return Err("unsupported url scheme".to_string());
    }
    let timeout_ms = req.timeout.unwrap_or(60000).clamp(1000, 120000);
    let method_str = req.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|e| format!("invalid http method: {e}"))?;
    let client = downloader::shared_http_client()?;
    let rt = req.response_type.as_deref().unwrap_or("text").to_string();
    let headers = req.headers;
    let body = req.body;
    let url = trimmed_url.to_string();
    downloader::shared_runtime().block_on(async move {
        let mut builder = client
            .request(method, &url)
            .timeout(Duration::from_millis(timeout_ms));
        if let Some(hdrs) = headers {
            for (k, v) in hdrs {
                builder = builder.header(&k, &v);
            }
        }
        if let Some(b) = body {
            if !b.is_empty() {
                builder = builder.body(b);
            }
        }
        let mut resp = builder.send().await.map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
        let final_url = resp.url().to_string();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        if rt == "blob" || rt == "arraybuffer" {
            const MAX_HTTP_BLOB_BYTES: usize = 128 * 1024 * 1024;
            let mut buf = Vec::new();
            while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                if buf.len().saturating_add(chunk.len()) > MAX_HTTP_BLOB_BYTES {
                    return Err("response exceeded 128MB limit".to_string());
                }
                buf.extend_from_slice(&chunk);
            }
            let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
            Ok(json!({
                "status": status,
                "statusText": status_text,
                "finalUrl": final_url,
                "base64": b64,
                "contentType": content_type
            }))
        } else {
            const MAX_HTTP_TEXT_BYTES: usize = 16 * 1024 * 1024;
            let mut buf = Vec::new();
            while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                if buf.len().saturating_add(chunk.len()) > MAX_HTTP_TEXT_BYTES {
                    return Err("response exceeded 16MB limit".to_string());
                }
                buf.extend_from_slice(&chunk);
            }
            let text = String::from_utf8_lossy(&buf).into_owned();
            Ok(json!({
                "status": status,
                "statusText": status_text,
                "finalUrl": final_url,
                "contentType": content_type,
                "responseText": text
            }))
        }
    })
}

fn build_init_script(
    app_dir: &Path,
    prefs: &prefs::Prefs,
    data_dir: &Path,
    preloaded: Option<Vec<(String, String)>>,
) -> String {
    let prefs_json = serde_json::to_string(prefs).unwrap_or_else(|_| "{}".to_string());
    let save_dir_json = serde_json::to_string(&prefs::resolve_save_dir(prefs))
        .unwrap_or_else(|_| "\"\"".to_string());
    let update_error = fs::read_to_string(data_dir.join("update-error.txt")).unwrap_or_default();
    let _ = fs::remove_file(data_dir.join("update-error.txt"));
    let update_error_json =
        serde_json::to_string(&update_error).unwrap_or_else(|_| "\"\"".to_string());
    let pending_update_json = fs::read_to_string(data_dir.join("update-check.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .filter(|v| {
            v.get("hasUpdate").and_then(|x| x.as_bool()) == Some(true)
                && v.get("latest")
                    .and_then(|x| x.as_str())
                    .map(updater::is_release_newer)
                    .unwrap_or(false)
                && v.get("latest").and_then(|x| x.as_str()) != prefs.skipped_version.as_deref()
        })
        .map(|v| v.to_string())
        .unwrap_or_else(|| "null".to_string());

    let bridge = r#"
(function(){
  if (window.top !== window.self || window.__DY_BRIDGE__) return;
  window.__DY_BRIDGE__ = true;
  try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch (e) {}
  try { if (!window.chrome) window.chrome = {}; if (!window.chrome.runtime) window.chrome.runtime = {}; } catch (e) {}
  var seq = 1, pending = Object.create(null);
  function rpc(type, payload) {
    return new Promise(function(resolve, reject) {
      var id = seq++;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.chrome.webview.postMessage(JSON.stringify({ type: type, id: id, payload: payload }));
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }
  if (window.chrome && window.chrome.webview && window.chrome.webview.addEventListener) {
    window.chrome.webview.addEventListener('message', function(ev) {
      var m = ev && ev.data;
      if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { return; } }
      if (!m) return;
      if (m.type === 'liveRecProgress') {
        try { window.dispatchEvent(new CustomEvent('dwd-live-rec-progress', { detail: m })); } catch (err) {}
        return;
      }
      if (m.type === 'cacheAlert') {
        window.__DWD_CACHE_ALERT__ = m.payload || null;
        try { window.dispatchEvent(new CustomEvent('dwd-cache-alert', { detail: m.payload || null })); } catch (err) {}
        return;
      }
      if (m.type !== 'rpc' || !m.id) return;
      var cb = pending[m.id];
      if (!cb) return;
      delete pending[m.id];
      if (m.ok) cb.resolve(m.result);
      else cb.reject(new Error(String(m.result || 'rpc error')));
    });
  }
  window.__dySetPrefs = function(p) { return rpc('setPrefs', p); };
  window.__dyGetPrefs = function() { return rpc('getPrefs', null); };
  window.__dySave = function(p) { return rpc('save', p); };
  window.__dyPickDir = function() { return rpc('pickDir', null); };
  window.__dySetDir = function(d) { return rpc('setDir', d); };
  window.__dyHttp = function(o) { return rpc('http', o); };
  window.__dyCheckUpdate = function() { return rpc('checkUpdate', null); };
  window.__dyStartUpdate = function() { return rpc('startUpdate', null); };
  window.__dyOpenRepo = function() { return rpc('openRepo', null); };
  window.__dyCopyLoginCookies = function() { return rpc('copyLoginCookies', null); };
  window.__dyGetCacheInfo = function() { return rpc('getCacheInfo', null); };
  window.__dyRestartAndCleanCache = function() { return rpc('restartAndCleanCache', null); };
  window.__dyRequestScripts = function(group) {
    try {
      window.chrome.webview.postMessage(JSON.stringify({ type: 'requestScripts', payload: String(group || '') }));
    } catch (e) {}
  };
  window.__dyLiveRec = function(action, payload) {
    var map = { start: 'liveRecStart', stop: 'liveRecStop', status: 'liveRecStatus', openDir: 'liveRecOpenDir' };
    var t = map[String(action || '')];
    if (!t) return Promise.reject(new Error('unknown liveRec action'));
    return rpc(t, payload || {});
  };
  window.__dyAccount = function(action, payload) {
    var map = { list: 'accountList', add: 'accountAdd', rename: 'accountRename', switch: 'accountSwitch', delete: 'accountDelete' };
    var t = map[String(action || '')];
    if (!t) return Promise.reject(new Error('unknown account action'));
    return rpc(t, payload || {});
  };
  function shortcutFromEvent(e) {
    var key = '', fn = false;
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) { key = e.key; fn = true; }
    else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
    else if (e.code === 'Enter') key = 'Enter';
    else if (e.code === 'Space') key = 'Space';
    else return '';
    if (e.metaKey || (!fn && !e.ctrlKey && !e.altKey) || (e.altKey && key === 'F4')) return '';
    var out = [];
    if (e.ctrlKey) out.push('Ctrl');
    if (e.altKey) out.push('Alt');
    if (e.shiftKey) out.push('Shift');
    out.push(key);
    return out.join('+');
  }
  function normalizeShortcut(value) {
    var parts = String(value || 'F11').split('+'), key = parts.pop(), ctrl = false, alt = false, shift = false;
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === 'Ctrl' && !ctrl) ctrl = true;
      else if (parts[i] === 'Alt' && !alt) alt = true;
      else if (parts[i] === 'Shift' && !shift) shift = true;
      else return 'F11';
    }
    var fn = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
    if (!fn && !/^([A-Z0-9]|Enter|Space)$/.test(key)) return 'F11';
    if ((!fn && !ctrl && !alt) || (alt && key === 'F4')) return 'F11';
    var out = []; if (ctrl) out.push('Ctrl'); if (alt) out.push('Alt'); if (shift) out.push('Shift');
    out.push(key); return out.join('+');
  }
  function currentShortcut() {
    return normalizeShortcut(window.__DY_PREFS && window.__DY_PREFS.fullscreenShortcut);
  }
  window.__DY_FULLSCREEN__ = false;
  window.__dyShortcut = { fromEvent: shortcutFromEvent, normalize: normalizeShortcut, current: currentShortcut };
  window.__dyFullscreen = function(action) {
    return rpc('fullscreen', String(action || 'toggle')).then(function(res) {
      if (res && typeof res.fullscreen === 'boolean') {
        window.__DY_FULLSCREEN__ = res.fullscreen;
        try { window.dispatchEvent(new CustomEvent('dwd-fullscreen-change', { detail: res })); } catch (err) {}
      }
      return res;
    });
  };
  document.addEventListener('keydown', function(e) {
    if (e.repeat || window.__DWD_SHORTCUT_RECORDING__ || window.top !== window.self) return;
    var pressed = shortcutFromEvent(e);
    if (!pressed || pressed !== currentShortcut()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__dyFullscreen('toggle').catch(function() {});
  }, true);
  window.__dyFullscreen('state').catch(function() {});
  var errCount = 0;
  var origErr = console.error, origLog = console.log;
  function sendLog(msg) {
    try { window.chrome.webview.postMessage(JSON.stringify({ type: 'log', payload: String(msg).slice(0, 400) })); } catch (e) {}
  }
  console.error = function() {
    if (errCount < 40) { errCount++; sendLog('console.error: ' + [].slice.call(arguments).join(' ')); }
    return origErr.apply(console, arguments);
  };
  console.log = function() {
    var first = arguments[0];
    if (typeof first === 'string' && (first.indexOf('[DouyinSave]') === 0 || first.indexOf('[DouyinPip]') === 0 || first.indexOf('[inject') === 0 || first.indexOf('[gm-shim]') === 0)) {
      sendLog('console: ' + (arguments.length === 1 ? first : [].slice.call(arguments).join(' ')));
    }
    return origLog.apply(console, arguments);
  };
})();
"#;

    let loaded_scripts: Vec<(String, String)> = match preloaded {
        Some(list) => {
            for name in &prefs.disabled_scripts {
                prefs::log_line(data_dir, &format!("init: skip {name} (disabled in prefs)"));
            }
            list
        }
        None => {
            let scripts_dir = app_dir.join("userscripts");
            let mut files: Vec<PathBuf> = fs::read_dir(&scripts_dir)
                .ok()
                .into_iter()
                .flatten()
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("js"))
                .collect();
            files.sort();
            let mut list = Vec::new();
            for p in files {
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("unknown.js")
                    .to_string();
                if prefs.disabled_scripts.iter().any(|d| d == &name) {
                    prefs::log_line(data_dir, &format!("init: skip {name} (disabled in prefs)"));
                    continue;
                }
                if let Ok(code) = fs::read_to_string(&p) {
                    list.push((name, code));
                }
            }
            list
        }
    };

    let tracing = trace_enabled();
    let mut t0_blocks = Vec::new();
    let mut t0_names = Vec::new();
    let mut deferred_count = 0usize;
    let mut total_bytes: usize = bridge.len() + 4096;

    for (name, code) in loaded_scripts {
        if classify_script_tier(&name) != ScriptTier::T0 {
            deferred_count += 1;
            continue;
        }
        let wrapped = wrap_injected_script("t0", &name, &code, tracing);
        total_bytes += wrapped.len() + 1;
        t0_names.push(name);
        t0_blocks.push(wrapped);
    }

    let trace_fn = if tracing {
        r#"window.__dqTrace=function(label,start){try{var now=performance.now();var d=(typeof start==='number')?(' '+(now-start).toFixed(1)+'ms'):'';window.chrome.webview.postMessage(JSON.stringify({type:'log',payload:'[trace-js] @'+now.toFixed(1)+' '+label+d}));}catch(e){}};try{if(window.PerformanceObserver){new PerformanceObserver(function(list){list.getEntries().forEach(function(en){window.__dqTrace('longtask start='+Math.round(en.startTime)+' dur='+Math.round(en.duration),null);});}).observe({entryTypes:['longtask']});}}catch(e){}"#
    } else {
        ""
    };
    let early_js = if tracing {
        format!(
            "(function(){{if(window.top!==window.self)return;var __dqe=performance.now();try{{\n{}\n}}catch(e){{console.error(\"[inject] t0 block error\",e)}}try{{window.__dqTrace&&window.__dqTrace(\"t0-total\",__dqe);}}catch(e){{}}}})();",
            t0_blocks.join("\n")
        )
    } else {
        format!(
            "(function(){{if(window.top!==window.self)return;try{{\n{}\n}}catch(e){{console.error(\"[inject] t0 block error\",e)}}}})();",
            t0_blocks.join("\n")
        )
    };
    prefs::log_line(
        data_dir,
        &format!(
            "init: t0[{}] deferred={} (on-demand via ExecuteScript)",
            t0_names.join(","),
            deferred_count
        ),
    );

    let mut out = String::with_capacity(total_bytes);
    out.push_str("window.__DY_PREFS = ");
    out.push_str(&prefs_json);
    out.push_str(";\nwindow.__DVD_SAVE_DIR = ");
    out.push_str(&save_dir_json);
    out.push_str(";\nwindow.__DY_APP_VERSION = ");
    out.push_str(
        &serde_json::to_string(env!("CARGO_PKG_VERSION")).unwrap_or_else(|_| "\"\"".to_string()),
    );
    out.push_str(";\nwindow.__DY_UPDATE_ERROR = ");
    out.push_str(&update_error_json);
    out.push_str(";\nwindow.__DY_PENDING_UPDATE = ");
    out.push_str(&pending_update_json);
    out.push_str(";\n");
    out.push_str(bridge);
    out.push('\n');
    out.push_str(trace_fn);
    out.push('\n');
    out.push_str(&early_js);
    out.push('\n');
    out
}

fn restore_and_focus_main_window(state: &Rc<AppState>) {
    unsafe {
        if IsIconic(state.hwnd).as_bool() {
            let _ = ShowWindow(state.hwnd, SW_RESTORE);
        } else {
            let _ = ShowWindow(state.hwnd, SW_SHOW);
        }
        let _ = BringWindowToTop(state.hwnd);
        let _ = SetForegroundWindow(state.hwnd);
    }
    if let Some(ctrl) = state.controller.borrow().as_ref() {
        let mut rc = RECT::default();
        unsafe {
            let _ = ctrl.SetIsVisible(true);
            let _ = GetClientRect(state.hwnd, &mut rc);
            let _ = ctrl.SetBounds(rc);
            let _ = ctrl.NotifyParentWindowPositionChanged();
            let _ = ctrl.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
    }
}

fn is_trusted_message_source(source: &str) -> bool {
    is_douyin_url(source)
}

fn handle_web_message(state: &Rc<AppState>, source: &str, raw: &str) {
    let msg: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let kind = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let rpc_id = msg.get("id").and_then(|v| v.as_u64()).unwrap_or(0);

    // Restrict privileged RPCs to trusted Douyin origins so third-party iframes
    // or unexpected navigations cannot invoke host HTTP, clipboard, or prefs APIs.
    if kind != "log" && !is_trusted_message_source(source) {
        prefs::log_line(
            &state.data_dir,
            &format!("[security] blocked web message kind={kind} from untrusted origin"),
        );
        if rpc_id != 0 {
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, false, json!("untrusted origin"));
            }
        }
        return;
    }

    match kind {
        "log" => {
            if let Some(s) = msg.get("payload").and_then(|v| v.as_str()) {
                prefs::log_line(&state.data_dir, s);
            }
        }
        "pipPin" => {
            // Page confirms an actual switch has started (cooldown/arrow checks passed).
            // pipState(true) afterwards releases the pin after a short layout grace period.
            if msg.get("payload").and_then(|v| v.as_bool()).unwrap_or(false) {
                arm_pip_pin(state);
            } else {
                release_pip_pin(state);
            }
        }
        "pipOrientation" => {
            if let Some(payload) = msg.get("payload") {
                let w = payload.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let h = payload.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if w > 0.0 && h > 0.0 {
                    let portrait = payload
                        .get("portrait")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(h > w);
                    set_pip_orientation(state, portrait);
                }
            }
        }
        "pipBackToTab" => {
            PIP_LAST_CLICK_MS.store(0, Ordering::Release);
            state.pip_active.set(false);
            state.minimized.set(false);
            set_pip_wheel_active(false, state.hwnd, &state.data_dir);
            stop_pip_pin(state);
            restore_and_focus_main_window(state);
            if let Some(wv) = state.webview.borrow().as_ref() {
                set_memory_target_low(wv, false);
            }
            prefs::log_line(&state.data_dir, "[pip] back-to-tab -> restored host window");
        }
        "pipState" => {
            let active = msg.get("payload").and_then(|v| v.as_bool()).unwrap_or(false);
            let was_active = state.pip_active.get();
            let last_click = PIP_LAST_CLICK_MS.swap(0, Ordering::AcqRel);
            // If video was already paused when clicking PiP "Back to tab" (outside top-right
            // Close X corner), restore and focus the host window instead of keeping it minimized.
            let recent_back_to_tab_click = !active
                && was_active
                && last_click > 0
                && monotonic_ms().saturating_sub(last_click) <= 700
                && !PIP_LAST_CLICK_CLOSE_CORNER.load(Ordering::Acquire);
            state.pip_active.set(active);
            set_pip_wheel_active(active, state.hwnd, &state.data_dir);
            if active {
                if state.pip_pin.get().is_some() {
                    release_pip_pin(state);
                } else {
                    record_manual_pip_layout(state);
                }
            } else {
                stop_pip_pin(state);
            }
            if recent_back_to_tab_click {
                state.minimized.set(false);
                restore_and_focus_main_window(state);
                if let Some(wv) = state.webview.borrow().as_ref() {
                    set_memory_target_low(wv, false);
                }
                prefs::log_line(&state.data_dir, "[pip] back-to-tab (paused click) -> restored host window");
            } else if let Some(wv) = state.webview.borrow().as_ref() {
                if active {
                    set_memory_target_low(wv, false);
                } else if state.minimized.get() {
                    set_memory_target_low(wv, true);
                    let _ = unsafe {
                        wv.ExecuteScript(
                            w!("document.querySelectorAll('video').forEach(function(v){if(v===document.pictureInPictureElement)return;if(!v.paused&&!v.ended)try{v.pause()}catch(e){}});"),
                            None,
                        )
                    };
                }
            }
            prefs::log_line(&state.data_dir, &format!("[pip] active={active}"));
        }
        "save" => {
            let payload_str = msg
                .get("payload")
                .and_then(|v| v.as_str())
                .unwrap_or("{}");
            let req: downloader::SaveRequest = match serde_json::from_str(payload_str) {
                Ok(r) => r,
                Err(e) => {
                    prefs::log_line(&state.data_dir, &format!("save bad payload: {e}"));
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, false, json!(e.to_string()));
                    }
                    return;
                }
            };
            let hwnd_raw = state.hwnd.0 as usize;
            let data_dir = state.data_dir.clone();
            let prefs_snap = state
                .prefs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            std::thread::spawn(move || {
                let res = downloader::execute_save(req, &prefs_snap, &data_dir);
                post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": res.ok, "result": res }),
                );
            });
        }
        "setPrefs" => {
            let payload_str = msg
                .get("payload")
                .and_then(|v| v.as_str())
                .unwrap_or("{}");
            let ok = {
                let mut guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                match prefs::merge_prefs_patch(&guard, payload_str) {
                    Ok(next) => {
                        *guard = next.clone();
                        let res = prefs::write_prefs(&state.data_dir, &next).is_ok();
                        prefs::log_line(&state.data_dir, &format!("[DouyinSave] prefs saved ok={res}"));
                        res
                    }
                    Err(e) => {
                        prefs::log_line(&state.data_dir, &format!("[DouyinSave] setPrefs invalid payload: {e}"));
                        false
                    }
                }
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, json!(ok));
            }
        }
        "getPrefs" => {
            if let Some(wv) = state.webview.borrow().as_ref() {
                let snap = state.prefs.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let value = serde_json::to_value(snap).unwrap_or(Value::Null);
                send_rpc_reply(wv, rpc_id, true, value);
            }
        }
        "pickDir" => {
            let picked = pick_folder_dialog(state.hwnd);
            prefs::log_line(
                &state.data_dir,
                &format!(
                    "[dir] pick -> {}",
                    picked.as_deref().unwrap_or("(cancelled)")
                ),
            );
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, json!(picked));
            }
        }
        "setDir" => {
            let dir_input = msg
                .get("payload")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let res_val = if dir_input.is_empty() {
                json!({ "ok": false, "err": "empty" })
            } else {
                match validate_writable_dir(&dir_input) {
                    Ok(()) => {
                        let mut g = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                        g.save_dir = Some(dir_input.clone());
                        let ok = prefs::write_prefs(&state.data_dir, &g).is_ok();
                        prefs::log_line(
                            &state.data_dir,
                            &format!("[dir] saved {dir_input} ok={ok}"),
                        );
                        if ok {
                            json!({ "ok": true, "dir": dir_input })
                        } else {
                            json!({ "ok": false, "err": "write prefs failed" })
                        }
                    }
                    Err(err) => {
                        prefs::log_line(
                            &state.data_dir,
                            &format!("[dir] invalid {dir_input} {err}"),
                        );
                        json!({ "ok": false, "err": err })
                    }
                }
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, res_val);
            }
        }
        "liveRecStart" => {
            let Some(payload) = msg.get("payload").cloned() else {
                if let Some(wv) = state.webview.borrow().as_ref() {
                    send_rpc_reply(wv, rpc_id, false, json!("missing liveRecStart payload"));
                }
                return;
            };
            let req: live_recorder::StartRequest = match serde_json::from_value(payload) {
                Ok(r) => r,
                Err(e) => {
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, false, json!(format!("invalid liveRecStart payload: {e}")));
                    }
                    return;
                }
            };
            let hwnd_raw = state.hwnd.0 as usize;
            let data_dir = state.data_dir.clone();
            let prefs_snap = state
                .prefs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let res = live_recorder::start_recording(req, &prefs_snap, &data_dir, move |val| {
                post_json_to_ui(hwnd_raw, val);
            });
            if let Some(wv) = state.webview.borrow().as_ref() {
                match res {
                    Ok(v) => send_rpc_reply(wv, rpc_id, true, v),
                    Err(e) => send_rpc_reply(wv, rpc_id, false, json!(e)),
                }
            }
        }
        "liveRecStop" => {
            let req: live_recorder::StopRequest = msg
                .get("payload")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            let hwnd_raw = state.hwnd.0 as usize;
            std::thread::spawn(move || match live_recorder::stop_recording(req) {
                Ok(v) => post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": true, "result": v }),
                ),
                Err(e) => post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": false, "result": e }),
                ),
            });
        }
        "liveRecStatus" => {
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, live_recorder::status_all());
            }
        }
        "liveRecOpenDir" => {
            let req: live_recorder::OpenDirRequest = msg
                .get("payload")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            let prefs_snap = state
                .prefs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let res = live_recorder::open_dir(req, &prefs_snap);
            if let Some(wv) = state.webview.borrow().as_ref() {
                match res {
                    Ok(v) => send_rpc_reply(wv, rpc_id, true, v),
                    Err(e) => send_rpc_reply(wv, rpc_id, false, json!(e)),
                }
            }
        }
        "http" => {
            let Some(payload) = msg.get("payload").cloned() else {
                if let Some(wv) = state.webview.borrow().as_ref() {
                    send_rpc_reply(wv, rpc_id, false, json!("missing http payload"));
                }
                return;
            };
            let Ok(req) = serde_json::from_value::<HttpReq>(payload) else {
                if let Some(wv) = state.webview.borrow().as_ref() {
                    send_rpc_reply(wv, rpc_id, false, json!("invalid http request"));
                }
                return;
            };
            let hwnd_raw = state.hwnd.0 as usize;
            std::thread::spawn(move || match execute_http(req) {
                Ok(v) => post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": true, "result": v }),
                ),
                Err(e) => post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": false, "result": e }),
                ),
            });
        }
        "checkUpdate" => {
            let hwnd_raw = state.hwnd.0 as usize;
            let data_dir = state.data_dir.clone();
            let skipped = state
                .prefs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .skipped_version
                .clone();
            std::thread::spawn(move || {
                let mut res = updater::check_update();
                if let (Some(skip), Some(obj)) = (skipped.as_deref(), res.as_object_mut()) {
                    if obj.get("hasUpdate").and_then(|v| v.as_bool()).unwrap_or(false)
                        && obj.get("latest").and_then(|v| v.as_str()) == Some(skip)
                    {
                        obj.insert("hasUpdate".into(), json!(false));
                        obj.insert("skipped".into(), json!(true));
                    }
                }
                let latest = res
                    .get("latest")
                    .and_then(|v| v.as_str())
                    .unwrap_or("?");
                let err = res.get("error").and_then(|v| v.as_str()).unwrap_or("");
                prefs::log_line(
                    &data_dir,
                    &format!("[update] check ok={} latest={latest} err={err}", res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false)),
                );
                post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": true, "result": res }),
                );
            });
        }
        "openRepo" => {
            let url = HSTRING::from("https://github.com/KaitoEcho/douyin-web-desktop");
            let r = unsafe {
                ShellExecuteW(None, w!("open"), &url, None, None, SW_SHOWNORMAL)
            };
            let ok = (r.0 as isize) > 32;
            let res = if ok {
                json!({ "ok": true })
            } else {
                json!({ "ok": false, "error": "无法打开系统浏览器" })
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, res);
            }
        }
        "copyLoginCookies" => {
            if let Some(wv) = state.webview.borrow().as_ref() {
                copy_douyin_cookies_to_clipboard(wv, state.hwnd, rpc_id);
            }
        }
        "accountList" => {
            if let Some(wv) = state.webview.borrow().as_ref() {
                let guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                send_rpc_reply(
                    wv,
                    rpc_id,
                    true,
                    json!({
                        "ok": true,
                        "accounts": guard.accounts,
                        "activeAccountId": guard.active_account_id,
                    }),
                );
            }
        }
        "accountAdd" => {
            let name = msg
                .get("payload")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let res = {
                let mut guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                match prefs::add_account(&mut guard, name) {
                    Ok(entry) => {
                        if let Err(e) = prefs::write_prefs(&state.data_dir, &guard) {
                            Err(format!("保存账号列表失败: {e}"))
                        } else {
                            prefs::log_line(&state.data_dir, &format!("[account] added id={} profile={}", entry.id, entry.profile_name));
                            Ok(json!({
                                "ok": true,
                                "account": entry,
                                "accounts": guard.accounts,
                                "activeAccountId": guard.active_account_id,
                            }))
                        }
                    }
                    Err(e) => Err(e),
                }
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                match res {
                    Ok(v) => send_rpc_reply(wv, rpc_id, true, v),
                    Err(e) => send_rpc_reply(wv, rpc_id, false, json!(e)),
                }
            }
        }
        "accountRename" => {
            let id = msg
                .get("payload")
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = msg
                .get("payload")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let res = {
                let mut guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                match prefs::rename_account(&mut guard, id, name) {
                    Ok(entry) => {
                        if let Err(e) = prefs::write_prefs(&state.data_dir, &guard) {
                            Err(format!("保存重命名失败: {e}"))
                        } else {
                            Ok(json!({
                                "ok": true,
                                "account": entry,
                                "accounts": guard.accounts,
                                "activeAccountId": guard.active_account_id,
                            }))
                        }
                    }
                    Err(e) => Err(e),
                }
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                match res {
                    Ok(v) => send_rpc_reply(wv, rpc_id, true, v),
                    Err(e) => send_rpc_reply(wv, rpc_id, false, json!(e)),
                }
            }
        }
        "accountSwitch" => {
            let id = msg
                .get("payload")
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let res = {
                let mut guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                match prefs::switch_account(&mut guard, id) {
                    Ok(entry) => {
                        if let Err(e) = prefs::write_prefs(&state.data_dir, &guard) {
                            Err(format!("保存切换状态失败: {e}"))
                        } else {
                            prefs::log_line(&state.data_dir, &format!("[account] switch -> id={} profile={}", entry.id, entry.profile_name));
                            Ok((
                                entry.profile_name.clone(),
                                json!({
                                    "ok": true,
                                    "account": entry,
                                    "accounts": guard.accounts,
                                    "activeAccountId": guard.active_account_id,
                                }),
                            ))
                        }
                    }
                    Err(e) => Err(e),
                }
            };
            match res {
                Ok((target_profile, val)) => {
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, true, val);
                    }
                    post_switch_account(state.hwnd, target_profile, None);
                }
                Err(e) => {
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, false, json!(e));
                    }
                }
            }
        }
        "accountDelete" => {
            let id = msg
                .get("payload")
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let res = {
                let mut guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
                match prefs::delete_account(&mut guard, id) {
                    Ok((removed, was_active)) => {
                        if let Err(e) = prefs::write_prefs(&state.data_dir, &guard) {
                            Err(format!("保存删除结果失败: {e}"))
                        } else {
                            prefs::log_line(&state.data_dir, &format!("[account] deleted id={} was_active={}", removed.id, was_active));
                            Ok((
                                removed.profile_name.clone(),
                                was_active,
                                json!({
                                    "ok": true,
                                    "removed": removed,
                                    "switchedToDefault": was_active,
                                    "accounts": guard.accounts,
                                    "activeAccountId": guard.active_account_id,
                                }),
                            ))
                        }
                    }
                    Err(e) => Err(e),
                }
            };
            match res {
                Ok((removed_profile, was_active, val)) => {
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, true, val);
                    }
                    if was_active {
                        post_switch_account(state.hwnd, String::new(), Some(removed_profile));
                    } else {
                        cleanup_profile_dir_async(
                            state.profile_dir.clone(),
                            state.data_dir.clone(),
                            removed_profile,
                            0,
                        );
                    }
                }
                Err(e) => {
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, false, json!(e));
                    }
                }
            }
        }
        "requestScripts" => {
            if let Some(group) = msg.get("payload").and_then(|v| v.as_str()) {
                dispatch_script_group(state, group);
            }
        }
        "getCacheInfo" => {
            let data_dir = state.data_dir.clone();
            let profile_dir = prefs::resolve_profile_dir(&data_dir);
            let hwnd_raw = state.hwnd.0 as usize;
            std::thread::spawn(move || {
                let info = prefs::inspect_cache(&data_dir, &profile_dir);
                post_json_to_ui(
                    hwnd_raw,
                    json!({
                        "type": "rpc",
                        "id": rpc_id,
                        "ok": true,
                        "result": {
                            "ok": true,
                            "cleanableBytes": info.cleanable_bytes,
                            "cacheAndCodeCacheBytes": info.cache_and_code_cache_bytes,
                            "thresholdBytes": prefs::CACHE_WARN_THRESHOLD_BYTES,
                            "exceedsThreshold": info.exceeds_threshold,
                            "dataBytes": info.data_bytes,
                            "logBytes": info.log_bytes,
                            "lastCleanedBytes": info.last_cleaned_bytes
                        }
                    }),
                );
            });
        }
        "restartAndCleanCache" => {
            static CACHE_CLEANUP_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
            if CACHE_CLEANUP_IN_PROGRESS.swap(true, Ordering::AcqRel) {
                if let Some(wv) = state.webview.borrow().as_ref() {
                    send_rpc_reply(
                        wv,
                        rpc_id,
                        true,
                        json!({ "ok": false, "error": "正在重启并清理缓存，请稍候。" }),
                    );
                }
                return;
            }
            let res = (|| -> std::result::Result<(), String> {
                prefs::request_cache_cleanup(&state.data_dir)?;
                let exe = std::env::current_exe()
                    .map_err(|e| format!("无法获取程序路径：{e}"))?;
                let mut cmd = std::process::Command::new(exe);
                cmd.arg("--clean-cache-after-pid")
                    .arg(std::process::id().to_string());
                if let Err(e) = cmd.spawn() {
                    let _ = fs::remove_file(state.data_dir.join(prefs::CACHE_CLEANUP_MARKER));
                    return Err(format!("重启失败：{e}"));
                }
                Ok(())
            })();
            match res {
                Ok(()) => {
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, true, json!({ "ok": true, "restarting": true }));
                    }
                    let hwnd_raw = state.hwnd.0 as usize;
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(120));
                        unsafe {
                            let _ = PostMessageW(Some(HWND(hwnd_raw as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
                        }
                    });
                }
                Err(e) => {
                    CACHE_CLEANUP_IN_PROGRESS.store(false, Ordering::Release);
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        send_rpc_reply(wv, rpc_id, true, json!({ "ok": false, "error": e }));
                    }
                }
            }
        }
        "fullscreen" => {
            let action = msg.get("payload").and_then(|v| v.as_str()).unwrap_or("toggle");
            let active = match action {
                "enter" => set_borderless_fullscreen(state, true),
                "exit" => set_borderless_fullscreen(state, false),
                "state" => state.fullscreen_backup.borrow().is_some(),
                _ => {
                    let entering = state.fullscreen_backup.borrow().is_none();
                    set_borderless_fullscreen(state, entering)
                }
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, json!({ "ok": true, "fullscreen": active }));
            }
        }
        "startUpdate" => {
            if UPDATE_IN_PROGRESS.swap(true, Ordering::AcqRel) {
                if let Some(wv) = state.webview.borrow().as_ref() {
                    send_rpc_reply(
                        wv,
                        rpc_id,
                        true,
                        json!({ "ok": false, "error": "更新正在进行中，请稍候。" }),
                    );
                }
                return;
            }
            let hwnd_raw = state.hwnd.0 as usize;
            let data_dir = state.data_dir.clone();
            std::thread::spawn(move || {
                let _guard = UpdateInProgressGuard;
                let out = match updater::prepare_update(&data_dir) {
                    Ok(v) => v,
                    Err(e) => {
                        prefs::log_line(&data_dir, &format!("[update] prepare failed: {e}"));
                        json!({ "ok": false, "error": e })
                    }
                };
                let ok = out.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                if ok {
                    prefs::log_line(
                        &data_dir,
                        &format!(
                            "[update] prepared version={}",
                            out.get("version").and_then(|v| v.as_str()).unwrap_or("?")
                        ),
                    );
                }
                post_json_to_ui(
                    hwnd_raw,
                    json!({ "type": "rpc", "id": rpc_id, "ok": true, "result": out }),
                );
                if ok {
                    std::thread::sleep(Duration::from_millis(800));
                    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
                    unsafe {
                        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                    }
                }
            });
        }
        _ => {}
    }
}

fn show_webview2_init_error_dialog(hwnd: HWND, data_dir: &Path, detail: &str) {
    let log_path = data_dir.join("launcher.log");
    let text = format!(
        "无法初始化 Microsoft Edge WebView2 运行时，页面无法加载。\r\n\r\n详情：{detail}\r\n\r\n请确认系统已安装 Microsoft Edge WebView2 Runtime（可从 https://developer.microsoft.com/microsoft-edge/webview2/ 下载安装）后重试。\r\n\r\n日志：{}",
        log_path.display()
    );
    let text_h = HSTRING::from(text);
    let caption_h = HSTRING::from("抖音桌面版 · WebView2 初始化失败");
    let owner = if hwnd.0.is_null() { None } else { Some(hwnd) };
    unsafe {
        let _ = MessageBoxW(owner, &text_h, &caption_h, MB_OK | MB_ICONERROR);
        if !hwnd.0.is_null() {
            let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

fn setup_webview(state: Rc<AppState>, profile_dir: PathBuf) {
    std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "FF0F0F10");
    let _ = fs::create_dir_all(&profile_dir);
    startup_log(&state.data_dir, "webview: setup begin");
    let profile_h = HSTRING::from(profile_dir.to_string_lossy().as_ref());

    let mut args = String::from("--disable-background-networking --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --no-first-run --no-default-browser-check");
    if let Ok(port) = std::env::var("DY_REMOTE_DEBUG_PORT") {
        let p = port.trim();
        if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) {
            args.push_str(&format!(" --remote-debugging-port={p}"));
        }
    }

    let options = CoreWebView2EnvironmentOptions::default();
    unsafe {
        options.set_additional_browser_arguments(args);
    }
    let env_opts: ICoreWebView2EnvironmentOptions = options.into();

    let state_env = state.clone();
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(
        move |result, env| {
            if let Err(ref e) = result {
                prefs::log_line(&state_env.data_dir, &format!("env init failed: {e:?}"));
                startup_log(&state_env.data_dir, "webview: environment failed");
                show_webview2_init_error_dialog(state_env.hwnd, &state_env.data_dir, &format!("Environment error: {e:?}"));
                return Ok(());
            }
            let Some(env) = env else {
                prefs::log_line(&state_env.data_dir, "env init returned None");
                show_webview2_init_error_dialog(state_env.hwnd, &state_env.data_dir, "Environment returned None");
                return Ok(());
            };
            startup_log(&state_env.data_dir, "webview: environment ready");
            trace(&state_env.data_dir, "environment ready");
            *state_env.environment.borrow_mut() = Some(env.clone());
            let initial_profile = {
                let g = state_env.prefs.lock().unwrap_or_else(|e| e.into_inner());
                prefs::active_profile_name(&g)
            };
            attach_controller(state_env.clone(), env, initial_profile);
            Ok(())
        },
    ));

    startup_log(&state.data_dir, "webview: environment requested");
    unsafe {
        if let Err(e) = CreateCoreWebView2EnvironmentWithOptions(
            None,
            &profile_h,
            &env_opts,
            &handler,
        ) {
            prefs::log_line(&state.data_dir, &format!("CreateCoreWebView2EnvironmentWithOptions call failed: {e:?}"));
            show_webview2_init_error_dialog(state.hwnd, &state.data_dir, &format!("{e:?}"));
        }
    }
    trace(
        &state.data_dir,
        "CreateCoreWebView2EnvironmentWithOptions requested",
    );
}

fn fallback_to_default_profile(state: &Rc<AppState>, env: &ICoreWebView2Environment, failed_profile: &str, reason: &str) {
    prefs::log_line(
        &state.data_dir,
        &format!("[account] profile '{failed_profile}' init failed ({reason}); falling back to default profile"),
    );
    {
        let mut guard = state.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.active_account_id = prefs::DEFAULT_ACCOUNT_ID.to_string();
        let _ = prefs::write_prefs(&state.data_dir, &guard);
    }
    attach_controller(state.clone(), env.clone(), String::new());
}

fn attach_controller(state_env: Rc<AppState>, env: ICoreWebView2Environment, profile_name: String) {
    let state_ctrl = state_env.clone();
    let app_dir_c = state_env.app_dir.clone();
    let env_for_fallback = env.clone();
    let profile_for_cb = profile_name.clone();

    let ctrl_handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
        move |res, ctrl| {
                    if let Err(ref e) = res {
                        prefs::log_line(&state_ctrl.data_dir, &format!("ctrl failed: {e:?}"));
                        startup_log(&state_ctrl.data_dir, "webview: controller failed");
                        if !profile_for_cb.is_empty() {
                            fallback_to_default_profile(&state_ctrl, &env_for_fallback, &profile_for_cb, &format!("{e:?}"));
                            return Ok(());
                        }
                        show_webview2_init_error_dialog(state_ctrl.hwnd, &state_ctrl.data_dir, &format!("Controller error: {e:?}"));
                        return Ok(());
                    }
                    let Some(ctrl) = ctrl else {
                        prefs::log_line(&state_ctrl.data_dir, "ctrl init returned None");
                        if !profile_for_cb.is_empty() {
                            fallback_to_default_profile(&state_ctrl, &env_for_fallback, &profile_for_cb, "Controller returned None");
                            return Ok(());
                        }
                        show_webview2_init_error_dialog(state_ctrl.hwnd, &state_ctrl.data_dir, "Controller returned None");
                        return Ok(());
                    };
                    let wv = match unsafe { ctrl.CoreWebView2() } {
                        Ok(w) => w,
                        Err(e) => {
                            prefs::log_line(&state_ctrl.data_dir, &format!("CoreWebView2() failed: {e:?}"));
                            show_webview2_init_error_dialog(state_ctrl.hwnd, &state_ctrl.data_dir, &format!("CoreWebView2 error: {e:?}"));
                            return Ok(());
                        }
                    };
                    let mut browser_pid = 0u32;
                    if unsafe { wv.BrowserProcessId(&mut browser_pid) }.is_ok() && browser_pid != 0 {
                        WEBVIEW_BROWSER_PID.store(browser_pid, Ordering::Relaxed);
                        prefs::log_line(
                            &state_ctrl.data_dir,
                            &format!("[webview] browser_pid={browser_pid}"),
                        );
                    }
                    startup_log(&state_ctrl.data_dir, "webview: controller ready");
                    trace(&state_ctrl.data_dir, "controller ready");
                    if let Ok(exe) = std::env::current_exe() {
                        if let Some(install_dir) = exe.parent() {
                            updater::confirm_boot(install_dir, &state_ctrl.data_dir);
                        }
                    }

                    unsafe {
                        if let Ok(c2) = ctrl.cast::<ICoreWebView2Controller2>() {
                            let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                                A: 255,
                                R: 0x0F,
                                G: 0x0F,
                                B: 0x10,
                            });
                        }
                        let mut rc = RECT::default();
                        let _ = GetClientRect(state_ctrl.hwnd, &mut rc);
                        let _ = ctrl.SetBounds(rc);
                        let _ = ctrl.SetIsVisible(!state_ctrl.splash_active.get());
                        if state_ctrl.splash_active.get() {
                            let _ = SetTimer(
                                Some(state_ctrl.hwnd),
                                SPLASH_HIDE_TIMER_ID,
                                SPLASH_FALLBACK_MS,
                                None,
                            );
                        }
                        if let Ok(settings) = wv.Settings() {
                            let _ = settings.SetAreDefaultContextMenusEnabled(true);
                            let _ = settings.SetIsStatusBarEnabled(false);
                            let _ = settings.SetIsBuiltInErrorPageEnabled(true);
                            let _ = settings.SetAreDevToolsEnabled(true);
                            let _ = settings.SetAreHostObjectsAllowed(false);
                            if let Ok(s8) = settings.cast::<ICoreWebView2Settings8>() {
                                let _ = s8.SetIsReputationCheckingRequired(false);
                            }
                        }
                    }

                    trace(&state_ctrl.data_dir, "waiting preloaded init script");
                    let init_js = match state_ctrl.init_script.borrow_mut().take() {
                        Some(handle) => handle.join().unwrap_or_default(),
                        None => {
                            let g = state_ctrl.prefs.lock().unwrap_or_else(|e| e.into_inner());
                            build_init_script(&app_dir_c, &g, &state_ctrl.data_dir, None)
                        }
                    };
                    trace(&state_ctrl.data_dir, "init script ready");
                    let init_len = init_js.len();
                    let init_h = HSTRING::from(init_js);
                    let trace_dir_add = state_ctrl.data_dir.clone();
                    let add_handler = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(
                        Box::new(move |_, _| {
                            trace(&trace_dir_add, "AddScriptToExecuteOnDocumentCreated completed");
                            Ok(())
                        }),
                    );
                    trace(
                        &state_ctrl.data_dir,
                        &format!("init script built bytes={init_len}"),
                    );
                    unsafe {
                        let _ = wv.AddScriptToExecuteOnDocumentCreated(&init_h, &add_handler);
                    }
                    trace(
                        &state_ctrl.data_dir,
                        "AddScriptToExecuteOnDocumentCreated requested",
                    );

                    let state_msg = state_ctrl.clone();
                    let mut msg_token = 0i64;
                    let msg_handler = WebMessageReceivedEventHandler::create(Box::new(
                        move |_, args| {
                            if let Some(args) = args {
                                let mut src_pw = PWSTR::null();
                                let source = if unsafe { args.Source(&mut src_pw) }.is_ok() {
                                    let s = unsafe { src_pw.to_string() }.unwrap_or_default();
                                    unsafe { CoTaskMemFree(Some(src_pw.0 as *const _)) };
                                    s
                                } else {
                                    String::new()
                                };
                                let mut pw = PWSTR::null();
                                if unsafe { args.TryGetWebMessageAsString(&mut pw) }.is_ok() {
                                    let msg = unsafe { pw.to_string() };
                                    unsafe { CoTaskMemFree(Some(pw.0 as *const _)) };
                                    if let Ok(s) = msg {
                                        handle_web_message(&state_msg, &source, &s);
                                    }
                                }
                            }
                            Ok(())
                        },
                    ));
                    unsafe {
                        let _ = wv.add_WebMessageReceived(&msg_handler, &mut msg_token);
                    }

                    let mut nw_token = 0i64;
                    let nw_handler = NewWindowRequestedEventHandler::create(Box::new(
                        move |sender, args| {
                            let Some(args) = args else { return Ok(()) };
                            let mut pw = PWSTR::null();
                            if unsafe { args.Uri(&mut pw) }.is_ok() {
                                let uri_res = unsafe { pw.to_string() };
                                unsafe { CoTaskMemFree(Some(pw.0 as *const _)) };
                                if let Ok(uri) = uri_res {
                                    if is_douyin_url(&uri) {
                                        let _ = unsafe { args.SetHandled(true) };
                                        if let Some(wv) = sender {
                                            let u = HSTRING::from(uri);
                                            unsafe {
                                                let _ = wv.Navigate(&u);
                                            }
                                        }
                                    } else if uri.starts_with("https://")
                                        || uri.starts_with("http://")
                                    {
                                        let _ = unsafe { args.SetHandled(true) };
                                        let u = HSTRING::from(uri);
                                        unsafe {
                                            ShellExecuteW(
                                                None,
                                                w!("open"),
                                                &u,
                                                None,
                                                None,
                                                SW_SHOWNORMAL,
                                            );
                                        }
                                    }
                                }
                            }
                            Ok(())
                        },
                    ));
                    unsafe {
                        let _ = wv.add_NewWindowRequested(&nw_handler, &mut nw_token);
                    }

                    let mut pf_token = 0i64;
                    let d_pf = state_ctrl.data_dir.clone();
                    let state_pf = state_ctrl.clone();
                    let pf_handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                        let _ = unsafe { args.ProcessFailedKind(&mut kind) };
                        let (reason, exit_code) = match args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                            Ok(a2) => {
                                let mut r = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                                let mut ec = 0i32;
                                let _ = unsafe { a2.Reason(&mut r) };
                                let _ = unsafe { a2.ExitCode(&mut ec) };
                                (format!("{r:?}"), ec)
                            }
                            Err(_) => ("unknown".to_string(), 0),
                        };
                        prefs::log_line(
                            &d_pf,
                            &format!("[webview] ProcessFailed kind={kind:?} reason={reason} exitCode={exit_code}"),
                        );
                        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                        {
                            let now = monotonic_ms();
                            let prev = LAST_RENDER_CRASH_MS.load(Ordering::Relaxed);
                            // Cooldown prevents infinite reload loops on persistent renderer crashes.
                            if prev == 0 || now.saturating_sub(prev) >= 30_000 {
                                LAST_RENDER_CRASH_MS.store(now, Ordering::Relaxed);
                                if let Some(wv) = sender {
                                    prefs::log_line(&d_pf, "[webview] attempting auto Reload after renderer exit");
                                    let _ = unsafe { wv.Reload() };
                                }
                            }
                        } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED {
                            // Refresh controller bounds/position to re-attach DirectComposition swapchain after GPU reset.
                            if let Some(ctrl) = state_pf.controller.borrow().as_ref() {
                                let mut rc = RECT::default();
                                unsafe {
                                    let _ = GetClientRect(state_pf.hwnd, &mut rc);
                                    let _ = ctrl.SetBounds(rc);
                                    let _ = ctrl.NotifyParentWindowPositionChanged();
                                }
                            }
                        } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                            let text_h = HSTRING::from("WebView2 浏览器进程已退出，请重启抖音桌面版。");
                            let caption_h = HSTRING::from("抖音桌面版 · 进程异常");
                            unsafe {
                                let _ = MessageBoxW(None, &text_h, &caption_h, MB_OK | MB_ICONERROR);
                            }
                        }
                        Ok(())
                    }));
                    unsafe {
                        let _ = wv.add_ProcessFailed(&pf_handler, &mut pf_token);
                    }

                      let target_h = HSTRING::from(TARGET_URL);
                      let d1 = state_ctrl.data_dir.clone();
                      let state_nav = state_ctrl.clone();
                      let mut tok_ns = 0i64;
                      let h_ns = NavigationStartingEventHandler::create(Box::new(move |_, _| {
                          state_nav.nav_generation.set(state_nav.nav_generation.get().wrapping_add(1));
                          state_nav.injected_groups.borrow_mut().clear();
                          state_nav.pip_active.set(false);
                          set_pip_wheel_active(false, state_nav.hwnd, &state_nav.data_dir);
                          stop_pip_pin(&state_nav);
                          startup_log(&d1, "event NavigationStarting");
                          Ok(())
                      }));
                    unsafe {
                        let _ = wv.add_NavigationStarting(&h_ns, &mut tok_ns);
                    }
                    let d2 = state_ctrl.data_dir.clone();
                    let state_cl = state_ctrl.clone();
                    let mut tok_cl = 0i64;
                    let h_cl = ContentLoadingEventHandler::create(Box::new(move |_, _| {
                        startup_log(&d2, "event ContentLoading");
                        if state_cl.splash_active.get() {
                            unsafe {
                                let _ = SetTimer(
                                    Some(state_cl.hwnd),
                                    SPLASH_HIDE_TIMER_ID,
                                    SPLASH_CONTENT_DELAY_MS,
                                    None,
                                );
                            }
                        }
                        Ok(())
                    }));
                    unsafe {
                        let _ = wv.add_ContentLoading(&h_cl, &mut tok_cl);
                    }
                    let d3 = state_ctrl.data_dir.clone();
                    let state_nc = state_ctrl.clone();
                    let mut tok_nc = 0i64;
                    let h_nc = NavigationCompletedEventHandler::create(Box::new(
                        move |_, args| {
                            let mut success = BOOL(0);
                            let mut error = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                            if let Some(args) = args {
                                unsafe {
                                    let _ = args.IsSuccess(&mut success);
                                    let _ = args.WebErrorStatus(&mut error);
                                }
                            }
                            startup_log(
                                &d3,
                                &format!(
                                    "event NavigationCompleted success={} webErrorStatus={:?}",
                                    success.as_bool(),
                                    error
                                ),
                            );
                            dismiss_splash(&state_nc);
                            if success.as_bool() {
                                let nav_gen = state_nc.nav_generation.get();
                                let hwnd_raw = state_nc.hwnd.0 as usize;
                                std::thread::spawn(move || {
                                    std::thread::sleep(Duration::from_millis(600));
                                    unsafe {
                                        let _ = PostMessageW(
                                            Some(HWND(hwnd_raw as *mut _)),
                                            WM_DWD_FALLBACK_T1,
                                            WPARAM(0),
                                            LPARAM(nav_gen as isize),
                                        );
                                    }
                                });
                                if !state_nc.cache_alert_checked.replace(true) {
                                    let data_dir_c = state_nc.data_dir.clone();
                                    let profile_dir_c = state_nc.profile_dir.clone();
                                    std::thread::spawn(move || {
                                        let info = prefs::inspect_cache(&data_dir_c, &profile_dir_c);
                                        if info.exceeds_threshold {
                                            prefs::log_line(
                                                &data_dir_c,
                                                &format!(
                                                    "[cache] alert: Cache+CodeCache={}MB > 500MB",
                                                    info.cache_and_code_cache_bytes / (1024 * 1024)
                                                ),
                                            );
                                        }
                                        post_json_to_ui(
                                            hwnd_raw,
                                            json!({
                                                "type": "cacheAlert",
                                                "payload": {
                                                    "cleanableBytes": info.cleanable_bytes,
                                                    "cacheAndCodeCacheBytes": info.cache_and_code_cache_bytes,
                                                    "thresholdBytes": prefs::CACHE_WARN_THRESHOLD_BYTES,
                                                    "exceedsThreshold": info.exceeds_threshold
                                                }
                                            }),
                                        );
                                    });
                                }
                            }
                            Ok(())
                        },
                    ));
                    unsafe {
                        let _ = wv.add_NavigationCompleted(&h_nc, &mut tok_nc);
                    }
                    if let Ok(wv2) = wv.cast::<ICoreWebView2_2>() {
                        let d4 = state_ctrl.data_dir.clone();
                        let state_dc = state_ctrl.clone();
                        let mut tok_dc = 0i64;
                        let h_dc = DOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                            startup_log(&d4, "event DOMContentLoaded");
                            dismiss_splash(&state_dc);
                            Ok(())
                        }));
                        unsafe {
                            let _ = wv2.add_DOMContentLoaded(&h_dc, &mut tok_dc);
                        }
                    }
                    trace(&state_ctrl.data_dir, "Navigate requested");
                    unsafe {
                        match wv.Navigate(&target_h) {
                            Ok(()) => startup_log(&state_ctrl.data_dir, "webview: navigate accepted"),
                            Err(e) => startup_log(
                                &state_ctrl.data_dir,
                                &format!("webview: navigate rejected {e:?}"),
                            ),
                        }
                    }
                    trace(&state_ctrl.data_dir, "Navigate call returned");

                    *state_ctrl.controller.borrow_mut() = Some(ctrl);
                    *state_ctrl.webview.borrow_mut() = Some(wv);
                    Ok(())
                },
            ));

            let create_res = unsafe {
                if profile_name.is_empty() {
                    env.CreateCoreWebView2Controller(state_env.hwnd, &ctrl_handler)
                } else {
                    match env.cast::<ICoreWebView2Environment10>() {
                        Ok(env10) => match env10.CreateCoreWebView2ControllerOptions() {
                            Ok(opts) => {
                                let pn_h = HSTRING::from(profile_name.as_str());
                                let _ = opts.SetProfileName(&pn_h);
                                env10.CreateCoreWebView2ControllerWithOptions(
                                    state_env.hwnd,
                                    &opts,
                                    &ctrl_handler,
                                )
                            }
                            Err(e) => Err(e),
                        },
                        Err(e) => Err(e),
                    }
                }
            };
            if let Err(e) = create_res {
                prefs::log_line(
                    &state_env.data_dir,
                    &format!("CreateCoreWebView2Controller(profile={profile_name}) call failed: {e:?}"),
                );
                if !profile_name.is_empty() {
                    fallback_to_default_profile(&state_env, &env, &profile_name, &format!("{e:?}"));
                    return;
                }
                show_webview2_init_error_dialog(state_env.hwnd, &state_env.data_dir, &format!("{e:?}"));
            }
            startup_log(&state_env.data_dir, "webview: controller requested");
            trace(&state_env.data_dir, "CreateCoreWebView2Controller requested");
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let ptr = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *const Rc<AppState>;
    match msg {
        WM_ACTIVATE => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                let active = (wparam.0 & 0xFFFF) != WA_INACTIVE as usize;
                if state.fullscreen_backup.borrow().is_some() {
                    let after = if active { HWND_TOPMOST } else { HWND_NOTOPMOST };
                    unsafe {
                        let _ = SetWindowPos(
                            hwnd,
                            Some(after),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                        );
                    }
                }
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_KEYDOWN => {
            let mut handled = false;
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                let shortcut = state
                    .prefs
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .fullscreen_shortcut
                    .clone();
                if let Some(spec) =
                    prefs::parse_fullscreen_shortcut(shortcut.as_deref().unwrap_or("F11"))
                {
                    if (lparam.0 & (1 << 30)) == 0
                        && wparam.0 == spec.vk as usize
                        && shortcut_modifiers_match(&spec)
                    {
                        let entering = state.fullscreen_backup.borrow().is_none();
                        set_borderless_fullscreen(state, entering);
                        handled = true;
                    }
                }
            }
            if handled {
                LRESULT(0)
            } else {
                unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
            }
        }
        WM_PAINT => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if state.splash_active.get() {
                    paint_splash(hwnd, state.splash_icon);
                    return LRESULT(0);
                }
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_SIZE => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if state.splash_active.get() {
                    unsafe {
                        let _ = InvalidateRect(Some(hwnd), None, false);
                    }
                }
                if let Some(ctrl) = state.controller.borrow().as_ref() {
                    let mut rc = RECT::default();
                    unsafe {
                        let _ = GetClientRect(hwnd, &mut rc);
                        let _ = ctrl.SetBounds(rc);
                    }
                }
                if let Some(wv) = state.webview.borrow().as_ref() {
                    if wparam.0 == SIZE_MINIMIZED as usize {
                        state.minimized.set(true);
                        let pip = state.pip_active.get();
                        set_memory_target_low(wv, !pip);
                        let _ = unsafe {
                            wv.ExecuteScript(
                                w!("document.querySelectorAll('video').forEach(function(v){if(v===document.pictureInPictureElement)return;if(!v.paused&&!v.ended)try{v.pause()}catch(e){}});"),
                                None,
                            )
                        };
                    } else if wparam.0 == SIZE_RESTORED as usize
                        || wparam.0 == SIZE_MAXIMIZED as usize
                    {
                        let was_minimized = state.minimized.replace(false);
                        set_memory_target_low(wv, false);
                        if was_minimized {
                            if let Some(ctrl) = state.controller.borrow().as_ref() {
                                let mut rc = RECT::default();
                                unsafe {
                                    if !state.splash_active.get() {
                                        let _ = ctrl.SetIsVisible(true);
                                    }
                                    let _ = GetClientRect(hwnd, &mut rc);
                                    let _ = ctrl.SetBounds(rc);
                                    let _ = ctrl.NotifyParentWindowPositionChanged();
                                }
                            }
                        }
                    }
                }
            }
            LRESULT(0)
        }
        WM_DPICHANGED => {
            if lparam.0 != 0 {
                let suggested = unsafe { &*(lparam.0 as *const RECT) };
                unsafe {
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        suggested.left,
                        suggested.top,
                        suggested.right - suggested.left,
                        suggested.bottom - suggested.top,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
            }
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if let Some(ctrl) = state.controller.borrow().as_ref() {
                    let mut rc = RECT::default();
                    unsafe {
                        let _ = GetClientRect(hwnd, &mut rc);
                        let _ = ctrl.SetBounds(rc);
                        let _ = ctrl.NotifyParentWindowPositionChanged();
                    }
                }
            }
            LRESULT(0)
        }
        WM_TIMER => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if wparam.0 == PIP_PIN_TIMER_ID {
                    enforce_pip_pin(state);
                } else if wparam.0 == SPLASH_HIDE_TIMER_ID {
                    dismiss_splash(state);
                }
            }
            LRESULT(0)
        }
        WM_APP_PIP_WHEEL => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if state.pip_active.get() {
                if let Some(wv) = state.webview.borrow().as_ref() {
                    let cmd = if wparam.0 as isize > 0 { "prev" } else { "next" };
                    remember_pip_candidate(state);
                    call_pip_cmd(wv, cmd);
                    prefs::log_line(&state.data_dir, &format!("[pip] wheel cmd={cmd}"));
                }
                }
            }
            LRESULT(0)
        }
        WM_APP_POST_JSON => {
            if lparam.0 != 0 {
                let boxed = unsafe { Box::from_raw(lparam.0 as *mut String) };
                if !ptr.is_null() {
                    let state = unsafe { &*ptr };
                    if let Some(wv) = state.webview.borrow().as_ref() {
                        let h = HSTRING::from(boxed.as_str());
                        unsafe {
                            let _ = wv.PostWebMessageAsJson(&h);
                        }
                    }
                }
            }
            LRESULT(0)
        }
        WM_DWD_INJECT_SCRIPT => {
            if lparam.0 != 0 {
                let payload = unsafe { Box::from_raw(lparam.0 as *mut InjectScriptPayload) };
                if !ptr.is_null() {
                    let state = unsafe { &*ptr };
                    if payload.nav_gen == state.nav_generation.get() {
                        if let Some(wv) = state.webview.borrow().as_ref() {
                            let h = HSTRING::from(payload.code.as_str());
                            let res = unsafe { wv.ExecuteScript(&h, None) };
                            if let Err(e) = res {
                                prefs::log_line(
                                    &state.data_dir,
                                    &format!(
                                        "[inject] FAIL group={} script={} err={e}",
                                        payload.group, payload.name
                                    ),
                                );
                            }
                        }
                    }
                }
            }
            LRESULT(0)
        }
        WM_DWD_FALLBACK_T1 => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if lparam.0 as u64 == state.nav_generation.get() {
                    dispatch_script_group(state, "t1");
                }
            }
            LRESULT(0)
        }
        WM_DWD_SWITCH_ACCOUNT => {
            if lparam.0 != 0 {
                let payload = unsafe { Box::from_raw(lparam.0 as *mut SwitchAccountPayload) };
                if !ptr.is_null() {
                    let state = unsafe { &*ptr };
                    state.nav_generation.set(state.nav_generation.get().wrapping_add(1));
                    state.injected_groups.borrow_mut().clear();
                    state.pip_active.set(false);
                    set_pip_wheel_active(false, state.hwnd, &state.data_dir);
                    stop_pip_pin(state);
                    *state.webview.borrow_mut() = None;
                    if let Some(old_ctrl) = state.controller.borrow_mut().take() {
                        unsafe {
                            let _ = old_ctrl.Close();
                        }
                    }
                    if let Some(old_profile) = payload.cleanup_profile {
                        cleanup_profile_dir_async(
                            state.profile_dir.clone(),
                            state.data_dir.clone(),
                            old_profile,
                            600,
                        );
                    }
                    let env_opt = state.environment.borrow().clone();
                    if let Some(env) = env_opt {
                        attach_controller(state.clone(), env, payload.profile_name);
                    }
                }
            }
            LRESULT(0)
        }
        WM_DESTROY => {
            live_recorder::stop_all_gracefully(Duration::from_secs(3));
            uninstall_pip_wheel_hook();
            PIP_MAIN_HWND.store(0, Ordering::Relaxed);
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if state.splash_active.replace(false) {
                    unsafe {
                        let _ = KillTimer(Some(state.hwnd), SPLASH_HIDE_TIMER_ID);
                    }
                }
                stop_pip_pin(state);
                if let Some(ctrl) = state.controller.borrow_mut().take() {
                    unsafe {
                        let _ = ctrl.Close();
                    }
                }
                *state.webview.borrow_mut() = None;
            }
            unsafe { PostQuitMessage(0) };
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

struct InstanceGuard(HANDLE);

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

fn acquire_single_instance() -> Option<InstanceGuard> {
    unsafe {
        let mutex = CreateMutexW(None, false, w!("Local\\DouyinWebDesktop_SingleInstance_V2")).ok()?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(mutex);
            if let Ok(existing) = FindWindowW(WINDOW_CLASS, WINDOW_TITLE) {
                if !existing.is_invalid() {
                    if IsIconic(existing).as_bool() {
                        let _ = ShowWindow(existing, SW_RESTORE);
                    }
                    let _ = SetForegroundWindow(existing);
                }
            }
            return None;
        }
        Some(InstanceGuard(mutex))
    }
}

fn main() {
    let cli_args: Vec<String> = std::env::args().collect();
    if cli_args.get(1).map(|s| s.as_str()) == Some("--apply-update") {
        std::process::exit(updater::run_apply_update(&cli_args[1..]));
    }
    if cli_args.get(1).map(|s| s.as_str()) == Some("--rollback-update") {
        std::process::exit(updater::run_rollback_update(&cli_args[1..]));
    }
    let force_clean_cache = if cli_args.get(1).map(|s| s.as_str()) == Some("--clean-cache-after-pid") {
        if let Some(pid) = cli_args.get(2).and_then(|s| s.parse::<u32>().ok()) {
            let _ = updater::wait_for_pid(pid, 10_000);
        }
        true
    } else {
        false
    };
    TRACE_T0.get_or_init(Instant::now);
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }

    let Some(_instance_guard) = acquire_single_instance() else {
        return;
    };

    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let startup_data_dir = prefs::resolve_data_dir();
    updater::cleanup_stale_temp();
    if let updater::Recovery::Exit =
        updater::recover_on_startup(&install_dir, &startup_data_dir)
    {
        return;
    }

    let app_dir = prefs::resolve_app_dir();
    let data_dir = prefs::resolve_data_dir();
    {
        let panic_log_dir = data_dir.clone();
        std::panic::set_hook(Box::new(move |info| {
            prefs::log_line(&panic_log_dir, &format!("[panic] {info}"));
        }));
    }
    let profile_dir = prefs::resolve_profile_dir(&data_dir);
    let initial_prefs = prefs::read_prefs(&data_dir);
    let auto_clean_cache = initial_prefs.auto_clean_cache_over_500mb
        && prefs::cache_and_code_cache_bytes(&profile_dir) > prefs::CACHE_WARN_THRESHOLD_BYTES;
    if auto_clean_cache {
        prefs::log_line(
            &data_dir,
            "[cache] auto-clean triggered on startup (Cache + Code Cache > 500MB)",
        );
    }
    let _ = prefs::cleanup_caches_if_requested(
        &data_dir,
        &profile_dir,
        force_clean_cache || auto_clean_cache,
    );
    prefs::log_line(
        &data_dir,
        &format!("boot v{} (WebView2 + verbatim userscripts)", env!("CARGO_PKG_VERSION")),
    );
    trace(&data_dir, "main start: dirs+prefs ready");
    let preloaded_scripts = match probe_and_load_userscripts(&app_dir, &initial_prefs) {
        Ok((probe, scripts)) => {
            prefs::log_line(
                &data_dir,
                &format!(
                    "[userscripts] dir=\"{}\" readable={} enabled={}",
                    app_dir.join("userscripts").display(),
                    probe.readable,
                    probe.enabled
                ),
            );
            scripts
        }
        Err(reason) => {
            prefs::log_line(&data_dir, &format!("[userscripts] FAIL {reason}"));
            show_userscripts_missing_dialog(&data_dir, &reason);
            return;
        }
    };

    let script_store = Arc::new(preloaded_scripts);

    // Build the document-start T0 bundle off the UI thread while WebView2 boots,
    // reusing the already-read script contents so each file is only read once.
    let init_script_handle = {
        let app_dir_s = app_dir.clone();
        let data_dir_s = data_dir.clone();
        let prefs_s = initial_prefs.clone();
        let store_s = script_store.clone();
        std::thread::spawn(move || {
            build_init_script(&app_dir_s, &prefs_s, &data_dir_s, Some((*store_s).clone()))
        })
    };

    unsafe {
        let hinstance = GetModuleHandleW(None).unwrap_or_default();
        let bg_brush: HBRUSH = CreateSolidBrush(COLORREF(0x00100F0F));
        let ico_path = app_dir.join("assets").join("douyin.ico");
        let ico_h = HSTRING::from(ico_path.to_string_lossy().as_ref());
        let hicon = LoadImageW(
            None,
            &ico_h,
            IMAGE_ICON,
            0,
            0,
            LR_LOADFROMFILE | LR_DEFAULTSIZE,
        )
        .map(|h| HICON(h.0))
        .unwrap_or_default();

        let wc = WNDCLASSW {
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: WINDOW_CLASS,
            hbrBackground: bg_brush,
            hIcon: hicon,
            ..Default::default()
        };
        RegisterClassW(&wc);

        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            WINDOW_CLASS,
            WINDOW_TITLE,
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            1280,
            820,
            None,
            None,
            Some(hinstance.into()),
            None,
        )
        .expect("CreateWindowExW failed");
        apply_native_caption_colors(hwnd);

        let state = Rc::new(AppState {
            hwnd,
            app_dir: app_dir.clone(),
            data_dir: data_dir.clone(),
            profile_dir: profile_dir.clone(),
            prefs: Arc::new(Mutex::new(initial_prefs)),
            script_store,
            nav_generation: Cell::new(1),
            injected_groups: RefCell::new(HashSet::new()),
            cache_alert_checked: Cell::new(false),
            init_script: RefCell::new(Some(init_script_handle)),
            environment: RefCell::new(None),
            controller: RefCell::new(None),
            webview: RefCell::new(None),
            fullscreen_backup: RefCell::new(None),
            pip_active: Cell::new(false),
            pip_pin: Cell::new(None),
            pip_candidate: Cell::new(None),
            pip_portrait: Cell::new(false),
            pip_layout_landscape: Cell::new(None),
            pip_layout_portrait: Cell::new(None),
            minimized: Cell::new(false),
            splash_active: Cell::new(true),
            splash_icon: hicon,
        });
        let raw_state = Box::into_raw(Box::new(state.clone()));
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw_state as isize);
        prefs::log_line(
            &data_dir,
            "[pip] wheel hook deferred until PiP active",
        );

        let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
        trace(&data_dir, "window created+shown; calling setup_webview");
        setup_webview(state, profile_dir);
        {
            let bg_dir = data_dir.clone();
            std::thread::spawn(move || updater::background_check_and_prefetch(&bg_dir));
        }

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = Box::from_raw(raw_state);
        CoUninitialize();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_detection_requires_nonempty_known_session_cookie() {
        assert!(!is_douyin_login_cookie("ttwid", "anon"));
        assert!(!is_douyin_login_cookie("passport_csrf_token", "x"));
        assert!(!is_douyin_login_cookie("sessionid", ""));
        assert!(is_douyin_login_cookie("sessionid", "dummy"));
        assert!(is_douyin_login_cookie("sessionid_ss", "dummy"));
    }

    #[test]
    fn cookie_editor_json_has_full_cookie_attributes() {
        let cookie = ExportedCookie {
            domain: ".douyin.com".into(),
            expiration_date: Some(1799999999.5),
            host_only: false,
            http_only: true,
            name: "sessionid".into(),
            path: "/".into(),
            same_site: "lax".into(),
            secure: true,
            session: false,
            store_id: "0".into(),
            value: "dummy".into(),
        };
        let v = serde_json::to_value(&cookie).unwrap();
        assert_eq!(v["domain"], ".douyin.com");
        assert_eq!(v["expirationDate"], 1799999999.5);
        assert_eq!(v["hostOnly"], false);
        assert_eq!(v["httpOnly"], true);
        assert_eq!(v["name"], "sessionid");
        assert_eq!(v["path"], "/");
        assert_eq!(v["sameSite"], "lax");
        assert_eq!(v["secure"], true);
        assert_eq!(v["session"], false);
        assert_eq!(v["storeId"], "0");
        assert_eq!(v["value"], "dummy");
    }

    #[test]
    fn session_cookie_omits_expiration_and_maps_same_site_values() {
        let cookie = ExportedCookie {
            domain: "www.douyin.com".into(),
            expiration_date: None,
            host_only: true,
            http_only: false,
            name: "x".into(),
            path: "/".into(),
            same_site: same_site_label(COREWEBVIEW2_COOKIE_SAME_SITE_KIND::default()).into(),
            secure: false,
            session: true,
            store_id: "0".into(),
            value: "y".into(),
        };
        let v = serde_json::to_value(&cookie).unwrap();
        assert!(v.get("expirationDate").is_none());
        assert_eq!(v["hostOnly"], true);
        assert_eq!(v["session"], true);
        assert_eq!(v["sameSite"], "no_restriction");
        assert_eq!(same_site_label(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT), "strict");
        assert_eq!(same_site_label(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX), "lax");
    }

    #[test]
    fn userscript_probe_requires_readable_js_and_counts_enabled() {
        let root = std::env::temp_dir().join(format!(
            "dwd-userscript-probe-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let app_dir = root.join("app");
        let scripts_dir = app_dir.join("userscripts");
        let mut prefs = prefs::Prefs::default();

        assert!(probe_userscripts(&app_dir, &prefs).is_err());
        fs::create_dir_all(&scripts_dir).unwrap();
        assert!(probe_userscripts(&app_dir, &prefs).is_err());
        fs::write(scripts_dir.join("notes.txt"), "not a script").unwrap();
        fs::write(scripts_dir.join("broken.js"), [0xffu8, 0xfe]).unwrap();
        assert!(probe_userscripts(&app_dir, &prefs).is_err());

        fs::write(scripts_dir.join("00-core.js"), "console.log('core');").unwrap();
        fs::write(scripts_dir.join("99-optional.js"), "console.log('optional');").unwrap();
        assert_eq!(
            probe_userscripts(&app_dir, &prefs).unwrap(),
            UserscriptsProbe { readable: 2, enabled: 2 }
        );

        prefs.disabled_scripts.push("99-optional.js".to_string());
        assert_eq!(
            probe_userscripts(&app_dir, &prefs).unwrap(),
            UserscriptsProbe { readable: 2, enabled: 1 }
        );
        prefs.disabled_scripts.push("00-core.js".to_string());
        assert!(probe_userscripts(&app_dir, &prefs).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn pip_rect_keeps_native_portrait_width_when_fitting_9_16() {
        let raw = PipRect {
            x: 100,
            y: 50,
            w: 360,
            h: 480,
        };
        let fixed = raw.fit_portrait_9_16();
        assert_eq!(
            fixed,
            PipRect {
                x: 100,
                y: -110,
                w: 360,
                h: 640
            }
        );
        assert_eq!(fixed.right(), raw.right());
        assert_eq!(fixed.bottom(), raw.bottom());
        assert!(fixed.w >= raw.w && fixed.h >= raw.h);
        assert!(fixed.has_aspect(9, 16));
        assert_eq!(fixed.fit_portrait_9_16(), fixed);
    }

    #[test]
    fn pip_rect_normalizes_observed_non_9_16_portrait_without_shrinking_native() {
        // 本机 150% DPI 实测：720x1122 视频被 Chromium 放进 426x664 原生小窗。
        let raw = PipRect {
            x: 2176,
            y: 832,
            w: 426,
            h: 664,
        };
        let fixed = raw.fit_portrait_9_16();
        assert_eq!(
            fixed,
            PipRect {
                x: 2176,
                y: 739,
                w: 426,
                h: 757
            }
        );
        assert_eq!(fixed.right(), raw.right());
        assert_eq!(fixed.bottom(), raw.bottom());
        assert!(fixed.w >= raw.w && fixed.h >= raw.h);
        assert!(fixed.has_aspect(9, 16));
    }

    #[test]
    fn pip_rect_keeps_native_9_16_portrait_unchanged() {
        let native = PipRect {
            x: 1986,
            y: 743,
            w: 426,
            h: 758,
        };
        assert!(native.has_aspect(9, 16));
        assert_eq!(native.fit_portrait_9_16(), native);
    }

    #[test]
    fn pip_manual_layout_reuses_direction_memory_and_fits_first_portrait() {
        let remembered_landscape = PipRect {
            x: 1988,
            y: 1193,
            w: 542,
            h: 305,
        };
        // 实测从竖屏退回后再次手动进入，Chromium 原生提议 428x321；应恢复记住的横屏布局。
        let native_landscape = PipRect {
            x: 1988,
            y: 1175,
            w: 428,
            h: 321,
        };
        assert_eq!(
            manual_pip_layout(Some(remembered_landscape), native_landscape, false),
            (remembered_landscape, false)
        );
        let native_portrait = PipRect {
            x: 2176,
            y: 832,
            w: 426,
            h: 664,
        };
        let fitted = PipRect {
            x: 2176,
            y: 739,
            w: 426,
            h: 757,
        };
        assert_eq!(
            manual_pip_layout(None, native_portrait, true),
            (fitted, true)
        );
        assert_eq!(
            manual_pip_layout(Some(fitted), native_portrait, true),
            (fitted, false)
        );
    }

    #[test]
    fn pip_rect_clamps_offscreen_remembered_layout_to_work_area() {
        let work = RECT {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1032,
        };
        let offscreen = PipRect {
            x: 2400,
            y: 1200,
            w: 426,
            h: 758,
        };
        assert_eq!(
            offscreen.clamp_to_work_area(work),
            PipRect {
                x: 1920 - 426,
                y: 1032 - 758,
                w: 426,
                h: 758,
            }
        );
        let oversized = PipRect {
            x: -50,
            y: -50,
            w: 2500,
            h: 1500,
        };
        assert_eq!(
            oversized.clamp_to_work_area(work),
            PipRect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1032,
            }
        );
    }

    #[test]
    fn trusted_message_source_allows_douyin_and_blocks_external() {
        assert!(is_trusted_message_source("https://www.douyin.com/?recommend=1"));
        assert!(is_trusted_message_source("https://live.douyin.com/12345"));
        assert!(!is_trusted_message_source("https://evil.example.com/"));
        assert!(!is_trusted_message_source("https://douyin.com.evil.example/"));
        assert!(!is_trusted_message_source(""));
    }

    #[test]
    fn safe_removable_profile_name_guards_default_and_traversal() {
        assert!(is_safe_removable_profile_name("dwd_acct_1798720000"));
        assert!(is_safe_removable_profile_name("dwd_acct_1798720000_1"));
        assert!(!is_safe_removable_profile_name(""));
        assert!(!is_safe_removable_profile_name("Default"));
        assert!(!is_safe_removable_profile_name("default"));
        assert!(!is_safe_removable_profile_name("Crashpad"));
        assert!(!is_safe_removable_profile_name("../Default"));
        assert!(!is_safe_removable_profile_name("dwd_a/b"));
        assert!(!is_safe_removable_profile_name("dwd_a\\b"));
        assert!(!is_safe_removable_profile_name("dwd_.."));
    }

    #[test]
    fn classify_script_tier_splits_t0_t1_and_t2_routes() {
        assert_eq!(classify_script_tier("00-gm-shim.js"), ScriptTier::T0);
        assert_eq!(
            classify_script_tier("11-akface-fullscreen.user.js"),
            ScriptTier::T0
        );
        assert_eq!(
            classify_script_tier("10-frequenk-enhancer.user.js"),
            ScriptTier::T1
        );
        assert_eq!(classify_script_tier("16-save-video.js"), ScriptTier::T1);
        assert_eq!(classify_script_tier("21-emoji-manager.js"), ScriptTier::T2Emoji);
        assert_eq!(
            classify_script_tier("26-im-batch-react.user.js"),
            ScriptTier::T2Im
        );
        assert_eq!(
            classify_script_tier("27-im-chat-export.user.js"),
            ScriptTier::T2Im
        );
        assert_eq!(
            classify_script_tier("28-im-video8-fallback.user.js"),
            ScriptTier::T2Im
        );
        assert_eq!(
            classify_script_tier("29-live-record.user.js"),
            ScriptTier::T2Live
        );
        assert_eq!(t1_batch_index("16-save-video.js"), 0);
        assert_eq!(t1_batch_index("10-frequenk-enhancer.user.js"), 1);
        assert_eq!(t1_batch_index("24-video-filter.user.js"), 2);
    }
}
