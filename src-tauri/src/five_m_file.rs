//! Export a 5M image using SD addresses minus the omitted 0x8000-byte header.
use crate::sd_batch::{Entry, Progress};
use serde::Serialize;
use std::{
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    os::windows::fs::OpenOptionsExt,
    path::Path,
    time::Instant,
};

#[derive(Serialize)]
pub struct SplitResult {
    pub progress: Progress,
    pub warnings: Vec<String>,
}

fn valid_filename(filename: &str) -> bool {
    let bytes = filename.as_bytes();
    bytes.len() == 38
        && bytes[16] == b'-'
        && bytes[25] == b'-'
        && bytes[34..].eq_ignore_ascii_case(b".dat")
        && [0..16, 17..25, 26..34]
            .iter()
            .all(|r| bytes[r.clone()].iter().all(u8::is_ascii_digit))
}

fn entries(csv: &str) -> Result<Vec<Entry>, String> {
    crate::sd_read_batch::areas(csv)?
        .into_iter()
        .filter(|e| !e.filename.eq_ignore_ascii_case("FILE-00.001"))
        .map(|mut e| {
            e.address = e
                .address
                .checked_sub(0x8000)
                .ok_or_else(|| format!("{}: 5Mの開始アドレスが不正です", e.filename))?;
            Ok(e)
        })
        .collect()
}

pub fn split(
    directory: String,
    filename: String,
    run_id: String,
    notify: impl FnMut(Progress),
) -> Result<SplitResult, String> {
    if !valid_filename(&filename) || run_id.is_empty() || run_id.len() > 100 {
        return Err("5Mファイル名または実行IDが不正です".into());
    }
    let source = crate::source_directory::file_to_open(directory, &filename)?;
    let output = crate::sd_read_batch::output_directory()?;
    // Cleanup must never delete the image being split.
    if source.ancestors().any(|path| {
        path.to_string_lossy()
            .eq_ignore_ascii_case(&output.to_string_lossy())
    }) {
        return Err("分解元のDATはoutputフォルダーの外へ置いてください".into());
    }
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ)
        .open(&source)
        .map_err(|e| format!("DATを開けません: {e}"))?;
    crate::diagnostics::record(
        "INFO",
        &format!(
            "5m_split start source={} output={}",
            source.display(),
            output.display()
        ),
    );
    export(
        &mut file,
        &output,
        entries(crate::startup_csv::DEFAULT_CSV)?,
        run_id,
        notify,
    )
}

