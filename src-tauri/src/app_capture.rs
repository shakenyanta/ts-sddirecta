//! Capture the requesting WebView only. No desktop/window-DC capture or fallback.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::*};
use windows::Win32::{
    Foundation::HGLOBAL,
    System::Com::{
        StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
    },
};

pub const MAX_PNG: usize = 16 * 1024 * 1024;
#[derive(Clone)]
pub struct Capture {
    pub token: String,
    pub png: Option<Vec<u8>>,
    pub error: Option<String>,
}
static CAPTURE: Mutex<Option<Capture>> = Mutex::new(None);

#[derive(Serialize)]
pub struct Preview {
    pub token: String,
    pub image: Option<String>,
    pub error: Option<String>,
}

pub fn get(token: &str) -> Result<Capture, String> {
    CAPTURE
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .filter(|c| c.token == token)
        .cloned()
        .ok_or("撮影情報が失われました。報告画面を開き直してください".into())
}
pub fn discard(token: &str) {
    if let Ok(mut capture) = CAPTURE.lock() {
        if capture.as_ref().is_some_and(|c| c.token == token) {
            *capture = None;
        }
    }
}

pub async fn preview(window: tauri::WebviewWindow) -> Result<Preview, String> {
    crate::support::require_pro()?;
    if window.label() != "main" {
        return Err("報告はメイン画面から実行してください".into());
    }
    let token = crate::support::new_id()?;
    let (tx, rx) = mpsc::channel();
    let setup_tx = tx.clone();
    let fallback_tx = tx.clone();
    if let Err(error) = window.with_webview(move |platform| {
        let start = || -> windows::core::Result<()> {
            let stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true)? };
            let captured_stream = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let bytes = (|| -> Result<Vec<u8>, String> {
                    result.map_err(|e| e.to_string())?;
                    let mut stat = STATSTG::default();
                    unsafe {
                        captured_stream
                            .Stat(&mut stat, STATFLAG_NONAME)
                            .map_err(|e| e.to_string())?;
                    }
                    if stat.cbSize == 0 || stat.cbSize > MAX_PNG as u64 {
                        return Err("撮影画像のサイズが範囲外です".into());
                    }
                    let mut bytes = vec![0; stat.cbSize as usize];
                    let mut read = 0;
                    unsafe {
                        captured_stream
                            .Seek(0, STREAM_SEEK_SET, None)
                            .map_err(|e| e.to_string())?;
                        captured_stream
                            .Read(
                                bytes.as_mut_ptr().cast(),
                                bytes.len() as u32,
                                Some(&mut read),
                            )
                            .ok()
                            .map_err(|e| e.to_string())?;
                    }
                    if read as usize != bytes.len() || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                        return Err("撮影画像を読み込めませんでした".into());
                    }
                    Ok(bytes)
                })();
                let _ = tx.send(bytes);
                Ok(())
            }));
            unsafe {
                platform.controller().CoreWebView2()?.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                    &stream,
                    &handler,
                )?;
            }
            Ok(())
        };
        if let Err(error) = start() {
            let _ = setup_tx.send(Err(error.to_string()));
        }
    }) {
        let _ = fallback_tx.send(Err(error.to_string()));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "アプリ画面の撮影がタイムアウトしました".to_string())
            .and_then(|r| r)
    })
    .await
    .map_err(|e| e.to_string())?;
    let capture = match result {
        Ok(png) => Capture {
            token: token.clone(),
            png: Some(png),
            error: None,
        },
        Err(error) => Capture {
            token: token.clone(),
            png: None,
            error: Some(error),
        },
    };
    let preview = Preview {
        token,
        image: capture
            .png
            .as_ref()
            .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(png))),
        error: capture.error.clone(),
    };
    *CAPTURE.lock().map_err(|e| e.to_string())? = Some(capture);
    Ok(preview)
}

#[cfg(test)]
mod tests {
    use super::*;
    static SMOKE: Mutex<Option<Result<(), String>>> = Mutex::new(None);

    #[tauri::command]
    async fn capture_smoke(window: tauri::WebviewWindow, app: tauri::AppHandle) {
        let expected = window.inner_size().map_err(|e| e.to_string());
        let checked = async {
            let preview = preview(window).await?;
            if let Some(error) = preview.error {
                return Err(error);
            }
            let capture = get(&preview.token)?;
            let png = capture.png.ok_or("missing PNG")?;
            let decoder = png::Decoder::new(std::io::Cursor::new(png));
            let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
            let mut data = vec![0; reader.output_buffer_size()];
            let info = reader.next_frame(&mut data).map_err(|e| e.to_string())?;
            let expected = expected?;
            if info.width != expected.width || info.height != expected.height {
                return Err(format!(
                    "WebView size mismatch: {}x{} != {}x{}",
                    info.width, info.height, expected.width, expected.height
                ));
            }
            let channels = info.color_type.samples();
            let center = ((info.height as usize / 2) * info.width as usize
                + info.width as usize / 2)
                * channels;
            if data.get(center..center + 3) != Some(&[17, 34, 51]) {
                return Err("captured pixels do not match the app content".into());
            }
            discard(&preview.token);
            Ok(())
        }
        .await;
        let exit_code = if checked.is_ok() { 0 } else { 1 };
        *SMOKE.lock().unwrap() = Some(checked);
        app.exit(exit_code);
    }

    #[test]
    #[ignore = "requires a Windows WebView2 runtime; isolated profile, no SD or network"]
    fn native_capture_contains_only_webview_pixels() {
        let profile = tempfile::tempdir().unwrap();
        let mut context = tauri::generate_context!();
        context.config_mut().identifier =
            format!("com.tsnavigator.capture-smoke-{}", std::process::id());
        context.config_mut().build.dev_url = None;
        let config = &mut context.config_mut().app.windows[0];
        config.url = tauri::WebviewUrl::App("index.html".into());
        config.data_directory = Some(profile.path().to_owned());
        config.width = 360.0;
        config.height = 240.0;
        config.visible = false;
        let app = tauri::Builder::default().any_thread()
            .register_uri_scheme_protocol("tauri", |_, _| {
                tauri::http::Response::builder().header("Content-Type", "text/html")
                    .body(br#"<html><body style="margin:0;background:rgb(17,34,51)"><script>
                        addEventListener('load', () => setTimeout(() => window.__TAURI_INTERNALS__.invoke('capture_smoke'), 500));
                    </script></body></html>"#.to_vec()).unwrap()
            })
            .invoke_handler(tauri::generate_handler![capture_smoke])
            .setup(|app| {
                let app = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(20));
                    let mut result = SMOKE.lock().unwrap();
                    if result.is_none() { *result = Some(Err("native capture test timeout".into())); app.exit(1); }
                });
                Ok(())
            }).build(context).unwrap();
        let exit_code = app.run_return(|_, _| {});
        SMOKE
            .lock()
            .unwrap()
            .take()
            .expect("capture result")
            .unwrap();
        assert_eq!(exit_code, 0);
    }
}
