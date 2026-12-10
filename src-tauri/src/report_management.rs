//! Report monitoring is an opt-in operational permission, independent of edition.
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct MonitorInterval(u32);
impl Default for MonitorInterval {
    fn default() -> Self {
        Self(1)
    }
}
impl TryFrom<u32> for MonitorInterval {
    type Error = &'static str;
    fn try_from(value: u32) -> Result<Self, Self::Error> {
        match value {
            1 | 10 | 60 | 1440 => Ok(Self(value)),
            _ => Err("報告監視周期は1分・10分・1時間・1日から選択してください"),
        }
    }
}
impl From<MonitorInterval> for u32 {
    fn from(value: MonitorInterval) -> Self {
        value.0
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Permissions {
    #[serde(default)]
    report_management: bool,
}
#[derive(Serialize)]
pub struct Access {
    pub enabled: bool,
    pub warning: Option<String>,
}
fn resolve_access(pro: bool, contents: io::Result<String>) -> Access {
    if !pro {
        return Access {
            enabled: false,
            warning: None,
        };
    }
    match contents {
        Ok(contents) => {
            match serde_json::from_str::<Permissions>(contents.trim_start_matches('\u{feff}')) {
                Ok(settings) => Access {
                    enabled: settings.report_management,
                    warning: None,
                },
                Err(error) => Access {
                    enabled: false,
                    warning: Some(format!(
                        "報告管理権限の設定が不正です。報告管理を無効にしました: {error}"
                    )),
                },
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Access {
            enabled: false,
            warning: None,
        },
        Err(error) => Access {
            enabled: false,
            warning: Some(format!(
                "報告管理権限の設定を読み取れません。報告管理を無効にしました: {error}"
            )),
        },
    }
}
fn access() -> &'static Access {
    static ACCESS: OnceLock<Access> = OnceLock::new();
    ACCESS.get_or_init(|| {
        let directory = if cfg!(debug_assertions) {
            Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .to_owned())
        } else {
            std::env::current_exe().and_then(|exe| {
                exe.parent()
                    .map(Path::to_owned)
                    .ok_or_else(|| io::Error::other("exeの保存先がありません"))
            })
        };
        let contents =
            directory.and_then(|dir| fs::read_to_string(dir.join(".config/permissions.json")));
        resolve_access(crate::support::require_pro().is_ok(), contents)
    })
}
pub fn require_access() -> Result<(), String> {
    crate::support::require_pro()?;
    if access().enabled {
        Ok(())
    } else {
        Err("報告管理権限がありません".into())
    }
}
#[tauri::command]
pub fn get_report_management_access() -> &'static Access {
    access()
}

#[derive(Debug, Serialize)]
pub struct ReportRow {
    key: String,
    pc: String,
    category: String,
    created_at: String,
    read: bool,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadState {
    #[serde(default)]
    read: BTreeSet<String>,
}
static READ_STATE: Mutex<()> = Mutex::new(());
static SCAN: Mutex<()> = Mutex::new(());
fn read_state(path: &Path) -> Result<ReadState, String> {
    match fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|e| format!("既読情報を読み込めません: {e}"))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(ReadState::default()),
        Err(e) => Err(format!("既読情報を読み込めません: {e}")),
    }
}
fn state_path() -> PathBuf {
    crate::support::local_base().join("report-read-state.json")
}

