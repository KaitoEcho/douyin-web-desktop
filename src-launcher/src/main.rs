#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod downloader;
mod prefs;

use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{w, Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, HBRUSH};
use windows::Win32::System::Com::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, ShellExecuteW, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS,
    SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::*;

const WINDOW_CLASS: PCWSTR = w!("DouyinWebDesktopWindow");
const WINDOW_TITLE: PCWSTR = w!("抖音");
const TARGET_URL: &str = "https://www.douyin.com/?recommend=1";
const WM_APP_POST_JSON: u32 = WM_APP + 1;

struct AppState {
    hwnd: HWND,
    data_dir: PathBuf,
    prefs: Arc<Mutex<prefs::Prefs>>,
    controller: RefCell<Option<ICoreWebView2Controller>>,
    webview: RefCell<Option<ICoreWebView2>>,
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

fn post_json_to_ui(hwnd_raw: usize, val: Value) {
    let json_str = val.to_string();
    let boxed = Box::new(json_str);
    let ptr = Box::into_raw(boxed) as isize;
    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_APP_POST_JSON, WPARAM(0), LPARAM(ptr));
    }
}

fn send_rpc_reply(webview: &ICoreWebView2, id: u64, ok: bool, result: Value) {
    let msg = json!({ "type": "rpc", "id": id, "ok": ok, "result": result });
    let s = HSTRING::from(msg.to_string());
    unsafe {
        let _ = webview.PostWebMessageAsJson(&s);
    }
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
    let timeout_ms = req.timeout.unwrap_or(60000).clamp(1000, 120000);
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(timeout_ms))
        .build();
    let method = req.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
    let mut r = agent.request(&method, &req.url);
    if let Some(hdrs) = &req.headers {
        for (k, v) in hdrs {
            r = r.set(k, v);
        }
    }
    let resp = match req.body {
        Some(b) if !b.is_empty() => r.send_string(&b),
        _ => r.call(),
    };
    let resp = match resp {
        Ok(ok) => ok,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(e.to_string()),
    };
    let status = resp.status();
    let status_text = resp.status_text().to_string();
    let final_url = resp.get_url().to_string();
    let rt = req.response_type.as_deref().unwrap_or("text");
    if rt == "blob" || rt == "arraybuffer" {
        let mut buf = Vec::new();
        resp.into_reader()
            .take(128 * 1024 * 1024)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
        Ok(json!({
            "status": status,
            "statusText": status_text,
            "finalUrl": final_url,
            "base64": b64,
            "contentType": ""
        }))
    } else {
        let text = resp.into_string().map_err(|e| e.to_string())?;
        Ok(json!({
            "status": status,
            "statusText": status_text,
            "finalUrl": final_url,
            "responseText": text
        }))
    }
}

fn run_at_of(content: &str) -> &str {
    for line in content.lines().take(40) {
        if let Some(idx) = line.find("@run-at") {
            let rest = line[idx + 7..].trim();
            if let Some(tok) = rest.split_whitespace().next() {
                return tok;
            }
        }
    }
    "document-idle"
}

fn build_init_script(app_dir: &Path, prefs: &prefs::Prefs, data_dir: &Path) -> String {
    let prefs_json = serde_json::to_string(prefs).unwrap_or_else(|_| "{}".to_string());
    let save_dir_json = serde_json::to_string(&prefs::resolve_save_dir(prefs))
        .unwrap_or_else(|_| "\"\"".to_string());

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
      if (!m || m.type !== 'rpc' || !m.id) return;
      var cb = pending[m.id];
      if (!cb) return;
      delete pending[m.id];
      if (m.ok) cb.resolve(m.result);
      else cb.reject(new Error(String(m.result || 'rpc error')));
    });
  }
  window.__dySetPrefs = function(p) { return rpc('setPrefs', p); };
  window.__dySave = function(p) { return rpc('save', p); };
  window.__dyPickDir = function() { return rpc('pickDir', null); };
  window.__dySetDir = function(d) { return rpc('setDir', d); };
  window.__dyHttp = function(o) { return rpc('http', o); };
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
    var s = [].slice.call(arguments).join(' ');
    if (s.indexOf('[DouyinSave]') === 0 || s.indexOf('[inject') === 0 || s.indexOf('[gm-shim]') === 0) sendLog('console: ' + s);
    return origLog.apply(console, arguments);
  };
})();
"#;

    let scripts_dir = app_dir.join("userscripts");
    let mut files: Vec<PathBuf> = fs::read_dir(&scripts_dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("js"))
        .collect();
    files.sort();

    let mut early_blocks = Vec::new();
    let mut late_blocks = Vec::new();
    let mut early_names = Vec::new();
    let mut late_names = Vec::new();

    for p in files {
        let name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown.js")
            .to_string();
        let Ok(code) = fs::read_to_string(&p) else {
            continue;
        };
        let is_early = name.starts_with("00-") || run_at_of(&code) == "document-start";
        let wrapped = format!(
            "(function(){{try{{\n{code}\n;}}catch(e){{console.error(\"[inject {}] {name}\",e)}}}})();",
            if is_early { "early" } else { "late" }
        );
        if is_early {
            early_names.push(name);
            early_blocks.push(wrapped);
        } else {
            late_names.push(name);
            late_blocks.push(wrapped);
        }
    }

    let early_js = format!(
        "(function(){{if(window.top!==window.self)return;try{{\n{}\n}}catch(e){{console.error(\"[inject] early block error\",e)}}}})();",
        early_blocks.join("\n")
    );
    let late_js = if late_blocks.is_empty() {
        String::new()
    } else {
        format!(
            "(function(){{if(window.top!==window.self)return;function __run(){{try{{\n{}\n}}catch(e){{console.error(\"[inject] late error\",e)}}}}if(document.readyState===\"loading\"){{document.addEventListener(\"DOMContentLoaded\",__run,{{once:true}})}}else{{__run()}}}})();",
            late_blocks.join("\n")
        )
    };
    prefs::log_line(
        data_dir,
        &format!(
            "init: early[{}] late[{}]",
            early_names.join(","),
            late_names.join(",")
        ),
    );

    format!(
        "window.__DY_PREFS = {prefs_json};\nwindow.__DVD_SAVE_DIR = {save_dir_json};\n{bridge}\n{early_js}\n{late_js}\n"
    )
}

