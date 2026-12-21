/// Rust バックエンドから挨拶メッセージを返す Tauri コマンド
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! Rust バックエンドからこんにちは！", name)
}

mod diagnostics;
mod support;
mod report_management;
mod app_capture;
mod sd_session;
mod webview_recovery;
mod receipt;
mod bm_parameter;
mod bm_edit;
mod daily_report;
mod daily_report_map;
mod edition;
mod file_bc;
mod main_update;
mod file_icon;
mod individual_info;
mod matching_files;
mod portable_update;
mod sd_batch;
mod sd_detection;
mod sd_ff_batch;
mod sd_io;
mod sd_format;
mod sd_read_batch;
mod five_m_file;
mod sd_worker;
mod source_directory;
mod source_access;
mod startup_csv;
mod storage_diagnostics;
mod windows_api;
mod window_layout;
pub use portable_update::run_if_helper;
pub use sd_worker::run_if_worker;

#[tauri::command]
fn get_edition() -> edition::EditionInfo {
    edition::current().clone()
}

use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};

static WRITE_RUNNING: AtomicBool = AtomicBool::new(false);

struct SdActivityGuard;
impl SdActivityGuard {
    fn acquire() -> Result<Self, String> {
        if EXIT_WAITING.load(Ordering::SeqCst)
            || WRITE_RUNNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err()
        { return Err("SD処理中または終了処理中です".into()); }
        Ok(Self)
    }
}
impl Drop for SdActivityGuard {
    fn drop(&mut self) { WRITE_RUNNING.store(false, Ordering::SeqCst); }
}
static EXIT_WAITING: AtomicBool = AtomicBool::new(false);
static EXIT_READY: AtomicBool = AtomicBool::new(false);
static WRITE_PLAN: Mutex<Option<sd_batch::Plan>> = Mutex::new(None);
static FORMAT_PLAN: Mutex<Option<sd_format::Plan>> = Mutex::new(None);

#[tauri::command]
async fn prepare_sd_format(drive: String, run_id: String, app: tauri::AppHandle) -> Result<sd_format::Plan, String> {
    if EXIT_WAITING.load(Ordering::SeqCst)
        || WRITE_RUNNING.load(Ordering::SeqCst)
        || sd_worker::is_busy()
    {
        return Err("SD処理中または終了処理中です".into());
    }
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "format", &run_id, true);
    let result = async {
        let plan: sd_format::Plan =
            sd_worker::invoke(sd_worker::Operation::FormatPrepare { drive, run_id }).await?;
        *FORMAT_PLAN.lock().map_err(|e| e.to_string())? = Some(plan.clone());
        Ok(plan)
    }.await;
    session.finish(&result);
    result
}

#[tauri::command]
fn discard_sd_format(run_id: String) -> Result<(), String> {
    let mut pending = FORMAT_PLAN.lock().map_err(|e| e.to_string())?;
    if pending.as_ref().is_some_and(|plan| plan.run_id == run_id) {
        *pending = None;
    }
    Ok(())
}

#[tauri::command]
async fn run_sd_format(
    run_id: String,
    label: String,
    simple_test: bool,
    app: tauri::AppHandle,
) -> Result<sd_format::ResultInfo, String> {
    sd_format::validate_label(&label)?;
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "format", &run_id, false);
    session.set_format_test(simple_test);
    let result = async {
        let plan = {
            let mut pending = FORMAT_PLAN.lock().map_err(|e| e.to_string())?;
            if pending.as_ref().is_none_or(|plan| plan.run_id != run_id) {
                return Err("フォーマット内容を再確認してください".into());
            }
            pending.take().unwrap()
        };
        let label = if plan.file_system == "exFAT" {
            label.trim().to_owned()
        } else {
            label.trim().to_ascii_uppercase()
        };
        support::record("SD_TARGET", &format!("kind=format run_id={} drive={} disk={} filesystem={} label={label:?}", plan.run_id, plan.drive, plan.target.disk, plan.file_system));
        sd_worker::format(plan, label, simple_test, app).await
    }.await;
    session.finish(&result);
    result
}

