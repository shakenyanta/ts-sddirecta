use std::{fs, io::{Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[cfg(test)]
const NAME: &str = "FILE-BM.002";

pub(crate) fn definition(filename: &str) -> Result<&'static str, String> {
    match filename {
        "FILE-BM.001" => Ok(include_str!("../resources/FILE-BM.001.txt")),
        "FILE-BM.002" => Ok(include_str!("../resources/FILE-BM.002.txt")),
        _ => Err(format!("未対応のFILE-BMファイルです: {filename}")),
    }
}
static CACHE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Serialize)]
pub struct ParameterData {
    source: Vec<u8>,
    work: Vec<u8>,
    source_path: String,
    work_path: String,
    definition: &'static str,
}

fn root() -> Result<PathBuf, String> {
    Ok(PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATAを取得できません")?)
        .join("ts-sddirecta").join("tmp").join("bm-parameter"))
}

fn work_path(source_path: &Path, source: &[u8], cache_root: &Path) -> PathBuf {
    let path_key = format!("{:x}", Sha256::digest(source_path.to_string_lossy().replace('/', "\\").to_lowercase().as_bytes()));
    let content_key = format!("{:x}", Sha256::digest(source));
    cache_root.join(path_key).join(content_key).join(source_path.file_name().unwrap())
}

// Separate work copies by source path AND contents. A changed source never destroys edits.
fn prepare(source_path: &Path, cache_root: &Path) -> Result<ParameterData, String> {
    let definition = definition(source_path.file_name().and_then(|s| s.to_str()).unwrap_or(""))?;
    let source = fs::read(source_path).map_err(|e| format!("元ファイルを読み込めません: {e}"))?;
    let work_path = work_path(source_path, &source, cache_root);
    fs::create_dir_all(work_path.parent().unwrap()).map_err(|e| e.to_string())?;
    match fs::OpenOptions::new().write(true).create_new(true).open(&work_path) {
        Ok(mut file) => {
            if let Err(error) = file.write_all(&source).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = fs::remove_file(&work_path);
                return Err(format!("作業コピーを保存できません: {error}"));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    let work = fs::read(&work_path).map_err(|e| format!("作業ファイルを読み込めません: {e}"))?;
    Ok(ParameterData {
        source, work,
        source_path: source_path.to_string_lossy().into_owned(),
        work_path: work_path.to_string_lossy().into_owned(),
        definition,
    })
}

#[tauri::command]
pub async fn read_bm_parameter(directory: String, filename: String) -> Result<ParameterData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CACHE_LOCK.lock().map_err(|e| e.to_string())?;
        definition(&filename)?;
        let path = crate::source_directory::file_to_open(directory, &filename)?;
        let result = prepare(&path, &root()?);
        match &result {
            Ok(data) => crate::diagnostics::record("INFO", &format!("BM parameter loaded source={:?} work={:?} bytes={}", data.source_path, data.work_path, data.work.len())),
            Err(error) => crate::diagnostics::record("WARN", &format!("BM parameter load failed source={path:?} error={error}")),
        }
        result
    }).await.map_err(|e| e.to_string())?
}

fn edit(cache_root: &Path, path: &Path, address: usize, expected: &[u8], replacement: &[u8], mask: Option<u8>) -> Result<Vec<u8>, String> {
    let cache_root = cache_root.canonicalize().map_err(|e| e.to_string())?;
    let target = path.canonicalize().map_err(|e| e.to_string())?;
    let relative = target.strip_prefix(&cache_root).map_err(|_| "作業フォルダー以外は編集できません")?;
    if relative.components().count() != 3 || definition(target.file_name().and_then(|s| s.to_str()).unwrap_or("")).is_err() {
        return Err("作業フォルダーのFILE-BM.001・FILE-BM.002のみ編集できます".into());
    }
    let mut file = fs::OpenOptions::new().read(true).write(true).open(target).map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    file.read_to_end(&mut data).map_err(|e| e.to_string())?;
    crate::bm_edit::apply_edit(&mut data, address, expected, replacement, mask)?;
    file.seek(SeekFrom::Start(address as u64)).map_err(|e| e.to_string())?;
    file.write_all(&data[address..address + replacement.len()]).and_then(|_| file.sync_data()).map_err(|e| e.to_string())?;
    Ok(data)
}

#[tauri::command]
pub async fn edit_bm_parameter(path: String, address: usize, expected: Vec<u8>, replacement: Vec<u8>, mask: Option<u8>) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CACHE_LOCK.lock().map_err(|e| e.to_string())?;
        let result = edit(&root()?, Path::new(&path), address, &expected, &replacement, mask);
        crate::diagnostics::record(if result.is_ok() { "INFO" } else { "WARN" },
            &format!("BM parameter edit path={path:?} address={address:#x} bytes={} result={:?}", replacement.len(), result.as_ref().map(|_| ()).map_err(String::as_str)));
        result
    }).await.map_err(|e| e.to_string())?
}