fn handle_web_message(state: &Rc<AppState>, raw: &str) {
    let msg: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let kind = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let rpc_id = msg.get("id").and_then(|v| v.as_u64()).unwrap_or(0);

    match kind {
        "log" => {
            if let Some(s) = msg.get("payload").and_then(|v| v.as_str()) {
                prefs::log_line(&state.data_dir, s);
            }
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
            let prefs_snap = state.prefs.lock().unwrap().clone();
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
            let ok = if let Ok(mut next) = serde_json::from_str::<prefs::Prefs>(payload_str) {
                let mut guard = state.prefs.lock().unwrap();
                if next.save_dir.is_none() {
                    next.save_dir = guard.save_dir.clone();
                }
                *guard = next.clone();
                let res = prefs::write_prefs(&state.data_dir, &next).is_ok();
                prefs::log_line(&state.data_dir, &format!("[DouyinSave] prefs saved ok={res}"));
                res
            } else {
                false
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, json!(ok));
            }
        }
        "pickDir" => {
            let picked = pick_folder_dialog(state.hwnd);
            prefs::log_line(
                &state.data_dir,
                &format!("[dir] pick -> {}", picked.as_deref().unwrap_or("(cancelled)")),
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
                        let mut g = state.prefs.lock().unwrap();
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
                        prefs::log_line(&state.data_dir, &format!("[dir] invalid {dir_input} {err}"));
                        json!({ "ok": false, "err": err })
                    }
                }
            };
            if let Some(wv) = state.webview.borrow().as_ref() {
                send_rpc_reply(wv, rpc_id, true, res_val);
            }
        }
        "http" => {
            let Some(payload) = msg.get("payload").cloned() else {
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
        _ => {}
    }
}