#[tauri::command]
async fn check_portable_update(
    app: tauri::AppHandle,
) -> Result<portable_update::UpdateCheck, String> {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || portable_update::check(&version))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn install_portable_update(version: String, app: tauri::AppHandle) -> Result<(), String> {
    if EXIT_WAITING.load(Ordering::SeqCst)
        || sd_worker::is_busy()
        || WRITE_RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
    {
        return Err("SD処理中または終了処理中のため更新できません".into());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            WRITE_RUNNING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;
    tauri::async_runtime::spawn_blocking(move || {
        let prepared = portable_update::prepare(&version)?;
        if EXIT_WAITING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("アプリの終了処理中です".into());
        }
        if let Err(error) = sd_worker::shutdown() {
            EXIT_WAITING.store(false, Ordering::SeqCst);
            return Err(format!(
                "SD処理用プロセスの終了に失敗しました。アプリを再起動してください: {error}"
            ));
        }
        if let Err(error) = prepared.launch() {
            sd_worker::resume_after_update_failure();
            EXIT_WAITING.store(false, Ordering::SeqCst);
            return Err(error);
        }
        EXIT_READY.store(true, Ordering::SeqCst);
        diagnostics::record("INFO", "portable update helper ready; exiting application");
        app.exit(0);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_diagnostic_log() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = diagnostics::path()?;
        diagnostics::record("INFO", "open log in associated editor");
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn sd_admin_status() -> &'static str {
    sd_worker::status()
}

#[tauri::command]
async fn open_folder(directory: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::PathBuf::from(directory);
        if !path.is_absolute() || !path.is_dir() {
            return Err("指定したフォルダーが存在しないか、アクセスできません".into());
        }
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_im_preview(directory: String, filename: String) -> Result<Vec<u8>, String> {
    if edition::current().edition != edition::Edition::Pro {
        return Err("IMプレビューはプロ版専用です".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            if !std::path::Path::new(&filename).file_stem()
                .is_some_and(|stem| stem.eq_ignore_ascii_case("IM")) {
                return Err("IMファイルを指定してください".into());
            }
            let path = source_directory::file_to_open(directory.clone(), &filename)?;
            let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
            read_im_bitmap(&mut file)
        })();
        if let Err(error) = &result {
            diagnostics::record("WARN", &format!("IM preview failed: directory={directory:?} filename={filename:?} error={error}"));
        }
        result
    }).await.map_err(|e| e.to_string())?
}

fn read_im_bitmap(reader: &mut impl std::io::Read) -> Result<Vec<u8>, String> {
    let mut bytes = vec![0; 48 * 192];
    reader.read_exact(&mut bytes)
        .map_err(|e| format!("IM画像の先頭1枚（9216バイト）を読み込めませんでした: {e}"))?;
    Ok(bytes)
}

#[cfg(test)]
mod im_preview_tests {
    use super::read_im_bitmap;

    #[test]
    fn reads_only_first_bitmap_and_rejects_short_files() {
        let bytes = [vec![0x81; 9216], vec![0xff; 9216]].concat();
        let mut reader = std::io::Cursor::new(bytes);
        assert_eq!(read_im_bitmap(&mut reader).unwrap(), vec![0x81; 9216]);
        assert_eq!(reader.position(), 9216);
        assert!(read_im_bitmap(&mut &b""[..]).is_err());
        assert!(read_im_bitmap(&mut &vec![0; 9215][..]).is_err());
    }
}

#[tauri::command]
async fn open_grid_file(directory: String, filename: String) -> Result<(), String> {
    if edition::current().edition != edition::Edition::Pro {
        return Err("ファイル一覧からの起動はプロ版専用です".into());
    }
    if EXIT_WAITING.load(Ordering::SeqCst) || WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中または終了処理中です".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let path = source_directory::file_to_open(directory.clone(), &filename)?;
            tauri_plugin_opener::open_path(path, None::<&str>)
                .map_err(|e| format!("関連付けされたアプリで開けません。関連付けとアクセス権を確認してください: {e}"))
        })();
        match &result {
            Ok(()) => diagnostics::record("INFO", &format!("open grid file: directory={directory:?} filename={filename:?}")),
            Err(error) => diagnostics::record("WARN", &format!("open grid file failed: directory={directory:?} filename={filename:?} error={error}")),
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_receipt(directory: String, app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if EXIT_WAITING.load(Ordering::SeqCst) || WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中または終了処理中です".into());
    }
    let checked_directory = directory.clone();
    tauri::async_runtime::spawn_blocking(move || {
        source_directory::file_to_open(
            checked_directory,
            "FILE-BQ.001",
        )
    }).await.map_err(|e| e.to_string())??;
    let label = format!("receipt-{}", directory.as_bytes().iter()
        .map(|byte| format!("{byte:02x}")).collect::<String>());
    if let Some(window) = app.get_webview_window(&label) {
        window.unminimize().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let mut query = tauri::Url::parse("http://localhost/").map_err(|e| e.to_string())?;
    query.query_pairs_mut().append_pair("directory", &directory);
    let url = format!("index.html#/receipt?{}", query.query().unwrap_or_default());
    let main = app.get_webview_window("main").ok_or("メインウィンドウが見つかりません")?;
    let main_size = main.inner_size().map_err(|e| e.to_string())?;
    let main_position = main.outer_position().map_err(|e| e.to_string())?;
    // メインと前後を自由に切り替えられる独立ウィンドウにする。
    let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
        .title("FILE-BQレシート")
        .resizable(true)
        .visible(false);
    let window = builder.build().map_err(|e| e.to_string())?;
    window.set_position(main_position).map_err(|e| e.to_string())?;
    window.set_size(main_size).map_err(|e| e.to_string())?;
    if let Err(error) = window_layout::fit_startup_window(&window) {
        diagnostics::record("WARN", &format!("receipt window layout failed: {error}"));
        window.maximize().map_err(|e| e.to_string())?;
    }
    window.show().map_err(|e| e.to_string())?;
    diagnostics::record("INFO", &format!("receipt window opened directory={directory:?}"));
    Ok(())
}

#[tauri::command]
async fn open_bm_parameter(directory: String, filename: String, app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if EXIT_WAITING.load(Ordering::SeqCst) || WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中または終了処理中です".into());
    }
    bm_parameter::definition(&filename)?;
    let checked_directory = directory.clone();
    let checked_filename = filename.clone();
    tauri::async_runtime::spawn_blocking(move || {
        source_directory::file_to_open(
            checked_directory,
            &checked_filename,
        )
    }).await.map_err(|e| e.to_string())??;
    let label = format!("bm-parameter-{}-{}", filename.replace('.', "-"), directory.as_bytes().iter()
        .map(|byte| format!("{byte:02x}")).collect::<String>());
    if let Some(window) = app.get_webview_window(&label) {
        window.unminimize().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let mut query = tauri::Url::parse("http://localhost/").map_err(|e| e.to_string())?;
    query.query_pairs_mut().append_pair("directory", &directory);
    query.query_pairs_mut().append_pair("filename", &filename);
    let url = format!("index.html#/bm-parameter?{}", query.query().unwrap_or_default());
    let window = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
        .title(format!("FILE-BMパラメータ - {filename}"))
        .inner_size(900.0, 600.0)
        .min_inner_size(480.0, 300.0)
        .resizable(true)
        .visible(false)
        .build().map_err(|e| e.to_string())?;
    if let Err(error) = window_layout::fit_startup_window(&window) {
        diagnostics::record("WARN", &format!("BM parameter window layout failed: {error}"));
        window.maximize().map_err(|e| e.to_string())?;
    }
    window.show().map_err(|e| e.to_string())?;
    diagnostics::record("INFO", &format!("BM parameter window opened directory={directory:?} filename={filename}"));
    Ok(())
}

#[tauri::command]
async fn open_daily_report(filename: String, app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    daily_report::require_pro(edition::current().edition)?;
    if EXIT_WAITING.load(Ordering::SeqCst) || WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中または終了処理中です".into());
    }
    let checked_filename = filename.clone();
    tauri::async_runtime::spawn_blocking(move || {
        source_directory::file_to_open(
            sd_read_batch::output_directory()?.to_string_lossy().into_owned(),
            &checked_filename,
        )
    }).await.map_err(|e| e.to_string())??;
    let label = format!("daily-report-{}", filename.as_bytes().iter()
        .map(|byte| format!("{byte:02x}")).collect::<String>());
    if let Some(window) = app.get_webview_window(&label) {
        let closing_app = app.clone();
        let closing_label = label.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            window.destroy().map_err(|e| e.to_string())?;
            // 同じラベルで再作成する前に、旧ウィンドウの破棄完了を待つ。
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while closing_app.get_window(&closing_label).is_some() {
                if std::time::Instant::now() >= deadline {
                    return Err("日報解析ウィンドウを閉じられませんでした".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Ok(())
        }).await.map_err(|e| e.to_string())??;
        diagnostics::record("INFO", &format!("daily report window closed for reopen filename={filename:?}"));
    }
    if EXIT_WAITING.load(Ordering::SeqCst) || WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中または終了処理中です".into());
    }
    let mut query = tauri::Url::parse("http://localhost/").map_err(|e| e.to_string())?;
    query.query_pairs_mut().append_pair("filename", &filename);
    let url = format!("index.html#/daily-report?{}", query.query().unwrap_or_default());
    // メインと前後を自由に切り替えられる独立ウィンドウにする。
    let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
        .title(format!("日報解析 - {filename}"))
        .inner_size(758.0, 810.0)
        .resizable(true)
        .visible(false);
    let window = builder.build().map_err(|e| e.to_string())?;
    if let Err(error) = window_layout::fit_startup_window(&window) {
        diagnostics::record("WARN", &format!("daily report window layout failed: {error}"));
        window.maximize().map_err(|e| e.to_string())?;
    }
    window.show().map_err(|e| e.to_string())?;
    diagnostics::record("INFO", &format!("daily report window opened filename={filename:?}"));
    Ok(())
}