fn directories(path: &Path) -> Result<Vec<fs::DirEntry>, String> {
    use std::os::windows::fs::MetadataExt;
    let metadata = fs::symlink_metadata(path)
        .map_err(|e| format!("報告フォルダーを確認できません: {}: {e}", path.display()))?;
    if metadata.file_attributes() & 0x400 != 0 {
        return Err(format!(
            "報告フォルダーのリンクは監視できません: {}",
            path.display()
        ));
    }
    let entries = fs::read_dir(path)
        .map_err(|e| format!("報告フォルダーを確認できません: {}: {e}", path.display()))?;
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let metadata = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        // Do not follow junctions/symlinks out of the configured report hierarchy.
        if metadata.is_dir() && metadata.file_attributes() & 0x400 == 0 {
            result.push(entry);
        }
    }
    Ok(result)
}
fn report_fields(id: &str) -> Option<(&str, String)> {
    let parts: Vec<_> = id.split('_').collect();
    if parts.len() != 4 {
        return None;
    }
    let (date, time, category, token) = (parts[0], parts[1], parts[2], parts[3]);
    if date.len() != 6
        || !date.bytes().all(|b| b.is_ascii_digit())
        || time.len() != 6
        || !time.bytes().all(|b| b.is_ascii_digit())
        || !matches!(category, "bug" | "request" | "other")
        || token.len() != 32
        || !token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let month: u32 = date[2..4].parse().ok()?;
    let day: u32 = date[4..6].parse().ok()?;
    let year: u32 = date[..2].parse().ok()?;
    let days = match month {
        2 if year % 4 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => return None,
    };
    if day == 0
        || day > days
        || time[..2].parse::<u32>().ok()? > 23
        || time[2..4].parse::<u32>().ok()? > 59
        || time[4..].parse::<u32>().ok()? > 59
    {
        return None;
    }
    Some((
        category,
        format!(
            "20{}/{}/{} {}:{}:{}",
            &date[..2],
            &date[2..4],
            &date[4..6],
            &time[..2],
            &time[2..4],
            &time[4..]
        ),
    ))
}
fn scan(folder: &Path, state: &ReadState) -> Result<Vec<ReportRow>, String> {
    let root = folder.join("logs");
    let mut rows = Vec::new();
    let machines = match directories(&root) {
        Ok(machines) => machines,
        Err(_)
            if matches!(fs::symlink_metadata(&root), Err(e) if e.kind() == io::ErrorKind::NotFound)
                && fs::metadata(folder).is_ok_and(|metadata| metadata.is_dir()) =>
        {
            return Ok(rows)
        }
        Err(error) => return Err(error),
    };
    for machine in machines {
        let machine_name = machine.file_name().to_string_lossy().into_owned();
        let reports = machine.path().join("reports");
        let years = match directories(&reports) {
            Ok(years) => years,
            Err(_) if matches!(fs::symlink_metadata(&reports), Err(e) if e.kind() == io::ErrorKind::NotFound) => {
                continue
            }
            Err(error) => return Err(error),
        };
        for year in years {
            let year_name = year.file_name().to_string_lossy().into_owned();
            if year_name.len() != 2 || !year_name.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            for report in directories(&year.path())? {
                let id = report.file_name().to_string_lossy().into_owned();
                let Some((category, created_at)) = report_fields(&id) else {
                    continue;
                };
                if !id.starts_with(&year_name) {
                    continue;
                }
                let key = serde_json::to_string(&(folder.to_string_lossy(), &machine_name, &id))
                    .map_err(|e| e.to_string())?;
                let pc = machine_name
                    .rsplit_once('_')
                    .filter(|(_, suffix)| {
                        suffix.len() == 8 && suffix.bytes().all(|b| b.is_ascii_hexdigit())
                    })
                    .map(|(pc, _)| pc)
                    .unwrap_or(&machine_name)
                    .to_owned();
                rows.push(ReportRow {
                    read: state.read.contains(&key),
                    key,
                    pc,
                    category: category.into(),
                    created_at,
                });
            }
        }
    }
    rows.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(a.key.cmp(&b.key)));
    Ok(rows)
}
#[tauri::command]
pub async fn scan_reports() -> Result<Vec<ReportRow>, String> {
    require_access()?;
    tauri::async_runtime::spawn_blocking(|| {
        let _scan = SCAN.try_lock().map_err(|_| "報告を確認中です")?;
        let state = {
            let _guard = READ_STATE.lock().map_err(|e| e.to_string())?;
            read_state(&state_path())?
        };
        let result = scan(&crate::support::reporting_folder()?, &state);
        if let Err(error) = &result {
            crate::diagnostics::record("WARN", &format!("report monitoring failed: {error}"));
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
fn update_read(path: &Path, key: String, read: bool) -> Result<(), String> {
    let mut state = read_state(path)?;
    if read {
        state.read.insert(key);
    } else {
        state.read.remove(&key);
    }
    crate::support::atomic_write(
        path,
        &serde_json::to_vec(&state).map_err(|e| e.to_string())?,
    )
}
#[tauri::command]
pub async fn set_report_read(key: String, read: bool) -> Result<(), String> {
    require_access()?;
    if key.len() > 65536 || serde_json::from_str::<(String, String, String)>(&key).is_err() {
        return Err("報告の識別情報が不正です".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = READ_STATE.lock().map_err(|e| e.to_string())?;
        update_read(&state_path(), key, read)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permission_is_explicit_and_pro_only() {
        assert!(resolve_access(true, Ok(r#"{"report_management":true}"#.into())).enabled);
        assert!(!resolve_access(false, Ok(r#"{"report_management":true}"#.into())).enabled);
        for value in [
            "{}",
            r#"{"report_management":false}"#,
            r#"{"report_management":"true"}"#,
            r#"{"report_managment":true}"#,
        ] {
            assert!(!resolve_access(true, Ok(value.into())).enabled);
        }
        assert!(resolve_access(true, Ok("broken".into())).warning.is_some());
        assert!(
            resolve_access(true, Err(io::ErrorKind::PermissionDenied.into()))
                .warning
                .is_some()
        );
        assert!(resolve_access(true, Err(io::ErrorKind::NotFound.into()))
            .warning
            .is_none());
    }
    #[test]
    fn interval_accepts_only_supported_values() {
        assert_eq!(MonitorInterval::default(), MonitorInterval(1));
        for value in [1, 10, 60, 1440] {
            let parsed: MonitorInterval = serde_json::from_str(&value.to_string()).unwrap();
            assert_eq!(serde_json::to_string(&parsed).unwrap(), value.to_string());
        }
        for value in ["0", "2", "-1", "1.5", "\"10\"", "null"] {
            assert!(serde_json::from_str::<MonitorInterval>(value).is_err());
        }
    }
    #[test]
    fn scans_completed_reports_and_keeps_read_state_local() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("share");
        fs::create_dir_all(&folder).unwrap();
        assert!(scan(&folder, &ReadState::default()).unwrap().is_empty());
        let reports = folder.join("logs/開発_PC_1234abcd/reports/26");
        let id = format!("261210_120000_bug_{}", "a".repeat(32));
        let newer = format!("261210_130000_request_{}", "b".repeat(32));
        for name in [
            &id,
            &newer,
            ".test.uploading",
            "261210_140000_old",
            "261332_120000_bug_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ] {
            fs::create_dir_all(reports.join(name)).unwrap();
        }
        let rows = scan(&folder, &ReadState::default()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].pc, "開発_PC");
        assert_eq!(rows[0].category, "request");
        assert_eq!(rows[0].created_at, "2026/12/10 13:00:00");
        assert!(rows.iter().all(|row| !row.read));
        let path = temp.path().join("local/read.json");
        update_read(&path, rows[0].key.clone(), true).unwrap();
        let rows = scan(&folder, &read_state(&path).unwrap()).unwrap();
        assert!(rows[0].read);
        assert!(!rows[1].read);
        assert!(scan(&folder, &ReadState::default())
            .unwrap()
            .iter()
            .all(|row| !row.read));
        update_read(&path, rows[0].key.clone(), false).unwrap();
        assert!(read_state(&path).unwrap().read.is_empty());
        assert!(scan(&temp.path().join("offline"), &ReadState::default()).is_err());
        fs::write(&path, "broken").unwrap();
        assert!(update_read(&path, rows[0].key.clone(), true).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "broken");
    }
}
