//! Native failure handlers survive a dead renderer. Never restart SD commands.
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
use windows::core::{Interface, PWSTR};

pub const HOST: &str = "webview-recovery-host";
const WINDOW: Duration = Duration::from_secs(300);
const READY_TIMEOUT: Duration = Duration::from_secs(30);
static NEXT_TICKET: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct Recovery {
    hooked: bool,
    active: bool,
    probing: bool,
    recreating: bool,
    ticket: u64,
    attempts: VecDeque<Instant>,
    notified: bool,
}

impl Recovery {
    fn acknowledge(&mut self, probe: bool) -> Option<&'static str> {
        // A delayed response from the old document must not acknowledge a reload.
        if probe && !self.probing {
            return None;
        }
        let message = match (self.active, self.probing) {
            (true, true) => "response_probe_succeeded",
            (true, false) => "frontend_ready recovery_confirmed",
            _ => "frontend_ready",
        };
        self.active = false;
        self.probing = false;
        Some(message)
    }

    fn begin(&mut self, now: Instant) -> bool {
        while self
            .attempts
            .front()
            .is_some_and(|t| now.duration_since(*t) >= WINDOW)
        {
            self.attempts.pop_front();
        }
        if self.attempts.len() >= 2 {
            return false;
        }
        self.attempts.push_back(now);
        self.notified = false;
        self.active = true;
        self.probing = false;
        self.ticket = NEXT_TICKET.fetch_add(1, Ordering::SeqCst);
        true
    }
}

fn states() -> &'static Mutex<HashMap<String, Recovery>> {
    static STATES: OnceLock<Mutex<HashMap<String, Recovery>>> = OnceLock::new();
    STATES.get_or_init(Default::default)
}

fn log(level: &str, label: &str, detail: &str) {
    crate::diagnostics::record(
        level,
        &format!(
            "webview window={label} {detail} {}",
            crate::sd_session::summary()
        ),
    );
}

pub fn init(app: &tauri::AppHandle) -> tauri::Result<()> {
    // Keep the event loop alive while the last WebView window is replaced.
    // This native window has no dependency on a working WebView2 runtime.
    tauri::WindowBuilder::new(app, HOST)
        .title("ts-sddirecta：画面の復旧に失敗しました。SD処理終了後に閉じて再起動してください")
        .inner_size(700.0, 120.0)
        .visible(false)
        .build()?;
    Ok(())
}

pub fn is_recreating(label: &str) -> bool {
    states()
        .lock()
        .ok()
        .and_then(|s| s.get(label).map(|s| s.recreating))
        .unwrap_or(false)
}

pub fn destroyed(label: &str) {
    if let Ok(mut states) = states().lock() {
        if let Some(state) = states.get_mut(label) {
            if state.recreating {
                state.hooked = false;
                return;
            }
        }
        states.remove(label);
    }
}