#[tauri::command]
async fn read_daily_report(filename: String) -> Result<Vec<u8>, String> {
    daily_report::require_pro(edition::current().edition)?;
    if EXIT_WAITING.load(Ordering::SeqCst) || WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中または終了処理中です".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = daily_report::read(&sd_read_batch::output_directory()?, &filename);
        match &result {
            Ok(bytes) => diagnostics::record("INFO", &format!("daily report read filename={filename:?} bytes={}", bytes.len())),
            Err(error) => diagnostics::record("WARN", &format!("daily report read failed filename={filename:?} error={error}")),
        }
        result
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_sd_output() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = sd_read_batch::output_directory()?;
        if !path.is_dir() {
            return Err("outputフォルダーがありません。SD読み込みを実行してください".into());
        }
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn prepare_sd_write(
    app: tauri::AppHandle,
    directory: String,
    drive: String,
    run_id: String,
    selected_files: Vec<String>,
) -> Result<sd_batch::Plan, String> {
    if EXIT_WAITING.load(Ordering::SeqCst) {
        return Err("アプリの終了処理中です".into());
    }
    if WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
        return Err("SD処理中です".into());
    }
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "write", &run_id, true);
    let result = async {
        tauri::async_runtime::spawn_blocking(move || {
            diagnostics::path().map_err(|e| format!("診断ログを作成できません: {e}"))?;
            let run = diagnostics::Run::start_segment(&run_id, "prepare");
            let _monitor = run.monitor(move |status| {
                sd_session::operation(&app, status);
            });
            let plan = sd_batch::prepare(&directory, &drive, &run_id, &selected_files)?;
            *WRITE_PLAN.lock().map_err(|e| e.to_string())? = Some(plan.clone());
            Ok(plan)
        })
        .await
        .map_err(|e| e.to_string())?
    }.await;
    session.finish(&result);
    result
}

