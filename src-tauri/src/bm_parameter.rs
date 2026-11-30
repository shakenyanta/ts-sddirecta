use std::{fs, io::{Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}};
use serde::Serialize;
use sha2::{Digest, Sha256};

const NAME: &str = "FILE-BM.002";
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

// Separate work copies by source path AND contents. A changed source never destroys edits.
fn prepare(source_path: &Path, cache_root: &Path) -> Result<ParameterData, String> {
    let source = fs::read(source_path).map_err(|e| format!("元ファイルを読み込めません: {e}"))?;
    let path_key = format!("{:x}", Sha256::digest(source_path.to_string_lossy().replace('/', "\\").to_lowercase().as_bytes()));
    let content_key = format!("{:x}", Sha256::digest(&source));
    let directory = cache_root.join(path_key).join(content_key);
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let work_path = directory.join(NAME);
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
        definition: include_str!("../resources/FILE-BM.002.txt"),
    })
}

#[tauri::command]
pub async fn read_bm_parameter(directory: String) -> Result<ParameterData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CACHE_LOCK.lock().map_err(|e| e.to_string())?;
        let path = crate::source_directory::file_to_open(directory, NAME)?;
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
    if relative.components().count() != 3 || target.file_name().and_then(|s| s.to_str()) != Some(NAME) {
        return Err("作業フォルダーのFILE-BM.002のみ編集できます".into());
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

#[cfg(test)]
mod tests {
    use super::*;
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