pub fn install(window: &WebviewWindow) {
    let label = window.label().to_owned();
    if let Ok(mut states) = states().lock() {
        let state = states.entry(label.clone()).or_default();
        if state.hooked {
            return;
        }
        state.hooked = true;
    }
    let app = window.app_handle().clone();
    let fallback_app = app.clone();
    let fallback_label = label.clone();
    if let Err(error) = window.with_webview(move |platform| {
        let register = || -> windows::core::Result<()> {
            let environment = platform.environment();
            let mut version = PWSTR::null();
            let version = unsafe {
                match environment.BrowserVersionString(&mut version) {
                    Ok(()) => webview2_com::CoTaskMemPWSTR::from(version).to_string(),
                    Err(error) => format!("unavailable:{error}"),
                }
            };
            let core = unsafe { platform.controller().CoreWebView2()? };
            let mut browser_pid = 0;
            let _ = unsafe { core.BrowserProcessId(&mut browser_pid) };
            let event_app = app.clone();
            let event_label = label.clone();
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                unsafe { args.ProcessFailedKind(&mut kind)?; }
                let mut reason_text = "unavailable".to_string();
                let mut exit_text = "unavailable".to_string();
                let mut description = "unavailable".to_string();
                if let Ok(details) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                    let mut exit = 0;
                    unsafe {
                        if details.Reason(&mut reason).is_ok() { reason_text = format!("{}({})", reason_name(reason.0), reason.0); }
                        if details.ExitCode(&mut exit).is_ok() { exit_text = format!("{exit} (0x{:08X})", exit as u32); }
                        let mut text = PWSTR::null();
                        if details.ProcessDescription(&mut text).is_ok() { description = webview2_com::CoTaskMemPWSTR::from(text).to_string(); }
                    }
                }
                log("ERROR", &event_label, &format!("process_failed kind={}({}) reason={reason_text} exit_code={exit_text} browser_pid={browser_pid} description={description:?} runtime={version}", kind_name(kind.0), kind.0));
                if crate::EXIT_WAITING.load(Ordering::SeqCst) { return Ok(()); }
                match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => request(&event_app, &event_label, true),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => request(&event_app, &event_label, false),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => probe(&event_app, &event_label),
                    _ => {} // GPU/utility failures can recover inside the runtime.
                }
                Ok(())
            }));
            let mut token = 0;
            unsafe { core.add_ProcessFailed(&handler, &mut token)?; }
            log("INFO", &label, "failure_monitor_attached");
            Ok(())
        };
        if let Err(error) = register() {
            log("ERROR", &label, &format!("failure_monitor_attach_failed error={error}"));
            if let Ok(mut states) = states().lock() {
                if let Some(state) = states.get_mut(&label) { state.hooked = false; }
            }
        }
    }) {
        log("ERROR", &fallback_label, &format!("failure_monitor_dispatch_failed error={error}"));
        fail(&fallback_app, &fallback_label, "障害監視を開始できませんでした");
    }
}

fn kind_name(value: i32) -> &'static str {
    match value {
        0 => "browser_exited",
        1 => "renderer_exited",
        2 => "renderer_unresponsive",
        3 => "frame_renderer_exited",
        4 => "utility_exited",
        6 => "gpu_exited",
        _ => "other",
    }
}
fn reason_name(value: i32) -> &'static str {
    match value {
        0 => "unexpected",
        1 => "unresponsive",
        2 => "terminated",
        3 => "crashed",
        4 => "launch_failed",
        5 => "out_of_memory",
        6 => "profile_deleted",
        _ => "other",
    }
}

fn probe(app: &tauri::AppHandle, label: &str) {
    let ticket = {
        let Ok(mut states) = states().lock() else {
            return;
        };
        let state = states.entry(label.into()).or_default();
        if state.active {
            return;
        }
        state.active = true;
        state.probing = true;
        state.ticket = NEXT_TICKET.fetch_add(1, Ordering::SeqCst);
        state.ticket
    };
    log("WARN", label, "response_probe_started grace_seconds=10");
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.eval("window.dispatchEvent(new Event('sddirecta-health-check'))");
    }
    watchdog(app, label, ticket, Duration::from_secs(10), false);
}

fn watchdog(app: &tauri::AppHandle, label: &str, ticket: u64, delay: Duration, recreate: bool) {
    let app = app.clone();
    let label = label.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        let pending = states().lock().ok().is_some_and(|mut states| {
            let Some(state) = states.get_mut(&label) else {
                return false;
            };
            if state.ticket != ticket || !state.active {
                return false;
            }
            state.active = false;
            true
        });
        if pending && !crate::EXIT_WAITING.load(Ordering::SeqCst) {
            log("ERROR", &label, "frontend_ready_timeout");
            request(&app, &label, recreate);
        }
    });
}