#[tauri::command]
fn discard_sd_write(run_id: String) -> Result<(), String> {
    let mut pending = WRITE_PLAN.lock().map_err(|e| e.to_string())?;
    if pending.as_ref().is_some_and(|p| p.run_id == run_id) {
        *pending = None;
    }
    Ok(())
}

#[tauri::command]
async fn run_sd_write(run_id: String, app: tauri::AppHandle) -> Result<sd_batch::Progress, String> {
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "write", &run_id, false);
    let result = async {
        let plan = {
            let mut pending = WRITE_PLAN.lock().map_err(|e| e.to_string())?;
            if pending.as_ref().is_none_or(|p| p.run_id != run_id) {
                return Err("書込内容を再確認してください".into());
            }
            pending.take().unwrap()
        };
        let prepare_app = app.clone();
        let checked =
            tauri::async_runtime::spawn_blocking(move || -> Result<sd_batch::Plan, String> {
                let run = diagnostics::Run::start_segment(&plan.run_id, "revalidate");
                let _monitor = run.monitor(move |status| {
                    sd_session::operation(&prepare_app, status);
                });
                let selected_files: Vec<_> = plan.entries.iter().map(|entry| entry.filename.clone()).collect();
                let current = sd_batch::prepare(&plan.source, &plan.drive, &plan.run_id, &selected_files)?;
                if current != plan {
                    return Err(
                        "確認後にCSV・ファイル・SDが変更されました。書込内容を再確認してください"
                            .into(),
                    );
                }
                if plan.entries.is_empty() {
                    return Err("書込対象なし".into());
                }
                Ok(plan)
            })
            .await
            .map_err(|e| e.to_string())??;
        support::sd_plan("write", &checked);
        sd_worker::write_batch(checked, app).await
    }.await;
    session.finish(&result);
    result
}