fn update_source(source_path: &Path, cache_root: &Path, expected_source: &[u8], expected_work: &[u8]) -> Result<ParameterData, String> {
    let work = fs::read(work_path(source_path, expected_source, cache_root))
        .map_err(|e| format!("作業ファイルを読み込めません: {e}"))?;
    if work != expected_work {
        return Err("作業ファイルが他の操作で変更されています。画面を開き直してください。".into());
    }
    if work.len() != expected_source.len() || work.is_empty() {
        return Err("作業ファイルのサイズが不正です。更新できません。".into());
    }
    // Stage beside the original so replacement cannot leave a partially written file.
    let mut staged = tempfile::NamedTempFile::new_in(source_path.parent().ok_or("元フォルダーがありません")?)
        .map_err(|e| format!("更新ファイルを準備できません: {e}"))?;
    staged.write_all(&work).and_then(|_| staged.as_file().sync_all())
        .map_err(|e| format!("更新ファイルを保存できません: {e}"))?;
    let current = fs::read(source_path).map_err(|e| format!("元ファイルを読み込めません: {e}"))?;
    if current != expected_source {
        return Err("元ファイルが他の操作で変更されています。画面を開き直してください。".into());
    }
    staged.persist(source_path).map_err(|e| format!("元ファイルを更新できません: {e}"))?;
    // Explicit publication starts a new baseline, even when returning to a previously
    // edited source value. Do not resurrect that value's old pending changes.
    let reload = || -> Result<ParameterData, String> {
        let mut data = prepare(source_path, cache_root)?;
        if data.work != data.source {
            let mut baseline = tempfile::NamedTempFile::new_in(Path::new(&data.work_path).parent().unwrap())
                .map_err(|e| e.to_string())?;
            baseline.write_all(&data.source).and_then(|_| baseline.as_file().sync_all()).map_err(|e| e.to_string())?;
            baseline.persist(&data.work_path).map_err(|e| e.to_string())?;
            data.work = data.source.clone();
        }
        Ok(data)
    };
    reload().map_err(|e| format!("元ファイルは更新しましたが、再読み込みに失敗しました。画面を開き直してください: {e}"))
}