fn request(app: &tauri::AppHandle, label: &str, recreate: bool) {
    if crate::EXIT_WAITING.load(Ordering::SeqCst) {
        return;
    }
    let (ticket, attempt) = {
        let Ok(mut states) = states().lock() else {
            return;
        };
        let state = states.entry(label.into()).or_default();
        if state.active {
            // Browser death during a reload must escalate immediately.
            if !recreate || state.recreating {
                return;
            }
        }
        if !state.begin(Instant::now()) {
            drop(states);
            fail(
                app,
                label,
                "短時間に画面の障害が繰り返されたため、自動復旧を停止しました",
            );
            return;
        }
        state.recreating = recreate;
        (state.ticket, state.attempts.len())
    };
    log(
        "WARN",
        label,
        &format!(
            "recovery_started method={} attempt={attempt} ticket={ticket}",
            if recreate { "recreate" } else { "reload" }
        ),
    );
    let app = app.clone();
    let label = label.to_owned();
    // WebView construction/destruction must be outside the COM callback.
    std::thread::spawn(move || {
        let outcome = if recreate {
            rebuild(&app, &label)
        } else {
            app.get_webview_window(&label)
                .ok_or_else(|| "画面が見つかりません".into())
                .and_then(|window| window.reload().map_err(|e| e.to_string()))
        };
        match outcome {
            Ok(()) => watchdog(&app, &label, ticket, READY_TIMEOUT, true),
            Err(error) => {
                if crate::EXIT_WAITING.load(Ordering::SeqCst) {
                    return;
                }
                log("ERROR", &label, &format!("recovery_failed error={error}"));
                if let Ok(mut states) = states().lock() {
                    if let Some(state) = states.get_mut(&label) {
                        state.active = false;
                        state.recreating = false;
                    }
                }
                if !recreate {
                    request(&app, &label, true);
                } else {
                    fail(&app, &label, "画面を作り直せませんでした");
                }
            }
        }
    });
}

