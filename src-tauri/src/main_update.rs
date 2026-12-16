//! TS-MAIN rows share the version, condition and car-type fields of FILE-BC record 11.
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::{Path, PathBuf}};

#[derive(Serialize)]
pub struct MainUpdateData {
    source_filename: String,
    source_path: String,
    source: Vec<u8>,
    value: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateField { CarType, Condition, Version }

impl UpdateField {
    fn label(self) -> &'static str {
        match self { Self::CarType => "車種", Self::Condition => "条件", Self::Version => "更新Ver" }
    }
    fn offset(self) -> usize {
        match self { Self::CarType => 24, Self::Condition => 12, Self::Version => 4 }
    }
    fn length(self) -> usize {
        match self { Self::Version => 8, _ => 2 }
    }
    fn accepts(self, value: &str) -> bool {
        match self {
            Self::CarType => matches!(value, "9 " | "1 " | "  "),
            Self::Condition => matches!(value, "00" | "01" | "02"),
            Self::Version => valid_version(value),
        }
    }
}

fn valid_version(value: &str) -> bool {
    if value.len() != 8 || !value.bytes().all(|b| b.is_ascii_digit()) { return false; }
    let year = 2000 + value[..2].parse::<u32>().unwrap();
    let month = value[2..4].parse::<u32>().unwrap();
    let day = value[4..6].parse::<u32>().unwrap();
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

fn require_pro(edition: crate::edition::Edition) -> Result<(), String> {
    if edition != crate::edition::Edition::Pro {
        return Err("TS-MAINの更新設定の変更はプロ版で利用できます".into());
    }
    Ok(())
}

fn validate_main(filename: &str) -> Result<(), String> {
    let upper = filename.to_ascii_uppercase();
    let valid = upper.strip_suffix(".HEX").and_then(|s| s.strip_prefix("TS-MAIN"))
        .is_some_and(|suffix| suffix.bytes().all(|b| b.is_ascii_digit()));
    if !valid { return Err("TS-MAIN＋半角数字.HEXのみ変更できます".into()); }
    Ok(())
}

fn field_offset(bytes: &[u8], field: UpdateField) -> Result<usize, String> {
    if bytes.is_empty() || bytes.chunks_exact(32).remainder().iter().any(|b| *b != 0xFF) {
        return Err("FILE-BCのサイズが不正です".into());
    }
    let mut matching = bytes.chunks_exact(32).enumerate()
        .filter(|(_, record)| &record[..4] == b"11FU");
    let (index, record) = matching.next().ok_or("FILE-BCに更新No=11の有効なレコードがありません")?;
    if matching.next().is_some() { return Err("FILE-BCの更新No=11が重複しています".into()); }
    let offset = field.offset();
    if !record[offset..offset + field.length()].iter().all(|b| (0x20..=0x7E).contains(b)) {
        return Err(format!("FILE-BCの{}の値が不正です", field.label()));
    }
    Ok(index * 32 + offset)
}

fn selected_path(directory: &str, filename: &str, files: &[String]) -> Result<PathBuf, String> {
    validate_main(filename)?;
    if !files.iter().any(|name| name == filename) { return Err("対象のHEXが一覧にありません".into()); }
    crate::source_directory::file_to_open(directory.into(), filename)?;
    let folder = crate::source_directory::directory(Some(directory.into()))?;
    let updates = crate::file_bc::for_files(&folder, files, crate::edition::Edition::Pro);
    let bc = updates.source_filename.ok_or("表示対象のFILE-BCを読み込めません。表示を更新してください")?;
    crate::source_directory::file_to_open(directory.into(), &bc)
}

#[tauri::command]
pub async fn read_main_update(directory: String, filename: String, files: Vec<String>, field: UpdateField) -> Result<MainUpdateData, String> {
    require_pro(crate::edition::current().edition)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = selected_path(&directory, &filename, &files)?;
        let source = fs::read(&path).map_err(|e| format!("FILE-BCを読み込めません: {e}"))?;
        let offset = field_offset(&source, field)?;
        Ok(MainUpdateData {
            source_filename: path.file_name().unwrap().to_string_lossy().into_owned(),
            source_path: path.to_string_lossy().into_owned(),
            value: String::from_utf8_lossy(&source[offset..offset + field.length()]).into_owned(),
            source,
        })
    }).await.map_err(|e| e.to_string())?
}