#[tauri::command]
pub async fn update_bm_parameter(directory: String, filename: String, expected_source: Vec<u8>, expected_work: Vec<u8>) -> Result<ParameterData, String> {
    if crate::sd_worker::is_busy() {
        return Err("SD処理中です".into());
    }
    let _activity = crate::SdActivityGuard::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CACHE_LOCK.lock().map_err(|e| e.to_string())?;
        definition(&filename)?;
        let path = crate::source_directory::file_to_open(directory, &filename)?;
        crate::diagnostics::record("INFO", &format!("BM parameter update started source={path:?}"));
        let result = update_source(&path, &root()?, &expected_source, &expected_work);
        crate::diagnostics::record(if result.is_ok() { "INFO" } else { "WARN" },
            &format!("BM parameter update source={path:?} result={:?}", result.as_ref().map(|_| ()).map_err(String::as_str)));
        result
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parameter1_uses_its_definition_and_updates_only_its_own_source() {
        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("cache");
        let first = temp.path().join("FILE-BM.001");
        let second = temp.path().join("FILE-BM.002");
        fs::write(&first, [3, 6]).unwrap();
        fs::write(&second, [3, 6]).unwrap();
        let data = prepare(&first, &cache).unwrap();
        let other = prepare(&second, &cache).unwrap();
        assert_eq!(data.definition, include_str!("../resources/FILE-BM.001.txt"));
        assert_eq!(other.definition, include_str!("../resources/FILE-BM.002.txt"));
        assert_eq!(Path::new(&data.work_path).file_name().unwrap(), "FILE-BM.001");
        assert_ne!(data.work_path, other.work_path);
        edit(&cache, Path::new(&data.work_path), 1, &[6], &[7], None).unwrap();
        let updated = update_source(&first, &cache, &[3, 6], &[3, 7]).unwrap();
        assert_eq!(updated.source, [3, 7]);
        assert_eq!(updated.work, updated.source);
        assert_eq!(fs::read(&second).unwrap(), [3, 6]);
        assert_eq!(fs::read(other.work_path).unwrap(), [3, 6]);
        for invalid in ["FILE-BM.003", "../FILE-BM.001", ""] {
            assert!(definition(invalid).is_err());
        }
    }

    #[test]
    fn updates_source_and_reopens_with_a_rebased_work_copy() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join(NAME);
        let cache = temp.path().join("cache");
        fs::write(&source, [0x5a, 3]).unwrap();
        let first = prepare(&source, &cache).unwrap();
        edit(&cache, Path::new(&first.work_path), 0, &[0x5a], &[0x0a], None).unwrap();
        let updated = update_source(&source, &cache, &[0x5a, 3], &[0x0a, 3]).unwrap();
        assert_eq!(fs::read(&source).unwrap(), [0x0a, 3]);
        assert_eq!(updated.source, updated.work);
        assert_ne!(first.work_path, updated.work_path);
        assert_eq!(prepare(&source, &cache).unwrap().work, [0x0a, 3]);
        edit(&cache, Path::new(&updated.work_path), 1, &[3], &[4], None).unwrap();
        let next = update_source(&source, &cache, &[0x0a, 3], &[0x0a, 4]).unwrap();
        assert_eq!(next.source, [0x0a, 4]);
        assert_eq!(next.source, next.work);
        edit(&cache, Path::new(&next.work_path), 0, &[0x0a], &[0x5a], None).unwrap();
        edit(&cache, Path::new(&next.work_path), 1, &[4], &[3], None).unwrap();
        let reverted = update_source(&source, &cache, &[0x0a, 4], &[0x5a, 3]).unwrap();
        assert_eq!(reverted.source, [0x5a, 3]);
        assert_eq!(reverted.work, reverted.source);
        assert_eq!(prepare(&source, &cache).unwrap().work, [0x5a, 3]);
    }

    #[test]
    fn refuses_stale_or_invalid_updates_without_overwriting_source() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join(NAME);
        let cache = temp.path().join("cache");
        fs::write(&source, [0x5a, 3]).unwrap();
        let first = prepare(&source, &cache).unwrap();
        fs::write(&first.work_path, [0x0a, 3]).unwrap();
        assert!(update_source(&source, &cache, &[0x5a, 3], &[0x0b, 3]).is_err());
        assert_eq!(fs::read(&source).unwrap(), [0x5a, 3]);
        fs::write(&first.work_path, [0x0a]).unwrap();
        assert!(update_source(&source, &cache, &[0x5a, 3], &[0x0a]).is_err());
        assert_eq!(fs::read(&source).unwrap(), [0x5a, 3]);
        fs::write(&first.work_path, [0x0a, 3]).unwrap();
        fs::write(&source, [0x7a, 3]).unwrap();
        assert!(update_source(&source, &cache, &[0x5a, 3], &[0x0a, 3]).is_err());
        assert_eq!(fs::read(&source).unwrap(), [0x7a, 3]);
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 2);
        fs::remove_file(&source).unwrap();
        assert!(update_source(&source, &cache, &[0x5a, 3], &[0x0a, 3]).is_err());
        assert!(!source.exists());
    }

    #[test]
    fn failed_replacement_keeps_original_and_pending_edits() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join(NAME);
        let cache = temp.path().join("cache");
        fs::write(&source, [0x5a]).unwrap();
        let first = prepare(&source, &cache).unwrap();
        fs::write(&first.work_path, [0x0a]).unwrap();
        let permissions = fs::metadata(&source).unwrap().permissions();
        let mut read_only = permissions.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&source, read_only).unwrap();
        let result = update_source(&source, &cache, &[0x5a], &[0x0a]);
        fs::set_permissions(&source, permissions).unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read(&source).unwrap(), [0x5a]);
        assert_eq!(fs::read(&first.work_path).unwrap(), [0x0a]);
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 2);
    }

    #[test]
    fn preserves_source_edits_and_separates_changed_sources() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join(NAME);
        let cache = temp.path().join("cache");
        fs::write(&source, [3, 6, 7]).unwrap();
        let first = prepare(&source, &cache).unwrap();
        edit(&cache, Path::new(&first.work_path), 1, &[6], &[8], None).unwrap();
        assert_eq!(fs::read(&source).unwrap(), [3, 6, 7]);
        assert_eq!(prepare(&source, &cache).unwrap().work, [3, 8, 7]);
        assert!(edit(&cache, &source, 0, &[3], &[0], None).is_err());
        assert!(edit(&cache, Path::new(&first.work_path), 1, &[6], &[0], None).is_err());
        fs::write(&source, [4]).unwrap();
        let second = prepare(&source, &cache).unwrap();
        assert_ne!(first.work_path, second.work_path);
        assert_eq!(second.work, [4]);
        assert_eq!(fs::read(&first.work_path).unwrap(), [3, 8, 7]);
        fs::remove_file(&source).unwrap();
        assert!(prepare(&source, &cache).is_err());
    }
}