fn rebuild(app: &tauri::AppHandle, label: &str) -> Result<(), String> {
    if app.get_window(HOST).is_none() {
        return Err("復旧用のWindowsウィンドウがありません".into());
    }
    let old = app
        .get_webview_window(label)
        .ok_or("復旧対象の画面がありません")?;
    let url = old.url().map_err(|e| e.to_string())?;
    let title = old.title().map_err(|e| e.to_string())?;
    let scale = old.scale_factor().map_err(|e| e.to_string())?;
    let size = old
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    let position = old
        .outer_position()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    let maximized = old.is_maximized().unwrap_or(false);
    old.destroy().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(5);
    while app.get_window(label).is_some() {
        if Instant::now() >= deadline {
            return Err("旧画面の破棄が完了しませんでした".into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    if crate::EXIT_WAITING.load(Ordering::SeqCst) {
        return Err("終了処理中です".into());
    }
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|c| c.label == label)
        .cloned()
        .unwrap_or_default();
    config.label = label.into();
    config.url = tauri::WebviewUrl::External(url);
    let window = tauri::WebviewWindowBuilder::from_config(app, &config)
        .map_err(|e| e.to_string())?
        .title(title)
        .inner_size(size.width, size.height)
        .position(position.x, position.y)
        .maximized(maximized)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    install(&window);
    window.show().map_err(|e| e.to_string())?;
    if let Ok(mut states) = states().lock() {
        if let Some(state) = states.get_mut(label) {
            state.recreating = false;
        }
    }
    Ok(())
}

fn fail(app: &tauri::AppHandle, label: &str, reason: &str) {
    let notify = states().lock().ok().is_some_and(|mut states| {
        let state = states.entry(label.into()).or_default();
        state.active = false;
        state.recreating = false;
        if state.notified {
            return false;
        }
        state.notified = true;
        true
    });
    if !notify {
        return;
    }
    log(
        "ERROR",
        label,
        &format!("automatic_recovery_stopped reason={reason}"),
    );
    if label == "main" && app.get_webview_window("main").is_none() {
        if let Some(host) = app.get_window(HOST) {
            let _ = host.show();
        }
    }
    let path = crate::diagnostics::path()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|e| e);
    let message = format!("{reason}。\nSD処理は中断せず継続します。処理終了後にアプリを閉じて再起動してください。\n診断ログ：{path}");
    show_native_message(message);
}

pub fn notify_close_blocked(label: &str) {
    let unavailable = label == HOST
        || states()
            .lock()
            .ok()
            .is_some_and(|s| s.get(label).is_some_and(|s| s.notified));
    if unavailable {
        log("WARN", label, "close_blocked sd_operation_running");
        show_native_message(
            "SD処理中のため終了できません。処理が終わるまでお待ちください。".into(),
        );
    }
}

fn show_native_message(message: String) {
    use std::sync::atomic::AtomicBool;
    static SHOWING: AtomicBool = AtomicBool::new(false);
    if SHOWING.swap(true, Ordering::SeqCst) {
        return;
    }
    // Never block the UI thread or depend on the failed WebView to show errors.
    std::thread::spawn(move || {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
        let title: Vec<u16> = "ts-sddirecta：画面復旧"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        unsafe {
            MessageBoxW(0, text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
        }
        SHOWING.store(false, Ordering::SeqCst);
    });
}

#[tauri::command]
pub fn webview_ready(window: WebviewWindow, probe: Option<bool>) {
    let message = states().lock().ok().and_then(|mut states| {
        states
            .entry(window.label().into())
            .or_default()
            .acknowledge(probe.unwrap_or(false))
    });
    if let Some(message) = message {
        log("INFO", window.label(), message);
    }
}

#[tauri::command]
pub fn sd_session_restored(window: WebviewWindow, run_id: String) {
    // Log only the Rust-owned identifier; never accept arbitrary frontend log text.
    if let Some(session) = crate::sd_session::get_sd_session().filter(|s| s.run_id == run_id) {
        log(
            "INFO",
            window.label(),
            &format!("sd_session_restored revision={}", session.revision),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tauri adds its Windows resources to application binaries only. Native
    // unit tests also need that manifest to load Common Controls v6.
    #[link(name = "resource", kind = "static")]
    unsafe extern "C" {}
    #[test]
    fn stale_probe_cannot_confirm_recovery_and_transient_hangs_do_not_reload() {
        let mut state = Recovery {
            active: true,
            probing: true,
            ..Default::default()
        };
        assert_eq!(state.acknowledge(true), Some("response_probe_succeeded"));
        assert!(state.attempts.is_empty());
        assert!(state.begin(Instant::now()));
        assert_eq!(state.acknowledge(true), None);
        assert!(state.active);
        assert_eq!(
            state.acknowledge(false),
            Some("frontend_ready recovery_confirmed")
        );
        assert!(!state.active);
    }
    #[test]
    fn bounds_retries_and_allows_recovery_after_quiet_period() {
        let now = Instant::now();
        let mut state = Recovery::default();
        assert!(state.begin(now));
        let first = state.ticket;
        assert!(state.begin(now + Duration::from_secs(1)));
        assert_ne!(first, state.ticket);
        assert!(!state.begin(now + Duration::from_secs(2)));
        assert!(state.begin(now + WINDOW + Duration::from_secs(1)));
    }

    #[tauri::command]
    fn smoke_ready(window: WebviewWindow) {
        webview_ready(window, None);
        READY_COUNT.fetch_add(1, Ordering::SeqCst);
    }
    static READY_COUNT: AtomicU64 = AtomicU64::new(0);
    static SMOKE_ERROR: Mutex<Option<String>> = Mutex::new(None);

    #[tauri::command]
    fn smoke_error(message: String) {
        *SMOKE_ERROR.lock().unwrap() = Some(message);
    }

    fn wait_for(condition: impl Fn() -> bool) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !condition() {
            if let Some(error) = SMOKE_ERROR.lock().unwrap().as_ref() { return Err(error.clone()); }
            if Instant::now() >= deadline {
                return Err("native recovery smoke timeout".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(())
    }

    /// Explicit opt-in: crashes only this test's isolated WebView2 processes.
    /// No SD, existing application profile, or installed exe is used.
    #[test]
    #[ignore = "requires an interactive Windows WebView2 runtime"]
    fn native_crashes_restore_renderer_and_browser_without_restarting_sd() {
        use windows::core::w;
        use windows_sys::Win32::{
            Foundation::CloseHandle,
            System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE},
        };
        let profile = tempfile::tempdir().unwrap();
        let mut context = tauri::generate_context!();
        context.config_mut().identifier =
            format!("com.tsnavigator.recovery-smoke-{}", std::process::id());
        context.config_mut().build.dev_url = None;
        let config = &mut context.config_mut().app.windows[0];
        // Use the same local origin and capability checks as the production UI.
        config.url = tauri::WebviewUrl::App("index.html".into());
        config.data_directory = Some(profile.path().to_owned());
        config.visible = false;
        let (tx, rx) = std::sync::mpsc::channel();
        let app = tauri::Builder::default().any_thread()
            .register_uri_scheme_protocol("tauri", |_, _| {
                tauri::http::Response::builder().header("Content-Type", "text/html")
                    .body(br#"<html><body>recovery smoke<script>
                        const smokeBridge = window.__TAURI_INTERNALS__;
                        try { smokeBridge.invoke('plugin:event|listen', {
                            event: 'smoke-check', target: { kind: 'Any' },
                            handler: smokeBridge.transformCallback(() => {})
                        }).then(() => smokeBridge.invoke('smoke_ready'))
                          .catch(error => smokeBridge.invoke('smoke_error', { message: String(error) }));
                        } catch (error) { smokeBridge.invoke('smoke_error', { message: String(error) }); }
                    </script></body></html>"#.to_vec()).unwrap()
            })
            .invoke_handler(tauri::generate_handler![smoke_ready, smoke_error])
            .on_page_load(|view, _| {
                if let Some(window) = view.app_handle().get_webview_window(view.label()) { install(&window); }
            })
            .on_window_event(|window, event| {
                if matches!(event, tauri::WindowEvent::Destroyed) { destroyed(window.label()); }
            })
            .setup(move |app| {
                crate::diagnostics::path().map_err(std::io::Error::other)?;
                init(app.handle())?;
                let app = app.handle().clone();
                std::thread::spawn(move || {
                    let check = || -> Result<(), String> {
                        wait_for(|| READY_COUNT.load(Ordering::SeqCst) >= 1)?;
                        let mut session = crate::sd_session::Session::start(&app, "write", "native-smoke", false);
                        let window = app.get_webview_window("main").ok_or("missing test window")?;
                        // Chromium deliberately terminates its renderer for this CDP method.
                        window.with_webview(|platform| unsafe {
                            let handler = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                            platform.controller().CoreWebView2().unwrap()
                                .CallDevToolsProtocolMethod(w!("Page.crash"), w!("{}"), &handler).unwrap();
                        }).map_err(|e| e.to_string())?;
                        wait_for(|| READY_COUNT.load(Ordering::SeqCst) >= 2)?;
                        let snapshot = crate::sd_session::get_sd_session().unwrap();
                        if !snapshot.running || snapshot.run_id != "native-smoke" { return Err("SD session lost after renderer crash".into()); }
                        let (pid_tx, pid_rx) = std::sync::mpsc::channel();
                        app.get_webview_window("main").unwrap().with_webview(move |platform| unsafe {
                            let mut pid = 0;
                            platform.controller().CoreWebView2().unwrap().BrowserProcessId(&mut pid).unwrap();
                            pid_tx.send(pid).unwrap();
                        }).map_err(|e| e.to_string())?;
                        let pid = pid_rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
                        if pid == 0 || pid == std::process::id() { return Err("invalid isolated browser PID".into()); }
                        unsafe {
                            let process = OpenProcess(PROCESS_TERMINATE, 0, pid);
                            if process == 0 { return Err(std::io::Error::last_os_error().to_string()); }
                            let success = TerminateProcess(process, 99);
                            CloseHandle(process);
                            if success == 0 { return Err(std::io::Error::last_os_error().to_string()); }
                        }
                        wait_for(|| READY_COUNT.load(Ordering::SeqCst) >= 3)?;
                        let snapshot = crate::sd_session::get_sd_session().unwrap();
                        if !snapshot.running || snapshot.run_id != "native-smoke" { return Err("SD session lost after browser crash".into()); }
                        session.finish::<()>(&Err("simulated SD failure".into()));
                        let snapshot = crate::sd_session::get_sd_session().unwrap();
                        if snapshot.running || snapshot.error.as_deref() != Some("simulated SD failure") { return Err("SD result lost".into()); }
                        Ok(())
                    };
                    let result = check();
                    let exit_code = if result.is_ok() { 0 } else { 1 };
                    let _ = tx.send(result);
                    app.exit(exit_code);
                });
                Ok(())
            }).build(context).unwrap();
        assert_eq!(app.run_return(|_, _| {}), 0);
        rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
    }
}