#[tauri::command]
async fn run_sd_read(
    directory: String,
    drive: String,
    run_id: String,
    app: tauri::AppHandle,
) -> Result<sd_batch::Progress, String> {
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "read", &run_id, false);
    let result = async {
        let prepare_app = app.clone();
        let plan = tauri::async_runtime::spawn_blocking(move || {
            diagnostics::path()?;
            let run = diagnostics::Run::start_segment(&run_id, "read_prepare");
            let _monitor = run.monitor(move |status| {
                sd_session::operation(&prepare_app, status);
            });
            sd_read_batch::prepare(&directory, &drive, &run_id)
        })
        .await
        .map_err(|e| e.to_string())??;
        support::sd_plan("read", &plan);
        sd_worker::read_batch(plan, app).await
    }.await;
    session.finish(&result);
    result
}

#[tauri::command]
async fn split_five_m_file(directory: String, filename: String, run_id: String, app: tauri::AppHandle) -> Result<five_m_file::SplitResult, String> {
    if edition::current().edition != edition::Edition::Pro {
        return Err("ファイル一覧からの5Mファイル分解はプロ版専用です".into());
    }
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "split", &run_id, false);
    let result = tauri::async_runtime::spawn_blocking(move || {
        five_m_file::split(directory, filename, run_id, |progress| sd_session::progress(&app, progress))
    }).await.map_err(|e| e.to_string()).and_then(|result| result);
    session.finish(&result);
    result
}

#[tauri::command]
fn get_executable_directory() -> Result<String, String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let directory = executable
        .parent()
        .ok_or("実行ファイルの保存先を取得できませんでした")?;
    directory
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| "保存先の文字コードを変換できませんでした".to_string())
}

#[tauri::command]
async fn run_sd_ff_initialize(
    directory: String,
    drive: String,
    run_id: String,
    app: tauri::AppHandle,
) -> Result<sd_batch::Progress, String> {
    let _guard = SdActivityGuard::acquire()?;
    let mut session = sd_session::Session::start(&app, "ff", &run_id, false);
    let result = async {
        let prepare_app = app.clone();
        let plan = tauri::async_runtime::spawn_blocking(move || {
            diagnostics::path()?;
            let run = diagnostics::Run::start_segment(&run_id, "ff_prepare");
            let _monitor = run.monitor(move |status| {
                sd_session::operation(&prepare_app, status);
            });
            sd_ff_batch::prepare(&directory, &drive, &run_id)
        })
        .await
        .map_err(|e| e.to_string())??;
        support::sd_plan("ff", &plan);
        sd_worker::ff_batch(plan, app).await
    }.await;
    session.finish(&result);
    result
}

use sd_detection::DriveInfo;

#[tauri::command]
async fn resolve_drop_directory(paths: Vec<String>, timeout_ms: Option<u64>) -> Result<String, source_access::AccessError> {
    tauri::async_runtime::spawn_blocking(move || source_access::resolve(paths, timeout_ms))
        .await.map_err(|error| error.to_string())?
}