fn setup_webview(state: Rc<AppState>, app_dir: PathBuf, profile_dir: PathBuf) {
    let _ = fs::create_dir_all(&profile_dir);
    let profile_h = HSTRING::from(profile_dir.to_string_lossy().as_ref());

    let mut args = String::from("--disable-background-networking");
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
            if result.is_err() {
                prefs::log_line(&state_env.data_dir, &format!("env init failed: {result:?}"));
                return Ok(());
            }
            let Some(env) = env else { return Ok(()) };
            let state_ctrl = state_env.clone();
            let app_dir_c = app_dir.clone();

            let ctrl_handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                move |res, ctrl| {
                    if res.is_err() {
                        prefs::log_line(&state_ctrl.data_dir, &format!("ctrl failed: {res:?}"));
                        return Ok(());
                    }
                    let Some(ctrl) = ctrl else { return Ok(()) };
                    let Ok(wv) = (unsafe { ctrl.CoreWebView2() }) else {
                        return Ok(());
                    };

                    unsafe {
                        let mut rc = RECT::default();
                        let _ = GetClientRect(state_ctrl.hwnd, &mut rc);
                        let _ = ctrl.SetBounds(rc);
                        let _ = ctrl.SetIsVisible(true);
                        if let Ok(settings) = wv.Settings() {
                            let _ = settings.SetAreDefaultContextMenusEnabled(true);
                            let _ = settings.SetIsStatusBarEnabled(false);
                            let _ = settings.SetIsBuiltInErrorPageEnabled(true);
                            let _ = settings.SetAreDevToolsEnabled(true);
                        }
                    }

                    let init_js = {
                        let g = state_ctrl.prefs.lock().unwrap();
                        build_init_script(&app_dir_c, &g, &state_ctrl.data_dir)
                    };
                    let init_h = HSTRING::from(init_js);
                    let add_handler = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(
                        Box::new(|_, _| Ok(())),
                    );
                    unsafe {
                        let _ = wv.AddScriptToExecuteOnDocumentCreated(&init_h, &add_handler);
                    }

                    let state_msg = state_ctrl.clone();
                    let mut msg_token = 0i64;
                    let msg_handler = WebMessageReceivedEventHandler::create(Box::new(
                        move |_, args| {
                            if let Some(args) = args {
                                let mut pw = PWSTR::null();
                                if unsafe { args.TryGetWebMessageAsString(&mut pw) }.is_ok() {
                                    if let Ok(s) = unsafe { pw.to_string() } {
                                        handle_web_message(&state_msg, &s);
                                    }
                                    unsafe { CoTaskMemFree(Some(pw.0 as *const _)) };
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
                                if let Ok(uri) = unsafe { pw.to_string() } {
                                    unsafe { CoTaskMemFree(Some(pw.0 as *const _)) };
                                    let _ = unsafe { args.SetHandled(true) };
                                    if uri.contains("douyin.com") || uri.contains("iesdouyin.com") {
                                        if let Some(wv) = sender {
                                            let u = HSTRING::from(uri);
                                            unsafe {
                                                let _ = wv.Navigate(&u);
                                            }
                                        }
                                    } else {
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

                    let target_h = HSTRING::from(TARGET_URL);
                    unsafe {
                        let _ = wv.Navigate(&target_h);
                    }

                    *state_ctrl.controller.borrow_mut() = Some(ctrl);
                    *state_ctrl.webview.borrow_mut() = Some(wv);
                    Ok(())
                },
            ));

            unsafe {
                let _ = env.CreateCoreWebView2Controller(state_env.hwnd, &ctrl_handler);
            }
            Ok(())
        },
    ));

    unsafe {
        let _ = CreateCoreWebView2EnvironmentWithOptions(
            None,
            &profile_h,
            &env_opts,
            &handler,
        );
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let ptr = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *const Rc<AppState>;
    match msg {
        WM_SIZE => {
            if !ptr.is_null() {
                let state = unsafe { &*ptr };
                if let Some(ctrl) = state.controller.borrow().as_ref() {
                    let mut rc = RECT::default();
                    unsafe {
                        let _ = GetClientRect(hwnd, &mut rc);
                        let _ = ctrl.SetBounds(rc);
                    }
                }
                if let Some(wv) = state.webview.borrow().as_ref() {
                    if wparam.0 == SIZE_MINIMIZED as usize {
                        set_memory_target_low(wv, true);
                        let _ = unsafe {
                            wv.ExecuteScript(
                                w!("document.querySelectorAll('video').forEach(function(v){if(!v.paused&&!v.ended)try{v.pause()}catch(e){}});"),
                                None,
                            )
                        };
                    } else if wparam.0 == SIZE_RESTORED as usize
                        || wparam.0 == SIZE_MAXIMIZED as usize
                    {
                        set_memory_target_low(wv, false);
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
        WM_DESTROY => {
            unsafe { PostQuitMessage(0) };
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

fn focus_existing_instance() -> bool {
    unsafe {
        let _mutex = CreateMutexW(None, false, w!("Local\\DouyinWebDesktop_SingleInstance_V2"));
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(existing) = FindWindowW(WINDOW_CLASS, WINDOW_TITLE) {
                if !existing.is_invalid() {
                    let _ = ShowWindow(existing, SW_RESTORE);
                    let _ = SetForegroundWindow(existing);
                }
            }
            return true;
        }
    }
    false
}

fn main() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }

    if focus_existing_instance() {
        return;
    }

    let app_dir = prefs::resolve_app_dir();
    let data_dir = prefs::resolve_data_dir();
    let profile_dir = prefs::resolve_profile_dir(&data_dir);
    let initial_prefs = prefs::read_prefs(&data_dir);
    prefs::log_line(&data_dir, "boot v2.0 (WebView2 + verbatim userscripts)");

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
            WS_OVERLAPPEDWINDOW,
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

        let state = Rc::new(AppState {
            hwnd,
            data_dir: data_dir.clone(),
            prefs: Arc::new(Mutex::new(initial_prefs)),
            controller: RefCell::new(None),
            webview: RefCell::new(None),
        });
        let raw_state = Box::into_raw(Box::new(state.clone()));
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw_state as isize);

        let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
        setup_webview(state, app_dir, profile_dir);

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = Box::from_raw(raw_state);
        CoUninitialize();
    }
}
