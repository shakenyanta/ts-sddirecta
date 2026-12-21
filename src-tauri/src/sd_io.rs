//! Bound each synchronous SD transfer without releasing its buffers or locks early.
use std::{
    io,
    sync::mpsc,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::{
        Threading::{GetCurrentThreadId, OpenThread, THREAD_TERMINATE},
        IO::CancelSynchronousIo,
    },
};

pub const TIMEOUT: Duration = Duration::from_secs(30);
const CANCEL_RETRY: Duration = Duration::from_millis(100);

struct ThreadHandle(HANDLE);
impl Drop for ThreadHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

/// The action must contain only the synchronous native I/O call. Capture its
/// Win32 error before signaling/joining the watchdog can overwrite GetLastError.
pub fn call(description: &str, action: impl FnOnce() -> i32) -> io::Result<()> {
    call_with_timeout(description, TIMEOUT, action)
}

fn call_with_timeout(
    description: &str,
    timeout: Duration,
    action: impl FnOnce() -> i32,
) -> io::Result<()> {
    let thread = ThreadHandle(unsafe { OpenThread(THREAD_TERMINATE, 0, GetCurrentThreadId()) });
    if thread.0 == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Other,
            format!(
                "SD入出力のタイムアウト監視を準備できません: {}",
                io::Error::last_os_error()
            ),
        ));
    }
    std::thread::scope(|scope| {
        let (finished, completion) = mpsc::channel();
        let started = Instant::now();
        let watchdog = std::thread::Builder::new().name("sd-io-timeout".into())
            .spawn_scoped(scope, move || {
                if !matches!(completion.recv_timeout(timeout.saturating_sub(started.elapsed())), Err(mpsc::RecvTimeoutError::Timeout)) {
                    return false;
                }
                crate::diagnostics::record("WARN", &format!(
                    "SD I/O timeout operation={description} timeout_ms={}; requesting cancellation; retaining buffers and SD locks until I/O returns",
                    timeout.as_millis()));
                let mut reported_error = None;
                loop {
                    // Retry also covers expiration just before the native call
                    // starts. The caller joins us before performing any further I/O.
                    if unsafe { CancelSynchronousIo(thread.0) } == 0 {
                        let error = io::Error::last_os_error();
                        if reported_error != error.raw_os_error() {
                            crate::diagnostics::record("WARN", &format!(
                                "SD I/O cancellation pending operation={description} error={error}"));
                            reported_error = error.raw_os_error();
                        }
                    }
                    if !matches!(completion.recv_timeout(CANCEL_RETRY), Err(mpsc::RecvTimeoutError::Timeout)) {
                        return true;
                    }
                }
            })?;
        let result = if action() == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        };
        let elapsed = started.elapsed();
        let _ = finished.send(());
        let timed_out = watchdog.join().map_err(|_| {
            io::Error::new(
                io::ErrorKind::Other,
                "SD入出力のタイムアウト監視が異常終了しました",
            )
        })? || elapsed >= timeout;
        if timed_out {
            crate::diagnostics::record("ERROR", &format!(
                "SD I/O returned after timeout operation={description} result={result:?}; no subsequent transfers allowed"));
            // Even a late successful completion must not resume the batch.
            Err(io::Error::new(io::ErrorKind::TimedOut, format!(
                "SD入出力が{}秒でタイムアウトしました（{description}）。入出力の終了を確認し、後続処理を停止しました。書換え済みの内容は元に戻りません。結果: {result:?}", timeout.as_secs())))
        } else {
            result
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{SetLastError, ERROR_ACCESS_DENIED, ERROR_OPERATION_ABORTED},
        Storage::FileSystem::{ReadFile, WriteFile},
        System::Pipes::CreatePipe,
    };

    #[test]
    fn normal_completion_and_original_win32_error_are_preserved() {
        call_with_timeout("immediate success", Duration::from_secs(2), || 1).unwrap();
        let error = call_with_timeout("immediate error", Duration::from_secs(2), || {
            unsafe {
                SetLastError(ERROR_ACCESS_DENIED);
            }
            0
        })
        .unwrap_err();
        assert_eq!(error.raw_os_error(), Some(ERROR_ACCESS_DENIED as i32));
    }

    #[test]
    fn late_success_is_rejected_and_watchdog_is_joined_before_next_io() {
        let error = call_with_timeout("late success", Duration::from_millis(20), || {
            // No native I/O to cancel: emulate a driver completing late.
            std::thread::sleep(Duration::from_millis(100));
            1
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        call_with_timeout("next operation", Duration::from_secs(2), || 1).unwrap();
    }

    #[test]
    fn real_blocked_windows_reads_and_writes_are_cancelled_without_removing_media() {
        for writing in [false, true] {
            let mut read = 0;
            let mut write = 0;
            assert_ne!(
                unsafe { CreatePipe(&mut read, &mut write, std::ptr::null(), 4096) },
                0
            );
            let read = ThreadHandle(read);
            let write = ThreadHandle(write);
            let (release, fallback) = mpsc::channel();
            // Close the opposite end after 3 seconds if cancellation is broken,
            // so a regression fails this test instead of hanging the test runner.
            let (peer, io_handle) = if writing {
                (read, write)
            } else {
                (write, read)
            };
            let fallback = std::thread::spawn(move || {
                let _ = fallback.recv_timeout(Duration::from_secs(3));
                drop(peer);
            });
            let mut buffer = vec![0u8; 128 * 1024];
            let mut count = 0;
            let mut native_error = None;
            let error = call_with_timeout("blocked pipe", Duration::from_millis(100), || {
                let ok = unsafe {
                    if writing {
                        WriteFile(
                            io_handle.0,
                            buffer.as_ptr(),
                            buffer.len() as u32,
                            &mut count,
                            std::ptr::null_mut(),
                        )
                    } else {
                        ReadFile(
                            io_handle.0,
                            buffer.as_mut_ptr(),
                            buffer.len() as u32,
                            &mut count,
                            std::ptr::null_mut(),
                        )
                    }
                };
                if ok == 0 {
                    native_error = io::Error::last_os_error().raw_os_error();
                }
                ok
            })
            .unwrap_err();
            let _ = release.send(());
            fallback.join().unwrap();
            assert_eq!(error.kind(), io::ErrorKind::TimedOut);
            assert_eq!(native_error, Some(ERROR_OPERATION_ABORTED as i32));
        }
    }
}
