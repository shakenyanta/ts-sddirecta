//! The GUI can disappear; the SD operation and its last result belong to Rust.
use crate::{diagnostics::OperationStatus, sd_batch::Progress};
use serde::Serialize;
use std::sync::Mutex;
use tauri::Emitter;

#[derive(Clone, Default, Serialize)]
pub struct Snapshot {
    pub run_id: String,
    pub kind: String,
    pub running: bool,
    pub preparation: bool,
    pub simple_test: bool,
    pub progress: Option<Progress>,
    pub operation: Option<OperationStatus>,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
    pub milestones: Vec<Progress>,
    pub revision: u64,
}

static SESSION: Mutex<Option<Snapshot>> = Mutex::new(None);

#[tauri::command]
pub fn get_sd_session() -> Option<Snapshot> {
    SESSION.lock().ok()?.clone()
}

#[tauri::command]
pub fn dismiss_sd_session(run_id: String) {
    if let Ok(mut current) = SESSION.lock() {
        if current
            .as_ref()
            .is_some_and(|s| !s.running && s.run_id == run_id)
        {
            *current = None;
        }
    }
}

pub fn summary() -> String {
    get_sd_session()
        .map(|s| {
            format!(
                "sd_run_id={} sd_kind={} sd_running={} sd_stage={} sd_completed={}/{}",
                s.run_id,
                s.kind,
                s.running,
                s.progress
                    .as_ref()
                    .map(|p| p.stage.as_str())
                    .unwrap_or("prepare"),
                s.progress.as_ref().map(|p| p.completed).unwrap_or(0),
                s.progress.as_ref().map(|p| p.total).unwrap_or(0),
            )
        })
        .unwrap_or_else(|| "sd_running=false".into())
}

pub struct Session {
    run_id: String,
    app: tauri::AppHandle,
    finished: bool,
}

impl Session {
    pub fn set_format_test(&self, simple_test: bool) {
        if let Ok(mut current) = SESSION.lock() {
            if let Some(s) = current.as_mut().filter(|s| s.run_id == self.run_id) {
                s.simple_test = simple_test;
            }
        }
    }
    // Caller holds WRITE_RUNNING, including during preparation.
    pub fn start(app: &tauri::AppHandle, kind: &str, run_id: &str, preparation: bool) -> Self {
        if !preparation { crate::support::record("SD_START", &format!("kind={kind} run_id={run_id}")); }
        if let Ok(mut current) = SESSION.lock() {
            let revision = current.as_ref().map_or(1, |s| s.revision + 1);
            *current = Some(Snapshot {
                run_id: run_id.into(),
                kind: kind.into(),
                running: true,
                preparation,
                revision,
                ..Default::default()
            });
        }
        Self {
            run_id: run_id.into(),
            app: app.clone(),
            finished: false,
        }
    }

    pub fn finish<T: Serialize>(&mut self, result: &Result<T, String>) {
        self.finished = true;
        let snapshot = if let Ok(mut current) = SESSION.lock() {
            current
                .as_mut()
                .filter(|s| s.run_id == self.run_id)
                .map(|s| {
                    s.running = false;
                    s.operation = None;
                    s.revision += 1;
                    match result {
                        Ok(value) => {
                            if !s.preparation {
                                s.result = serde_json::to_value(value).ok();
                            }
                        }
                        Err(error) => s.error = Some(error.clone()),
                    }
                    s.clone()
                })
        } else {
            None
        };
        if let Some(snapshot) = snapshot {
            if !snapshot.preparation || snapshot.error.is_some() {
                crate::support::record(if snapshot.error.is_some() { "ERROR" } else { "SD_END" },
                    &format!("kind={} run_id={} preparation={} completed={} result={:?}", snapshot.kind, snapshot.run_id, snapshot.preparation,
                        snapshot.progress.as_ref().map_or(0, |p| p.completed), snapshot.error.as_deref().unwrap_or("success")));
            }
            let _ = self.app.emit("sd-session-finished", snapshot);
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if !self.finished {
            self.finish::<()>(&Err(
                "SD処理の終了結果を取得できませんでした。診断ログを確認してください".into(),
            ));
        }
    }
}

fn update_progress(snapshot: &mut Snapshot, progress: &Progress) {
    snapshot.progress = Some(progress.clone());
    snapshot.operation = None;
    snapshot.revision += 1;
    if matches!(
        progress.stage.as_str(),
        "file_done" | "final_file_done" | "failed" | "final_failed" | "done"
    ) || progress.stage.ends_with("_done")
    {
        // Keep recent milestones only. Full details remain in the diagnostic log.
        if snapshot.milestones.len() == 200 {
            snapshot.milestones.remove(0);
        }
        snapshot.milestones.push(progress.clone());
    }
}

pub fn progress(app: &tauri::AppHandle, progress: Progress) {
    if matches!(progress.stage.as_str(), "file_done" | "final_file_done" | "failed" | "final_failed") {
        crate::support::record("SD_FILE_RESULT", &format!("run_id={} filename={:?} stage={} completed={}/{} error={:?}", progress.run_id, progress.filename, progress.stage, progress.completed, progress.total, progress.error));
    }
    if let Ok(mut current) = SESSION.lock() {
        if let Some(s) = current
            .as_mut()
            .filter(|s| s.running && s.run_id == progress.run_id)
        {
            update_progress(s, &progress);
        }
    }
    let _ = app.emit("sd-progress", progress);
}

pub fn operation(app: &tauri::AppHandle, operation: OperationStatus) {
    if let Ok(mut current) = SESSION.lock() {
        if let Some(s) = current
            .as_mut()
            .filter(|s| s.running && s.run_id == operation.run_id)
        {
            s.operation = Some(operation.clone());
            s.revision += 1;
        }
    }
    let _ = app.emit("sd-operation", operation);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_latest_progress_and_bounded_milestones() {
        let mut snapshot = Snapshot::default();
        let mut p = Progress {
            run_id: "test".into(),
            filename: "test.bin".into(),
            index: 0,
            total: 300,
            completed: 0,
            stage: "file_done".into(),
            processed_bytes: 0,
            total_bytes: 300,
            elapsed_ms: 0,
            file_ms: 0,
            error: None,
        };
        for i in 0..300 {
            p.completed = i;
            update_progress(&mut snapshot, &p);
        }
        assert_eq!(snapshot.milestones.len(), 200);
        assert_eq!(snapshot.milestones[0].completed, 100);
        assert_eq!(snapshot.progress.unwrap().completed, 299);
        assert_eq!(snapshot.revision, 300);
    }
}