fn export(
    source: &mut File,
    output: &Path,
    entries: Vec<Entry>,
    run_id: String,
    mut notify: impl FnMut(Progress),
) -> Result<SplitResult, String> {
    let started = Instant::now();
    let capacity = source.metadata().map_err(|e| e.to_string())?.len();
    let mut sorted = entries.clone();
    sorted.sort_by_key(|e| e.address);
    let required = sorted.iter().map(|e| e.address + e.size).max().unwrap_or(0);
    crate::sd_batch::validate_entries(&sorted, required)?;
    let mut event = Progress {
        run_id,
        filename: String::new(),
        index: 0,
        total: entries.len(),
        completed: 0,
        stage: "clean".into(),
        processed_bytes: 0,
        total_bytes: entries
            .iter()
            .map(|e| capacity.saturating_sub(e.address).min(e.size))
            .sum(),
        elapsed_ms: 0,
        file_ms: 0,
        error: None,
    };
    // Prove the input is readable before clearing output; empty images are valid but incomplete.
    if capacity > 0 {
        source
            .read_exact(&mut [0u8; 1])
            .map_err(|e| format!("DATを読めません: {e}"))?;
    }
    notify(event.clone());
    crate::sd_read_batch::reset_output(output, &entries)?;
    let mut warnings = Vec::new();
    let mut buffer = vec![0u8; crate::sd_batch::CHUNK];
    for (index, entry) in entries.iter().enumerate() {
        let file_started = Instant::now();
        event.index = index + 1;
        event.filename = entry.filename.clone();
        event.stage = "read".into();
        event.error = None;
        notify(event.clone());
        let size = capacity.saturating_sub(entry.address).min(entry.size);
        if size > 0 {
            let path = output.join(&entry.filename);
            let mut dest = OpenOptions::new()
                .write(true)
                .create_new(true)
                .share_mode(0)
                .open(&path)
                .map_err(|e| format!("{}: 保存先を開けません: {e}", entry.filename))?;
            source
                .seek(SeekFrom::Start(entry.address))
                .map_err(|e| e.to_string())?;
            let mut remaining = size;
            while remaining > 0 {
                let len = remaining.min(buffer.len() as u64) as usize;
                source
                    .read_exact(&mut buffer[..len])
                    .map_err(|e| format!("{}: DAT読込失敗: {e}", entry.filename))?;
                dest.write_all(&buffer[..len])
                    .map_err(|e| format!("{}: 保存失敗: {e}", entry.filename))?;
                remaining -= len as u64;
                event.processed_bytes += len as u64;
            }
            dest.sync_all()
                .map_err(|e| format!("{}: 保存確定失敗: {e}", entry.filename))?;
            event.completed += 1;
        }
        if size < entry.size {
            let warning = format!(
                "{}: DATサイズ不足（{} / {}バイト、{}）",
                entry.filename,
                size,
                entry.size,
                if size == 0 {
                    "未作成"
                } else {
                    "部分保存"
                }
            );
            crate::diagnostics::record("WARN", &warning);
            warnings.push(warning);
        }
        event.stage = if size > 0 { "file_done" } else { "read" }.into();
        event.elapsed_ms = started.elapsed().as_millis() as u64;
        event.file_ms = file_started.elapsed().as_millis() as u64;
        notify(event.clone());
    }
    event.stage = "done".into();
    event.filename.clear();
    event.elapsed_ms = started.elapsed().as_millis() as u64;
    notify(event.clone());
    crate::diagnostics::record(
        "INFO",
        &format!(
            "5m_split done created={} total={} warnings={}",
            event.completed,
            event.total,
            warnings.len()
        ),
    );
    Ok(SplitResult {
        progress: event,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const CSV: &str = "A,FILE-00.001,00000000,00007FFF,header\nA,FILE-AA.001,00008000,000083FF,aa\nA,FILE-AB.001,00008400,000087FF,ab\nA,FILE-AC.001,00008800,00008BFF,ac\nE,end,,";

    #[test]
    fn exports_shifted_ranges_and_preserves_subfolders() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("output");
        fs::create_dir_all(output.join("keep")).unwrap();
        fs::write(output.join("old.txt"), b"old").unwrap();
        fs::write(output.join("keep/data"), b"keep").unwrap();
        let bytes: Vec<u8> = (0..3072).map(|i| (i / 1024) as u8).collect();
        let path = temp.path().join("source.dat");
        fs::write(&path, &bytes).unwrap();
        let result = export(
            &mut File::open(path).unwrap(),
            &output,
            entries(CSV).unwrap(),
            "test".into(),
            |_| {},
        )
        .unwrap();
        assert!(result.warnings.is_empty());
        assert_eq!(result.progress.completed, 3);
        for (i, name) in ["FILE-AA.001", "FILE-AB.001", "FILE-AC.001"]
            .iter()
            .enumerate()
        {
            assert_eq!(
                fs::read(output.join(name)).unwrap(),
                bytes[i * 1024..(i + 1) * 1024]
            );
        }
        assert!(!output.join("FILE-00.001").exists());
        assert!(!output.join("old.txt").exists());
        assert_eq!(fs::read(output.join("keep/data")).unwrap(), b"keep");
    }

    #[test]
    fn saves_partial_file_and_warns_for_every_missing_range() {
        for size in [0, 1024, 1200] {
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().join("source.dat");
            fs::write(&path, vec![0x5a; size]).unwrap();
            let output = temp.path().join("output");
            let result = export(
                &mut File::open(path).unwrap(),
                &output,
                entries(CSV).unwrap(),
                "test".into(),
                |_| {},
            )
            .unwrap();
            assert_eq!(result.warnings.len(), if size == 0 { 3 } else { 2 });
            assert!(result.warnings.iter().any(|w| w.contains("FILE-AC.001")));
            assert!(!output.join("FILE-AC.001").exists());
            if size == 1200 {
                assert_eq!(
                    fs::read(output.join("FILE-AB.001")).unwrap(),
                    vec![0x5a; 176]
                );
                assert!(result
                    .warnings
                    .iter()
                    .any(|w| w.contains("FILE-AB.001") && w.contains("部分保存")));
            }
        }
    }

    #[test]
    fn validates_filename_and_rejects_addresses_before_header() {
        assert!(valid_filename("2026121006192811-00007480-00003835.dat"));
        assert!(!valid_filename("../2026121006192811-00007480-00003835.dat"));
        assert!(!valid_filename(
            "2026121006192811-00007480-00003835.dat.bak"
        ));
        assert!(entries("A,FILE-AA.001,00007000,000073FF,invalid\nE,end,,").is_err());
        let actual = entries(crate::startup_csv::DEFAULT_CSV).unwrap();
        assert_eq!(actual[0].filename, "FILE-AA.001");
        assert_eq!((actual[0].address, actual[0].size), (0, 0x400));
        assert!(!actual.iter().any(|e| e.filename == "FILE-00.001"));
    }

    #[test]
    fn invalid_ranges_leave_existing_output_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("source.dat");
        fs::write(&path, vec![0; 4096]).unwrap();
        let output = temp.path().join("output");
        fs::create_dir(&output).unwrap();
        fs::write(output.join("old.txt"), b"keep").unwrap();
        let mut invalid = entries(CSV).unwrap();
        invalid[1].address = 0;
        assert!(export(
            &mut File::open(path).unwrap(),
            &output,
            invalid,
            "test".into(),
            |_| {}
        )
        .is_err());
        assert_eq!(fs::read(output.join("old.txt")).unwrap(), b"keep");
    }
}