#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "snake_case")]
enum DropReceipt { Ready, Accepted, Empty, SdBusy, Closing, Disposed }

#[tauri::command]
fn record_drop_receipt(status: DropReceipt, path_count: usize, reading: bool) {
    diagnostics::record("INFO", &format!("drop frontend status={status:?} path_count={path_count} reading={reading}"));
}

#[tauri::command(async)]
fn list_child_folders(directory: String) -> Result<Vec<String>, String> {
    source_directory::child_folders(directory)
}

#[tauri::command(async)]
fn list_directory_files(directory: String) -> Result<Vec<source_directory::DirectoryFile>, String> {
    if edition::current().edition != edition::Edition::Pro {
        return Err("ファイル情報タブはプロ版専用です".into());
    }
    source_directory::files(directory)
}

#[tauri::command(async)]
fn list_file_icons(directory: String, filenames: Vec<String>) -> Result<std::collections::HashMap<String, String>, String> {
    if edition::current().edition != edition::Edition::Pro {
        return Err("ファイルアイコンの取得はプロ版専用です".into());
    }
    if filenames.len() > 8 { return Err("アイコンは8件ずつ取得してください".into()); }
    let mut icons = std::collections::HashMap::new();
    let mut failures = 0;
    let mut first_error = None;
    for filename in filenames {
        let result = source_directory::file_to_open(directory.clone(), &filename)
            .and_then(|path| file_icon::data_url(&path));
        match result {
            Ok(icon) => { icons.insert(filename, icon); },
            Err(error) => { failures += 1; first_error.get_or_insert(error); },
        }
    }
    if failures > 0 {
        diagnostics::record("WARN", &format!("file icons unavailable directory={directory:?} count={failures} first_error={first_error:?}"));
    }
    Ok(icons)
}

#[tauri::command]
async fn resolve_saved_folder(directory: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || source_directory::saved_directory(directory))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
fn check_startup_csv(directory: Option<String>) -> Result<bool, String> {
    source_directory::directory(directory).map(|_| true)
}

#[tauri::command(async)]
fn read_startup_csv(directory: Option<String>) -> Result<StartupCsv, String> {
    source_directory::directory(directory)?;
    Ok(StartupCsv {
        contents: startup_csv::DEFAULT_CSV,
        source_folder: "内蔵CSV",
    })
}

#[derive(Serialize)]
struct StartupCsv {
    contents: &'static str,
    source_folder: &'static str,
}

#[derive(Serialize)]
struct MatchedFiles {
    files: Vec<String>,
    file_metadata: std::collections::HashMap<String, matching_files::FileMetadata>,
    individual_infos: std::collections::HashMap<String, individual_info::IndividualInfo>,
    file_updates: file_bc::FileUpdates,
    warning_files: Vec<String>,
    from_input: bool,
    input_exists: bool,
}

#[tauri::command(async)]
fn find_dictionary_files(
    filenames: Vec<String>,
    directory: Option<String>,
) -> Result<MatchedFiles, String> {
    let directory = source_directory::directory(directory)?;
    let input_exists = source_directory::input_exists(&directory)?;
    let (files, from_input, warning_files) =
        matching_files::find_matches(&directory, filenames).map_err(|e| e.to_string())?;
    let matched_directory = if from_input {
        directory.join("input")
    } else {
        directory
    };
    Ok(collect_matched_files(&matched_directory, files, warning_files, from_input, input_exists))
}

#[tauri::command(async)]
fn find_output_files(filenames: Vec<String>) -> Result<MatchedFiles, String> {
    if edition::current().edition != edition::Edition::Pro {
        return Err("outputタブはプロ版専用です".into());
    }
    let directory = sd_read_batch::output_directory()?;
    let (files, warnings) = matching_files::find_direct_matches(&directory, filenames)
        .map_err(|e| format!("outputを確認できません: {e}"))?;
    Ok(collect_matched_files(&directory, files, warnings, false, false))
}