fn update(path: &Path, expected: &[u8], value: &str, field: UpdateField) -> Result<(), String> {
    if !field.accepts(value) { return Err(format!("{}の選択値が不正です", field.label())); }
    let offset = field_offset(expected, field)?;
    let mut bytes = expected.to_vec();
    bytes[offset..offset + field.length()].copy_from_slice(value.as_bytes());
    let mut staged = tempfile::NamedTempFile::new_in(path.parent().ok_or("保存先がありません")?)
        .map_err(|e| format!("保存の準備に失敗しました: {e}"))?;
    staged.write_all(&bytes).and_then(|_| staged.as_file().sync_all())
        .map_err(|e| format!("保存に失敗しました: {e}"))?;
    if fs::read(path).map_err(|e| format!("FILE-BCを読み込めません: {e}"))? != expected {
        return Err("FILE-BCが他の操作で変更されています。キャンセルして表示を更新してください".into());
    }
    if &expected[offset..offset + field.length()] != value.as_bytes() {
        staged.persist(path).map_err(|e| format!("FILE-BCを更新できません: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn update_main_update(directory: String, filename: String, files: Vec<String>, source_filename: String,
    expected_source: Vec<u8>, value: String, field: UpdateField) -> Result<(), String> {
    require_pro(crate::edition::current().edition)?;
    if crate::sd_worker::is_busy() { return Err("SD処理中です".into()); }
    let _activity = crate::SdActivityGuard::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = selected_path(&directory, &filename, &files)?;
        if path.file_name().and_then(|s| s.to_str()) != Some(source_filename.as_str()) {
            return Err("保存対象のFILE-BCが変わりました。キャンセルして表示を更新してください".into());
        }
        crate::diagnostics::record("INFO", &format!("main update started source={path:?} field={} value={value:?}", field.label()));
        let result = update(&path, &expected_source, &value, field);
        crate::diagnostics::record(if result.is_ok() { "INFO" } else { "WARN" },
            &format!("main update source={path:?} field={} result={result:?}", field.label()));
        result
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use UpdateField::{CarType, Condition, Version};
    fn record() -> Vec<u8> {
        let mut bytes = vec![b' '; 64];
        bytes[..4].copy_from_slice(b"01FU");
        bytes[32..36].copy_from_slice(b"11FU");
        bytes[56..58].copy_from_slice(b"9 ");
        bytes
    }
    #[test]
    fn changes_only_the_shared_car_field_and_none_is_spaces() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("FILE-BC.003");
        let original = record();
        fs::write(&path, &original).unwrap();
        for value in ["1 ", "  ", "9 "] {
            let before = fs::read(&path).unwrap();
            update(&path, &before, value, CarType).unwrap();
            let after = fs::read(&path).unwrap();
            assert_eq!(&after[56..58], value.as_bytes());
            assert_eq!(&after[..56], &original[..56]);
            assert_eq!(&after[58..], &original[58..]);
        }
    }
    #[test]
    fn failed_replacement_preserves_original() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("FILE-BC.003");
        let original = record();
        fs::write(&path, &original).unwrap();
        let permissions = fs::metadata(&path).unwrap().permissions();
        let mut readonly = permissions.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&path, readonly).unwrap();
        let result = update(&path, &original, "1 ", CarType);
        fs::set_permissions(&path, permissions).unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    #[test]
    fn uses_the_displayed_highest_bc_and_requires_it_in_the_grid() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["TS-MAIN.HEX", "TS-MAIN3.HEX", "FILE-BC.002", "FILE-BC.010"] {
            fs::write(dir.path().join(name), record()).unwrap();
        }
        let folder = dir.path().to_str().unwrap();
        let files: Vec<String> = ["TS-MAIN.HEX", "TS-MAIN3.HEX", "FILE-BC.002", "FILE-BC.010"]
            .iter().map(|s| s.to_string()).collect();
        for main in ["TS-MAIN.HEX", "TS-MAIN3.HEX"] {
            let selected = selected_path(folder, main, &files).unwrap();
            assert_eq!(selected.file_name().unwrap(), "FILE-BC.010");
        }
        assert!(selected_path(folder, "TS-MAIN.HEX", &files[..3]).is_err());
        assert!(selected_path(folder, "TS-MAIN2.HEX", &files).is_err());
    }
    #[test]
    fn refuses_stale_invalid_and_duplicate_records() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("FILE-BC.003");
        let original = record();
        fs::write(&path, &original).unwrap();
        for value in ["9", "99", "0 ", ""] { assert!(update(&path, &original, value, CarType).is_err()); }
        let mut stale = original.clone();
        stale[0] = b'2';
        assert!(update(&path, &stale, "1 ", CarType).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        let mut duplicate = original.clone();
        duplicate[..4].copy_from_slice(b"11FU");
        assert!(field_offset(&duplicate, CarType).is_err());
        assert!(field_offset(&original[..63], CarType).is_err());
        assert!(field_offset(&original[..32], CarType).is_err());
        assert!(require_pro(crate::edition::Edition::Lite).is_err());
        for name in ["TS-MAIN.HEX", "TS-MAIN3.HEX", "ts-main003.hex"] { assert!(validate_main(name).is_ok()); }
        for name in ["TS-MAINA.HEX", "TS-MAIN３.HEX", "TS-MAIN3.bin", "../TS-MAIN.HEX"] { assert!(validate_main(name).is_err()); }
    }

    #[test]
    fn condition_updates_only_bytes_12_and_13_of_record_11() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("FILE-BC.003");
        let mut original = record();
        original[44..46].copy_from_slice(b"00");
        fs::write(&path, &original).unwrap();
        for value in ["01", "02", "00"] {
            let before = fs::read(&path).unwrap();
            update(&path, &before, value, Condition).unwrap();
            let after = fs::read(&path).unwrap();
            assert_eq!(&after[44..46], value.as_bytes());
            assert_eq!(&after[..44], &original[..44]);
            assert_eq!(&after[46..], &original[46..]);
        }
        for value in ["03", "0", "  ", "9 ", "０１"] {
            assert!(update(&path, &original, value, Condition).is_err());
        }
        let mut stale = original.clone();
        stale[44..46].copy_from_slice(b"01");
        assert!(update(&path, &stale, "02", Condition).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        let mut invalid = original.clone();
        invalid[44] = 0xFF;
        assert!(field_offset(&invalid, Condition).is_err());
        // An invalid value in the other field does not prevent a condition edit.
        invalid = original.clone();
        invalid[56] = 0xFF;
        assert_eq!(field_offset(&invalid, Condition).unwrap(), 44);
        let mut duplicate = original.clone();
        duplicate[..4].copy_from_slice(b"11FU");
        assert!(field_offset(&duplicate, Condition).is_err());
    }

    #[test]
    fn version_updates_only_eight_ascii_bytes_and_validates_calendar_dates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("FILE-BC.003");
        let mut original = record();
        original[36..44].copy_from_slice(b"26061502");
        fs::write(&path, &original).unwrap();
        for value in ["26061600", "24022999", "00022909", "99123199"] {
            let before = fs::read(&path).unwrap();
            update(&path, &before, value, Version).unwrap();
            let after = fs::read(&path).unwrap();
            assert_eq!(&after[36..44], value.as_bytes());
            assert_eq!(&after[..36], &original[..36]);
            assert_eq!(&after[44..], &original[44..]);
        }
        let before = fs::read(&path).unwrap();
        for value in ["23022901", "26043100", "26000000", "26130100", "26010000",
            "260615_02", "2606150", "260615100", "260615AA", "２６０６１５０２"] {
            assert!(update(&path, &before, value, Version).is_err(), "{value}");
        }
        assert!(update(&path, &original, "26061602", Version).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        let mut invalid = before.clone();
        invalid[43] = 0xFF;
        assert!(field_offset(&invalid, Version).is_err());
    }
}
