//! Pro-only operation journals and explicit bug reports. Network I/O uses one
//! bounded background queue; the application always saves locally first.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub const DEFAULT_FOLDER: &str =
    r"\\130.2.1.173\disk\保存ファイル\ソフト開発資料\ツール\ts-sddirecta";
const MAX_TEXT: usize = 64 * 1024;
static STORE: OnceLock<Arc<Store>> = OnceLock::new();
static INIT: Mutex<()> = Mutex::new(());
static SUBMIT: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct Settings {
    machine_id: String,
    folder: String,
    #[serde(default)]
    monitor_interval_minutes: crate::report_management::MonitorInterval,
}
struct Store {
    base: PathBuf,
    machine: String,
    boot: String,
    settings: Mutex<Settings>,
    journal: Mutex<()>,
    queue: mpsc::SyncSender<Job>,
    sync_queued: AtomicBool,
    transfers_enabled: AtomicBool,
}
// Serialize daily-file replacement across multiple instances on the same PC.
struct JournalSync(isize);
impl JournalSync {
    fn acquire(machine: &str) -> Result<Self, String> {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, WAIT_ABANDONED, WAIT_OBJECT_0},
            System::Threading::{CreateMutexW, WaitForSingleObject},
        };
        let name: Vec<u16> = format!("Local\\ts-sddirecta-log-sync-{machine}")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if handle == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let wait = unsafe { WaitForSingleObject(handle, 5000) };
        if wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED {
            unsafe {
                CloseHandle(handle);
            }
            return Err("ほかの起動セッションが操作ログを転送中です".into());
        }
        Ok(Self(handle))
    }
}
impl Drop for JournalSync {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::System::Threading::ReleaseMutex(self.0);
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
enum Job {
    Logs,
    Report {
        id: String,
        response: mpsc::Sender<Delivery>,
    },
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Delivery {
    pub id: String,
    pub sent: bool,
    pub local_path: String,
    pub destination: String,
    pub error: Option<String>,
}
#[derive(Serialize)]
pub struct Status {
    pub folder: String,
    pub monitor_interval_minutes: crate::report_management::MonitorInterval,
    pub pending: usize,
    pub local_folder: String,
}

pub fn require_pro() -> Result<(), String> {
    if crate::edition::current().edition == crate::edition::Edition::Pro {
        Ok(())
    } else {
        Err("操作ログ・不具合報告はプロ版専用です".into())
    }
}
pub fn new_id() -> Result<String, String> {
    use windows_sys::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    let mut bytes = [0u8; 16];
    let result = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if result < 0 {
        return Err(format!("識別IDを生成できません: {result:#x}"));
    }
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
fn now() -> String {
    crate::diagnostics::jst_timestamp(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
}
fn date_parts(timestamp: &str) -> (String, String, String) {
    // diagnostics uses YY-MM-DDTHH:mm:ss.sss+09:00.
    let date = timestamp[..8].replace('-', "");
    let time = timestamp[9..17].replace(':', "");
    (date[..2].to_owned(), date, time)
}
pub(crate) fn local_base() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("ts-sddirecta")
        .join("reporting")
}
pub(crate) fn atomic_write(path: &Path, contents: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("保存先がありません")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    temp.write_all(contents).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
fn valid_folder(folder: &str) -> Result<String, String> {
    let folder = folder.trim();
    if folder.is_empty()
        || folder.len() > 32768
        || folder.chars().any(|c| c.is_control())
        || !Path::new(folder).is_absolute()
    {
        return Err("ログフォルダには共有パスまたは絶対パスを入力してください".into());
    }
    Ok(folder.into())
}
fn machine_name(name: &str, id: &str) -> String {
    let safe: String = name
        .chars()
        .take(40)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    format!("{}_{}", safe.trim_matches(['.', ' ']), &id[..8])
}
fn store() -> Result<Arc<Store>, String> {
    require_pro()?;
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let _guard = INIT.lock().map_err(|e| e.to_string())?;
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let base = local_base();
    let settings_path = base.join("settings.json");
    let settings: Settings = match fs::read(&settings_path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|e| format!("報告設定を読み込めません: {e}"))?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let settings = Settings {
                machine_id: new_id()?,
                folder: DEFAULT_FOLDER.into(),
                monitor_interval_minutes: Default::default(),
            };
            atomic_write(
                &settings_path,
                &serde_json::to_vec(&settings).map_err(|e| e.to_string())?,
            )?;
            settings
        }
        Err(e) => return Err(format!("報告設定を読み込めません: {e}")),
    };
    if settings.machine_id.len() != 32
        || !settings.machine_id.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("報告設定のPC識別IDが不正です".into());
    }
    valid_folder(&settings.folder)?;
    let machine = machine_name(
        &std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into()),
        &settings.machine_id,
    );
    let (queue, rx) = mpsc::sync_channel(16);
    let store = Arc::new(Store {
        base,
        machine,
        boot: new_id()?,
        settings: Mutex::new(settings),
        journal: Mutex::new(()),
        queue,
        sync_queued: AtomicBool::new(false),
        transfers_enabled: AtomicBool::new(false),
    });
    let worker = store.clone();
    std::thread::Builder::new()
        .name("support-transfer".into())
        .spawn(move || {
            while let Ok(job) = rx.recv() {
                match job {
                    Job::Logs => {
                        worker.sync_queued.store(false, Ordering::SeqCst);
                        if let Err(error) = worker.sync_logs() {
                            crate::diagnostics::record(
                                "WARN",
                                &format!("operation log transfer pending: {error}"),
                            );
                        }
                    }
                    Job::Report { id, response } => {
                        let delivery = worker.deliver(&id);
                        worker.record(
                            "REPORT",
                            &format!("id={id} sent={} reason={:?}", delivery.sent, delivery.error),
                        );
                        if let Err(error) = worker.save_delivery(&delivery) {
                            crate::diagnostics::record(
                                "ERROR",
                                &format!("report delivery status failed: {error}"),
                            );
                        }
                        let _ = response.send(delivery);
                        worker.request_sync();
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;
    let _ = STORE.set(store.clone());
    Ok(store)
}
pub(crate) fn reporting_folder() -> Result<PathBuf, String> {
    store()?.folder()
}
impl Store {
    fn root(&self) -> PathBuf {
        self.base.join(&self.machine)
    }
    fn folder(&self) -> Result<PathBuf, String> {
        Ok(PathBuf::from(
            &self.settings.lock().map_err(|e| e.to_string())?.folder,
        ))
    }
    fn record(&self, kind: &str, message: &str) {
        let result = (|| -> Result<(), String> {
            let _lock = self.journal.lock().map_err(|e| e.to_string())?;
            let stamp = now();
            let (year, date, _) = date_parts(&stamp);
            let path = self
                .root()
                .join("operations")
                .join(year)
                .join(format!("{date}.log"));
            fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
            let mut file = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .map_err(|e| e.to_string())?;
            let clean = message.replace('\r', "\\r").replace('\n', "\\n");
            writeln!(file, "{stamp} boot={} {kind} {clean}", self.boot).map_err(|e| e.to_string())
        })();
        if let Err(error) = result {
            crate::diagnostics::record("WARN", &format!("operation log write failed: {error}"));
        }
    }
    fn request_sync(&self) {
        if !self.transfers_enabled.load(Ordering::SeqCst) {
            return;
        }
        if !self.sync_queued.swap(true, Ordering::SeqCst) && self.queue.try_send(Job::Logs).is_err()
        {
            self.sync_queued.store(false, Ordering::SeqCst);
        }
    }
    fn sync_logs(&self) -> Result<(), String> {
        let _sync = JournalSync::acquire(&self.machine)?;
        let root = self.root().join("operations");
        if !root.exists() {
            return Ok(());
        }
        let destination = self
            .folder()?
            .join("logs")
            .join(&self.machine)
            .join("operations");
        for year in fs::read_dir(root).map_err(|e| e.to_string())? {
            let year = year.map_err(|e| e.to_string())?;
            if !year.file_type().map_err(|e| e.to_string())?.is_dir() {
                continue;
            }
            for file in fs::read_dir(year.path()).map_err(|e| e.to_string())? {
                let file = file.map_err(|e| e.to_string())?;
                if file.path().extension().is_none_or(|e| e != "log") {
                    continue;
                }
                // Snapshot under the local lock; never hold it during network I/O.
                let bytes = {
                    let _lock = self.journal.lock().map_err(|e| e.to_string())?;
                    fs::read(file.path()).map_err(|e| e.to_string())?
                };
                let target = destination.join(year.file_name()).join(file.file_name());
                if fs::metadata(&target).is_ok_and(|m| m.len() >= bytes.len() as u64) {
                    continue;
                }
                atomic_write(&target, &bytes)?;
            }
        }
        Ok(())
    }
    fn report_path(&self, id: &str) -> Result<PathBuf, String> {
        let mut parts = id.split('_');
        let (Some(date), Some(time), Some(category), Some(token), None) =
            (parts.next(), parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err("報告IDが不正です".into());
        };
        if date.len() != 6 || !date.bytes().all(|b| b.is_ascii_digit())
            || time.len() != 6 || !time.bytes().all(|b| b.is_ascii_digit())
            || ![ReportCategory::Bug, ReportCategory::Request, ReportCategory::Other]
                .iter().any(|kind| kind.code() == category)
            || token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("報告IDが不正です".into());
        }
        Ok(self.root().join("reports").join(&id[..2]).join(id))
    }
    fn delivery_path(&self, id: &str) -> PathBuf {
        self.root().join("delivery").join(format!("{id}.json"))
    }
    fn save_delivery(&self, delivery: &Delivery) -> Result<(), String> {
        atomic_write(
            &self.delivery_path(&delivery.id),
            &serde_json::to_vec_pretty(delivery).map_err(|e| e.to_string())?,
        )
    }
    fn pending(&self) -> Result<Vec<String>, String> {
        let root = self.root().join("reports");
        if !root.exists() {
            return Ok(Vec::new());
        }
        let mut pending = Vec::new();
        for year in fs::read_dir(root).map_err(|e| e.to_string())? {
            let year = year.map_err(|e| e.to_string())?;
            if !year.file_type().map_err(|e| e.to_string())?.is_dir() {
                continue;
            }
            for report in fs::read_dir(year.path()).map_err(|e| e.to_string())? {
                let report = report.map_err(|e| e.to_string())?;
                let id = report.file_name().to_string_lossy().into_owned();
                if self.report_path(&id).is_err()
                    || !report.path().join("environment.json").is_file()
                {
                    continue;
                }
                let delivery = fs::read(self.delivery_path(&id))
                    .ok()
                    .and_then(|b| serde_json::from_slice::<Delivery>(&b).ok());
                if delivery.is_none_or(|d| !d.sent) {
                    pending.push(id);
                }
            }
        }
        pending.sort();
        Ok(pending)
    }
    fn deliver(&self, id: &str) -> Delivery {
        let mut delivery = Delivery {
            id: id.into(),
            ..Default::default()
        };
        let result = (|| -> Result<(), String> {
            let source = self.report_path(id)?;
            delivery.local_path = source.to_string_lossy().into_owned();
            let destination = self
                .folder()?
                .join("logs")
                .join(&self.machine)
                .join("reports")
                .join(&id[..2])
                .join(id);
            delivery.destination = destination.to_string_lossy().into_owned();
            publish_report(&source, &destination)?;
            Ok(())
        })();
        delivery.sent = result.is_ok();
        delivery.error = result.err();
        delivery
    }
    fn queue_report(&self, id: String) -> Delivery {
        self.queue_reports(vec![id]).remove(0)
    }
    fn queue_reports(&self, ids: Vec<String>) -> Vec<Delivery> {
        let deadline = Instant::now() + Duration::from_secs(8);
        let pending: Vec<_> = ids.into_iter().map(|id| {
            let local_path = self.report_path(&id).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            let (tx, rx) = mpsc::channel();
            let queued = self.queue.try_send(Job::Report { id: id.clone(), response: tx }).is_ok();
            let fallback = Delivery { id, sent: false, local_path, error: Some(if queued { "共有先への接続に時間がかかっています。PC内に保存しました。未送信を再送して状態を確認できます。" } else { "転送処理が混み合っています。PC内に保存しました。あとで再送してください。" }.into()), ..Default::default() };
            (rx, fallback)
        }).collect();
        pending
            .into_iter()
            .map(|(rx, fallback)| {
                rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap_or(fallback)
            })
            .collect()
    }
}

fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            return Err("報告データ内のリンクは転送できません".into());
        }
        if kind.is_dir() {
            copy_tree(&entry.path(), &destination.join(entry.file_name()))?;
        } else {
            fs::copy(entry.path(), destination.join(entry.file_name()))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
fn publish_report(source: &Path, destination: &Path) -> Result<(), String> {
    if !source.join("screenshots/app.png").is_file() {
        return Err(
            "アプリ画面のない報告は送信できません。報告画面を開き直して新しく報告してください"
                .into(),
        );
    }
    if destination.exists() {
        // A completed report is immutable; retries never append or overwrite.
        let original = fs::read(source.join("environment.json")).map_err(|e| e.to_string())?;
        let existing = fs::read(destination.join("environment.json")).map_err(|e| e.to_string())?;
        return if original == existing {
            Ok(())
        } else {
            Err("同じ報告IDの異なるデータが共有先にあります".into())
        };
    }
    let parent = destination.parent().ok_or("報告先がありません")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    if parent
        .canonicalize()
        .map_err(|e| e.to_string())?
        .starts_with(source.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("報告データ自身の中へは転送できません".into());
    }
    let staging = parent.join(format!(
        ".{}.uploading",
        destination.file_name().unwrap().to_string_lossy()
    ));
    copy_tree(source, &staging)?;
    fs::rename(staging, destination).map_err(|e| e.to_string())
}

pub fn initialize() -> Result<(), String> {
    if require_pro().is_err() {
        return Ok(());
    }
    let store = store()?;
    store.record(
        "APP_START",
        &format!(
            "version={} edition=pro development={}",
            env!("CARGO_PKG_VERSION"),
            cfg!(debug_assertions)
        ),
    );
    store.request_sync();
    Ok(())
}
pub fn record(kind: &str, message: &str) {
    if require_pro().is_err() {
        return;
    }
    if let Some(store) = STORE.get() {
        store.record(kind, message);
        store.request_sync();
    }
}
pub fn shutdown() {
    record("APP_EXIT", "normal_exit=true");
}
pub fn sd_plan(kind: &str, plan: &crate::sd_batch::Plan) {
    record(
        "SD_TARGET",
        &format!(
            "kind={kind} run_id={} drive={} disk={} directory={:?} files={}",
            plan.run_id,
            plan.drive,
            plan.disk,
            plan.directory,
            plan.entries.len()
        ),
    );
    for entry in &plan.entries {
        record(
            "SD_FILE_PLAN",
            &format!(
                "kind={kind} run_id={} filename={:?} path={:?} address={:#x} bytes={}",
                plan.run_id, entry.filename, entry.path, entry.address, entry.size
            ),
        );
    }
}

#[tauri::command]
pub async fn get_reporting_status(activate: Option<bool>) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = store()?;
        // The main view first migrates its older UI-only setting. Do not send
        // startup logs to the default share before that migration completes.
        if activate == Some(true) {
            store.transfers_enabled.store(true, Ordering::SeqCst);
            store.request_sync();
        }
        let (folder, monitor_interval_minutes) = {
            let settings = store.settings.lock().map_err(|e| e.to_string())?;
            (settings.folder.clone(), settings.monitor_interval_minutes)
        };
        Ok(Status {
            folder,
            monitor_interval_minutes,
            pending: store.pending()?.len(),
            local_folder: store.root().to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn set_reporting_folder(folder: String, monitor_interval_minutes: Option<crate::report_management::MonitorInterval>) -> Result<(), String> {
    if monitor_interval_minutes.is_some() {
        crate::report_management::require_access()?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let folder = valid_folder(&folder)?;
        let store = store()?;
        let mut settings = store.settings.lock().map_err(|e| e.to_string())?;
        let next = Settings {
            machine_id: settings.machine_id.clone(),
            folder,
            monitor_interval_minutes: monitor_interval_minutes.unwrap_or(settings.monitor_interval_minutes),
        };
        atomic_write(
            &store.base.join("settings.json"),
            &serde_json::to_vec(&next).map_err(|e| e.to_string())?,
        )?;
        *settings = next;
        drop(settings);
        store.request_sync();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn record_support_error(message: String) -> Result<(), String> {
    require_pro()?;
    if message.len() > MAX_TEXT {
        return Err("エラーメッセージが長すぎます".into());
    }
    record("ERROR", &message);
    Ok(())
}

fn windows_version() -> String {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    let key: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\0"
        .encode_utf16()
        .collect();
    let read = |name: &str| {
        let name: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let mut data = [0u16; 256];
        let mut size = (data.len() * 2) as u32;
        let code = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                data.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if code == 0 {
            String::from_utf16_lossy(
                &data[..data.iter().position(|v| *v == 0).unwrap_or(data.len())],
            )
        } else {
            "不明".into()
        }
    };
    format!(
        "Windows build={} version={}",
        read("CurrentBuildNumber"),
        read("DisplayVersion")
    )
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportCategory {
    Bug,
    Request,
    Other,
}

impl ReportCategory {
    fn code(self) -> &'static str {
        match self {
            Self::Bug => "bug",
            Self::Request => "request",
            Self::Other => "other",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Bug => "不具合",
            Self::Request => "要望",
            Self::Other => "その他",
        }
    }

    fn validate_description(self, description: &str) -> Result<(), String> {
        if !matches!(self, Self::Bug) && description.trim().is_empty() {
            return Err("要望・その他の場合は内容を入力してください。".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryStatus {
    Missing,
    Valid,
    Invalid,
    Unavailable,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryDiagnostics {
    status: HistoryStatus,
    version: Option<i64>,
    entry_count: Option<usize>,
    error: Option<String>,
}

#[tauri::command]
pub async fn submit_bug_report(
    token: String,
    description: String,
    screen_messages: String,
    history_diagnostics: HistoryDiagnostics,
    category: ReportCategory,
) -> Result<Delivery, String> {
    require_pro()?;
    category.validate_description(&description)?;
    if description.len() > MAX_TEXT || screen_messages.len() > MAX_TEXT {
        return Err("説明文と画面メッセージは各64KB以内で入力してください".into());
    }
    if history_diagnostics.error.as_ref().is_some_and(|error| error.len() > 1024) {
        return Err("履歴の診断情報が長すぎます".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _submit = SUBMIT.try_lock().map_err(|_| "報告を保存中です")?;
        // Validate under the submission lock so a delayed duplicate request
        // cannot reuse a capture already consumed by a completed report.
        let capture = crate::app_capture::get(&token)?;
        let store = store()?;
        let id = save_local_report(&store, &capture, &description, &screen_messages, &history_diagnostics, category).map_err(
            |error| {
                crate::diagnostics::record("ERROR", &format!("report local save failed: {error}"));
                error
            },
        )?;
        crate::app_capture::discard(&capture.token);
        store.record("REPORT", &format!("id={id} saved_local=true"));
        Ok(store.queue_report(id))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn save_local_report(
    store: &Store,
    capture: &crate::app_capture::Capture,
    description: &str,
    screen_messages: &str,
    history_diagnostics: &HistoryDiagnostics,
    category: ReportCategory,
) -> Result<String, String> {
    let png = capture
        .png
        .as_ref()
        .ok_or("アプリ画面を撮影できませんでした。報告画面を開き直してください")?;
    let stamp = now();
    let (year, date, time) = date_parts(&stamp);
    let id = format!("{date}_{time}_{}_{}", category.code(), capture.token);
    let parent = store.root().join("reports").join(&year);
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let staging = tempfile::Builder::new()
        .prefix(".report-")
        .tempdir_in(&parent)
        .map_err(|e| e.to_string())?;
    let mut warnings = Vec::new();
    let log_dir = staging.path().join("logs");
    fs::create_dir(&log_dir).map_err(|e| e.to_string())?;
    let journal = store
        .root()
        .join("operations")
        .join(&year)
        .join(format!("{date}.log"));
    {
        let _lock = store.journal.lock().map_err(|e| e.to_string())?;
        if let Err(e) = fs::copy(&journal, log_dir.join(format!("{date}.log"))) {
            warnings.push(format!("操作ログを添付できません: {e}"));
        }
    }
    match crate::diagnostics::path() {
        Ok(path) => {
            if let Err(e) = snapshot_diagnostic(&path, &log_dir.join("diagnostic.log")) {
                warnings.push(e);
            }
        }
        Err(e) => warnings.push(e),
    }
    let folder = staging.path().join("screenshots");
    fs::create_dir(&folder).map_err(|e| e.to_string())?;
    fs::write(folder.join("app.png"), png).map_err(|e| e.to_string())?;
    let environment = serde_json::json!({ "report_id": id, "category": category, "created_at": stamp, "timezone": "+09:00", "version": env!("CARGO_PKG_VERSION"), "edition": "pro", "development": cfg!(debug_assertions), "pc": store.machine, "windows": windows_version(), "architecture": std::env::consts::ARCH, "sd": crate::sd_session::summary(), "screenshot_attached": true, "screenshot_error": capture.error, "warnings": warnings });
    fs::write(
        staging.path().join("environment.json"),
        serde_json::to_vec_pretty(&environment).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::write(
        staging.path().join("report.txt"),
        format!(
            "報告ID: {id}\n日時: {stamp}\n種別: {}\n\n{}\n\n収集時の注意:\n{}\n",
            category.label(),
            description.trim(),
            warnings.join("\n")
        ),
    )
    .map_err(|e| e.to_string())?;
    fs::write(log_dir.join("screen-messages.log"), screen_messages).map_err(|e| e.to_string())?;
    fs::write(
        log_dir.join("history-state.json"),
        serde_json::to_vec_pretty(history_diagnostics).map_err(|e| e.to_string())?,
    ).map_err(|e| e.to_string())?;
    let final_path = store.report_path(&id)?;
    if final_path.exists() {
        return Err("この報告は保存済みです。未送信を再送してください".into());
    }
    fs::rename(staging.path(), &final_path).map_err(|e| e.to_string())?;
    Ok(id)
}
fn snapshot_diagnostic(source: &Path, destination: &Path) -> Result<(), String> {
    // Bound the snapshot to the length observed at submission; a running SD job
    // can continue appending without turning report creation into a live stream.
    let file = fs::File::open(source).map_err(|e| e.to_string())?;
    let length = file.metadata().map_err(|e| e.to_string())?.len();
    let mut output = fs::File::create(destination).map_err(|e| e.to_string())?;
    std::io::copy(&mut file.take(length), &mut output).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn retry_bug_reports() -> Result<Vec<Delivery>, String> {
    require_pro()?;
    tauri::async_runtime::spawn_blocking(|| {
        let store = store()?;
        Ok(store.queue_reports(store.pending()?))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn discard_report_capture(token: String) -> Result<(), String> {
    require_pro()?;
    crate::app_capture::discard(&token);
    Ok(())
}
#[tauri::command]
pub async fn capture_report_preview(
    window: tauri::WebviewWindow,
) -> Result<crate::app_capture::Preview, String> {
    crate::app_capture::preview(window).await
}
#[tauri::command]
pub async fn open_local_reports() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let root = store()?.root();
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        tauri_plugin_opener::open_path(root, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_settings_default_to_one_minute_and_invalid_intervals_are_rejected() {
        let json = serde_json::json!({ "machine_id": "a".repeat(32), "folder": "C:\\reports" });
        let settings: Settings = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(u32::from(settings.monitor_interval_minutes), 1);
        for interval in [1, 10, 60, 1440] {
            let mut updated = json.clone();
            updated["monitor_interval_minutes"] = interval.into();
            let settings: Settings = serde_json::from_value(updated).unwrap();
            assert_eq!(serde_json::to_value(settings).unwrap()["monitor_interval_minutes"], interval);
        }
        let mut invalid = json;
        invalid["monitor_interval_minutes"] = 5.into();
        assert!(serde_json::from_value::<Settings>(invalid).is_err());
    }

    fn history_diagnostics() -> HistoryDiagnostics {
        HistoryDiagnostics {
            status: HistoryStatus::Invalid,
            version: Some(1),
            entry_count: Some(2),
            error: Some("履歴2件目: pathsが空です".into()),
        }
    }

    #[test]
    fn report_categories_validate_content_and_reject_unknown_values() {
        for (category, value, label) in [
            (ReportCategory::Bug, "bug", "不具合"),
            (ReportCategory::Request, "request", "要望"),
            (ReportCategory::Other, "other", "その他"),
        ] {
            assert_eq!(serde_json::to_value(category).unwrap(), value);
            assert_eq!(category.label(), label);
            for description in ["", " \n\t　"] {
                assert_eq!(category.validate_description(description).is_ok(), matches!(category, ReportCategory::Bug));
            }
            assert!(category.validate_description("改善してほしい内容").is_ok());
            let (_root, store) = fixture();
            let id = save_local_report(&store, &capture(true), "報告内容", "", &history_diagnostics(), category).unwrap();
            assert_eq!(id.split('_').nth(2), Some(value));
            let path = store.report_path(&id).unwrap();
            let environment: serde_json::Value = serde_json::from_slice(&fs::read(path.join("environment.json")).unwrap()).unwrap();
            assert_eq!(environment["category"], value);
            assert!(fs::read_to_string(path.join("report.txt")).unwrap().contains(&format!("種別: {label}\n")));
            if require_pro().is_ok() && !matches!(category, ReportCategory::Bug) {
                let error = tauri::async_runtime::block_on(submit_bug_report(
                    "missing-capture".into(), "　 ".into(), String::new(), history_diagnostics(), category,
                )).err().unwrap();
                assert!(error.contains("内容を入力"));
            }
        }
        assert!(serde_json::from_str::<ReportCategory>("\"unknown\"").is_err());
    }

    #[test]
    fn optional_description_reaches_capture_validation_but_oversized_text_is_rejected() {
        if require_pro().is_err() {
            return;
        }
        for description in ["", "   "] {
            let error = tauri::async_runtime::block_on(submit_bug_report(
                "missing-capture".into(),
                description.into(),
                String::new(),
                history_diagnostics(),
                ReportCategory::Bug,
            ))
            .err()
            .expect("missing capture must be rejected");
            assert!(error.contains("撮影情報が失われました"), "{error}");
        }
        let error = tauri::async_runtime::block_on(submit_bug_report(
            "missing-capture".into(),
            "x".repeat(MAX_TEXT + 1),
            String::new(),
            history_diagnostics(),
            ReportCategory::Bug,
        ))
        .err()
        .expect("oversized text must be rejected");
        assert!(error.contains("64KB"));
    }

    fn fixture() -> (tempfile::TempDir, Store) {
        let root = tempfile::tempdir().unwrap();
        let (queue, _rx) = mpsc::sync_channel(1);
        let store = Store {
            base: root.path().join("local"),
            machine: "PC_12345678".into(),
            boot: "test-boot".into(),
            settings: Mutex::new(Settings {
                machine_id: "12345678".repeat(4),
                folder: root.path().join("shared").to_string_lossy().into_owned(),
                monitor_interval_minutes: Default::default(),
            }),
            journal: Mutex::new(()),
            queue,
            sync_queued: AtomicBool::new(false),
            transfers_enabled: AtomicBool::new(true),
        };
        (root, store)
    }
    fn capture(png: bool) -> crate::app_capture::Capture {
        crate::app_capture::Capture {
            token: new_id().unwrap(),
            png: png.then(|| b"test app PNG".to_vec()),
            error: (!png).then(|| "capture failed".into()),
        }
    }
    #[test]
    fn journals_are_daily_short_year_append_only_and_transfers_do_not_duplicate_lines() {
        let (_root, store) = fixture();
        store.record("APP_START", "version=test");
        store.record("SD_FILE_PLAN", "path=C:\\input\\FILE-AA.001\nforged line");
        let (year, date, _) = date_parts(&now());
        let relative = PathBuf::from("operations")
            .join(&year)
            .join(format!("{date}.log"));
        let contents = fs::read_to_string(store.root().join(&relative)).unwrap();
        assert_eq!(contents.lines().count(), 2);
        assert!(contents.contains("boot=test-boot"));
        assert!(contents.contains("C:\\input\\FILE-AA.001\\nforged line"));
        assert_eq!(year.len(), 2);
        assert_eq!(date.len(), 6);
        store.sync_logs().unwrap();
        store.sync_logs().unwrap();
        let shared = store
            .folder()
            .unwrap()
            .join("logs")
            .join(&store.machine)
            .join(&relative);
        assert_eq!(fs::read_to_string(&shared).unwrap(), contents);
        store.record("APP_EXIT", "normal_exit=true");
        store.sync_logs().unwrap();
        assert_eq!(fs::read_to_string(shared).unwrap().lines().count(), 3);
    }
    #[test]
    fn reports_always_include_exact_app_image_and_keep_short_dates() {
        let (_root, store) = fixture();
        store.record("ERROR", "test error");
        {
            let capture = capture(true);
            let id = save_local_report(&store, &capture, "症状と操作手順", "14:30 エラー", &history_diagnostics(), ReportCategory::Bug).unwrap();
            let path = store.report_path(&id).unwrap();
            assert_eq!(
                fs::read(path.join("screenshots/app.png")).unwrap(),
                capture.png.clone().unwrap()
            );
            let env: serde_json::Value =
                serde_json::from_slice(&fs::read(path.join("environment.json")).unwrap()).unwrap();
            assert_eq!(env["screenshot_attached"], true);
            assert_eq!(
                env["created_at"]
                    .as_str()
                    .unwrap()
                    .split('-')
                    .next()
                    .unwrap()
                    .len(),
                2
            );
            assert!(fs::read_to_string(path.join("report.txt"))
                .unwrap()
                .contains("症状と操作手順"));
            assert_eq!(
                fs::read_to_string(path.join("logs/screen-messages.log")).unwrap(),
                "14:30 エラー"
            );
            assert!(store.pending().unwrap().contains(&id));
            let history: serde_json::Value = serde_json::from_slice(
                &fs::read(path.join("logs/history-state.json")).unwrap(),
            ).unwrap();
            assert_eq!(history, serde_json::json!({
                "status": "invalid", "version": 1, "entry_count": 2,
                "error": "履歴2件目: pathsが空です",
            }));
            assert!(save_local_report(&store, &capture, "duplicate", "", &history_diagnostics(), ReportCategory::Bug).is_err());
        }
    }
    #[test]
    fn missing_screenshot_prevents_local_save_and_transfer() {
        let (root, store) = fixture();
        let error = save_local_report(&store, &capture(false), "", "", &history_diagnostics(), ReportCategory::Bug).unwrap_err();
        assert!(error.contains("報告画面を開き直してください"));
        assert!(!store.root().join("reports").exists());
        // Old pending reports without an image must be retained, not sent.
        let source = root.path().join("old-report");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("report.txt"), "old report").unwrap();
        let destination = root.path().join("shared-report");
        assert!(publish_report(&source, &destination)
            .unwrap_err()
            .contains("アプリ画面のない報告"));
        assert!(source.join("report.txt").is_file());
        assert!(!destination.exists());
    }
    #[test]
    fn failed_delivery_preserves_report_and_retry_publishes_one_complete_folder() {
        for category in [ReportCategory::Bug, ReportCategory::Request, ReportCategory::Other] {
            let (root, store) = fixture();
            let id = save_local_report(&store, &capture(true), "送信テスト", "", &history_diagnostics(), category).unwrap();
            let folder = store.folder().unwrap();
            fs::write(&folder, b"blocks directory creation").unwrap();
            let failed = store.deliver(&id);
            assert!(!failed.sent);
            assert!(failed.error.is_some());
            store.save_delivery(&failed).unwrap();
            assert_eq!(store.pending().unwrap(), vec![id.clone()]);
            assert!(store
                .report_path(&id)
                .unwrap()
                .join("screenshots/app.png")
                .is_file());
            fs::remove_file(folder).unwrap();
            let sent = store.deliver(&id);
            assert!(sent.sent, "{:?}", sent.error);
            store.save_delivery(&sent).unwrap();
            assert!(store.pending().unwrap().is_empty());
            assert!(Path::new(&sent.destination)
                .join("screenshots/app.png")
                .is_file());
            assert!(store.deliver(&id).sent);
            assert_eq!(
                fs::read(Path::new(&sent.destination).join("logs/history-state.json")).unwrap(),
                fs::read(store.report_path(&id).unwrap().join("logs/history-state.json")).unwrap(),
            );
            assert_eq!(
                fs::read_dir(Path::new(&sent.destination).parent().unwrap())
                    .unwrap()
                    .count(),
                1
            );
            assert!(Path::new(&sent.destination).starts_with(root.path()));
            assert_eq!(Path::new(&sent.destination).file_name().unwrap().to_str(), Some(id.as_str()));
        }
    }
    #[test]
    fn invalid_paths_and_report_ids_are_rejected_without_escaping_local_root() {
        let (_root, store) = fixture();
        for folder in ["", "relative\\folder", "C:\\folder\nnext"] {
            assert!(valid_folder(folder).is_err());
        }
        assert!(valid_folder(DEFAULT_FOLDER).is_ok());
        for id in [
            "../outside",
            "261210_143025_0123456789abcdef0123456789abcdef",
            "261210_143025_unknown_0123456789abcdef0123456789abcdef",
            "261210_143025_bug_0123456789abcdef0123456789abcdef_extra",
            "261210_abcdef_bug_0123456789abcdef0123456789abcdef",
            "261210_143025_bug_0123456789abcdef0123456789abcdeg",
            "261210_143025_bug_../outside",
            "261210_143025_bug_",
            &"あ".repeat(15),
            &"あ"
                .repeat(14)
                .chars()
                .chain("abcd".chars())
                .collect::<String>(),
        ] {
            assert!(store.report_path(id).is_err());
        }
        assert_eq!(machine_name("PC/01", "12345678"), "PC_01_12345678");
    }
    #[test]
    fn edition_gate_keeps_lite_disabled() {
        if crate::edition::current().edition == crate::edition::Edition::Lite {
            assert!(require_pro().is_err());
            assert!(store().is_err());
            assert!(initialize().is_ok());
            assert!(STORE.get().is_none());
        } else {
            assert!(require_pro().is_ok());
        }
    }
}