fn collect_matched_files(
    matched_directory: &std::path::Path,
    files: Vec<String>,
    warning_files: Vec<String>,
    from_input: bool,
    input_exists: bool,
) -> MatchedFiles {
    let file_metadata = files
        .iter()
        .map(|filename| {
            (
                filename.clone(),
                matching_files::file_metadata(&matched_directory.join(filename)),
            )
        })
        .collect();
    let individual_infos = individual_info::for_files(
        matched_directory, &files, edition::current().edition,
    );
    let file_updates = file_bc::for_files(matched_directory, &files, edition::current().edition);
    MatchedFiles {
        files,
        file_metadata,
        individual_infos,
        file_updates,
        warning_files,
        from_input,
        input_exists,
    }
}

#[tauri::command]
async fn get_drives() -> Result<Vec<DriveInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        static LAST: Mutex<Option<String>> = Mutex::new(None);
        // Initialize before recording/caching the first snapshot, not when the user opens it.
        let log_ready = match diagnostics::path() {
            Ok(_) => true,
            Err(error) => {
                eprintln!("drive diagnostic log initialization failed: {error}");
                false
            }
        };
        let (result, notes) = diagnostics::quiet(list_drives);
        let snapshot = serde_json::to_string(&(&result, &notes)).unwrap_or_default();
        if let Ok(mut previous) = LAST.lock() {
            if log_ready && previous.as_ref() != Some(&snapshot) {
                diagnostics::record("INFO", &format!("drive state changed {snapshot}"));
                *previous = Some(snapshot);
            }
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

fn list_drives() -> Result<Vec<DriveInfo>, String> {
    sd_detection::list_drives()
}

#[tauri::command]
async fn sd_read(drive: String, address: u64, size: usize) -> Result<Vec<u8>, String> {
    sd_worker::invoke(sd_worker::Operation::Read {
        drive,
        address,
        size,
    })
    .await
}

#[tauri::command]
async fn sd_write(drive: String, address: u64, data: Vec<u8>) -> Result<u32, String> {
    sd_worker::invoke(sd_worker::Operation::Write {
        drive,
        address,
        data,
    })
    .await
}

#[tauri::command]
async fn sd_fill(drive: String, address: u64, size: usize, fill_byte: u8) -> Result<usize, String> {
    sd_worker::invoke(sd_worker::Operation::Fill {
        drive,
        address,
        size,
        fill_byte,
    })
    .await
}

#[tauri::command]
async fn sd_verify_fill(
    drive: String,
    address: u64,
    size: usize,
    fill_byte: u8,
) -> Result<usize, String> {
    sd_worker::invoke(sd_worker::Operation::VerifyFill {
        drive,
        address,
        size,
        fill_byte,
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let edition = edition::current();
    let report_management = report_management::get_report_management_access();
    portable_update::cleanup_completed_updates();
    tauri::Builder::default()
        .setup(move |app| {
            use tauri::Manager;
            if let Err(error) = diagnostics::path() { eprintln!("diagnostic log initialization failed: {error}"); }
            if let Err(error) = support::initialize() { diagnostics::record("WARN", &format!("support initialization failed: {error}")); }
            diagnostics::record("INFO", &format!("application_started version={} edition={} development={}", app.package_info().version, edition.label(), cfg!(debug_assertions)));
            if let Err(error) = webview_recovery::init(app.handle()) { diagnostics::record("ERROR", &format!("native recovery host initialization failed: {error}")); }
            if let Some(window) = app.get_webview_window("main") {
                webview_recovery::install(&window);
                let permission_label = if report_management.enabled { " (report management)" } else { "" };
                window.set_title(&format!("{} {}{}", app.package_info().name, edition.label(), permission_label))?;
                if edition.edition == edition::Edition::Pro {
                    window.set_size(tauri::LogicalSize::new(1000.0, 600.0))?;
                }
                if let Err(error) = window_layout::fit_startup_window(&window) {
                    diagnostics::record(
                        "WARN",
                        &format!("startup window layout failed: {error}; maximizing"),
                    );
                    window.maximize()?;
                }
                window.show()?;
            }
            Ok(())
        })
        .on_page_load(|view, _| {
            use tauri::Manager;
            if let Some(window) = view.app_handle().get_webview_window(view.label()) {
                webview_recovery::install(&window);
            }
        })
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            report_management::get_report_management_access,
            report_management::scan_reports,
            report_management::set_report_read,
            support::get_reporting_status,
            support::set_reporting_folder,
            support::record_support_error,
            support::capture_report_preview,
            support::discard_report_capture,
            support::submit_bug_report,
            support::retry_bug_reports,
            support::open_local_reports,
            webview_recovery::webview_ready,
            webview_recovery::sd_session_restored,
            sd_session::get_sd_session,
            sd_session::dismiss_sd_session,
            read_im_preview,
            greet,
            get_edition,
            check_portable_update,
            install_portable_update,
            get_executable_directory,
            resolve_drop_directory,
            record_drop_receipt,
            list_child_folders,
            list_directory_files,
            list_file_icons,
            resolve_saved_folder,
            check_startup_csv,
            read_startup_csv,
            find_dictionary_files,
            find_output_files,
            get_drives,
            sd_admin_status,
            open_folder,
            open_grid_file,
            open_daily_report,
            open_receipt,
            open_bm_parameter,
            bm_parameter::read_bm_parameter,
            bm_parameter::edit_bm_parameter,
            bm_parameter::update_bm_parameter,
            main_update::read_main_update,
            main_update::update_main_update,
            receipt::read_receipts,
            read_daily_report,
            daily_report_map::open_daily_report_map,
            open_diagnostic_log,
            open_sd_output,
            prepare_sd_write,
            discard_sd_write,
            run_sd_write,
            run_sd_read,
            split_five_m_file,
            run_sd_ff_initialize,
            prepare_sd_format,
            discard_sd_format,
            run_sd_format,
            sd_read,
            sd_write,
            sd_fill,
            sd_verify_fill
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                diagnostics::record("INFO", &format!("drop native window={} path_count={}", window.label(), paths.len()));
            }
            let recreating = webview_recovery::is_recreating(window.label());
            if matches!(event, tauri::WindowEvent::Destroyed) {
                webview_recovery::destroyed(window.label());
            }
            // Replacing a view must never initiate SD worker shutdown or close children.
            if recreating && matches!(event, tauri::WindowEvent::Destroyed) { return; }
            if window.label() != "main" && window.label() != webview_recovery::HOST { return; }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                if window.label() == "main" {
                    if let Some(host) = window.app_handle().get_window(webview_recovery::HOST) { let _ = host.destroy(); }
                }
                for (label, child) in window.app_handle().webview_windows() {
                    if label.starts_with("daily-report-") || label.starts_with("receipt-") || label.starts_with("bm-parameter-") {
                        let _ = child.destroy();
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                use tauri::Emitter;
                if EXIT_READY.load(Ordering::SeqCst) {
                    return;
                }
                api.prevent_close();
                if WRITE_RUNNING.load(Ordering::SeqCst) || sd_worker::is_busy() {
                    let _ = window.emit("sd-close-blocked", ());
                    webview_recovery::notify_close_blocked(window.label());
                } else if EXIT_WAITING
                    .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                    .is_ok()
                {
                    sd_worker::request_shutdown();
                    let _ = window.emit("sd-shutdown-started", ());
                    let window = window.clone();
                    // Process waiting must not block the WebView/event-loop thread.
                    tauri::async_runtime::spawn(async move {
                        let result = tauri::async_runtime::spawn_blocking(sd_worker::shutdown)
                            .await
                            .map_err(|e| e.to_string())
                            .and_then(|r| r);
                        match result {
                            Ok(()) => {
                                EXIT_READY.store(true, Ordering::SeqCst);
                                if let Err(error) = window.close() {
                                    EXIT_WAITING.store(false, Ordering::SeqCst);
                                    EXIT_READY.store(false, Ordering::SeqCst);
                                    let _ = window.emit("sd-shutdown-error", error.to_string());
                                }
                            }
                            Err(error) => {
                                EXIT_WAITING.store(false, Ordering::SeqCst);
                                let _ = window.emit("sd-shutdown-error", error);
                            }
                        }
                    });
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                support::shutdown();
                let _ = sd_worker::shutdown();
            }
        });
}
