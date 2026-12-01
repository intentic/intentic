//! The programs that have sound on the default output, one per process: Windows' audio sessions on that device
//! (`IAudioSessionManager2`), which every program that opens a stream there has, playing or not. The system sounds
//! session (pid 0) is left out, and so is a session whose process has exited, which Windows keeps listing a while.
//! These are the `app:<pid>` sources [`ProcessLoopback`](super::ProcessLoopback) captures.

use super::Com;
use std::collections::BTreeMap;
use windows::Win32::Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, HANDLE, S_OK};
use windows::Win32::Media::Audio::{
    AudioSessionStateActive, AudioSessionStateExpired, IAudioSessionControl2,
    IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator, eConsole, eRender,
};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance, CoTaskMemFree};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::core::{Interface, PCWSTR, PWSTR};

/// One program with sound on the default output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AudioSession {
    pub pid: u32,
    /// The executable's file name (`Teams.exe`); empty where Windows will not say (a protected process).
    pub process: String,
    /// The session's own name, else the executable's description (`Microsoft Teams`), else its file name.
    pub display_name: String,
    /// Whether any of its sessions is playing now.
    pub active: bool,
}

/// The programs with sound on the default output, by pid; empty when there is no output device.
pub fn sessions() -> Vec<AudioSession> {
    let _com = Com::join();
    let mut by_pid: BTreeMap<u32, AudioSession> = BTreeMap::new();
    // SAFETY: COM joined above for the call; every object is released before `_com` leaves it.
    unsafe {
        let Ok(en) =
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return Vec::new();
        };
        let Ok(dev) = en.GetDefaultAudioEndpoint(eRender, eConsole) else {
            return Vec::new();
        };
        let Ok(manager) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return Vec::new();
        };
        let Ok(list) = manager.GetSessionEnumerator() else {
            return Vec::new();
        };
        for i in 0..list.GetCount().unwrap_or(0) {
            let Some(session) = list
                .GetSession(i)
                .ok()
                .and_then(|s| s.cast::<IAudioSessionControl2>().ok())
            else {
                continue;
            };
            let pid = session.GetProcessId().unwrap_or(0);
            if pid == 0 || session.IsSystemSoundsSession() == S_OK {
                continue;
            }
            let state = session.GetState().unwrap_or(AudioSessionStateExpired);
            if state == AudioSessionStateExpired {
                continue;
            }
            let name = session
                .GetDisplayName()
                .ok()
                .map(|p| take_co_string(p))
                // `@%SystemRoot%\…,-202`: a resource reference, not a name.
                .filter(|n| !n.is_empty() && !n.starts_with('@'));
            let entry = by_pid.entry(pid).or_insert_with(|| AudioSession {
                pid,
                process: String::new(),
                display_name: String::new(),
                active: false,
            });
            entry.active |= state == AudioSessionStateActive;
            if entry.display_name.is_empty()
                && let Some(n) = name
            {
                entry.display_name = n;
            }
        }
    }
    by_pid
        .into_values()
        .filter_map(|mut s| {
            let image = match image_path(s.pid) {
                Ok(path) => path,
                Err(Gone) => return None,
            };
            if let Some(path) = &image {
                s.process = path.rsplit(['\\', '/']).next().unwrap_or(path).to_string();
            }
            if s.display_name.is_empty() {
                s.display_name = image
                    .as_deref()
                    .and_then(file_description)
                    .filter(|d| !d.trim().is_empty())
                    .unwrap_or_else(|| s.process.clone());
            }
            if s.display_name.is_empty() {
                s.display_name = format!("process {}", s.pid);
            }
            Some(s)
        })
        .collect()
}

/// The process has exited.
struct Gone;

/// The full path of a process's executable; None where Windows will not say, Gone when there is no such process.
fn image_path(pid: u32) -> Result<Option<String>, Gone> {
    // SAFETY: a handle closed below, and a path buffer of its stated size.
    unsafe {
        let h: HANDLE = match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(h) => h,
            Err(e) if e.code() == ERROR_INVALID_PARAMETER.to_hresult() => return Err(Gone),
            Err(_) => return Ok(None),
        };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok =
            QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
                .is_ok();
        let _ = CloseHandle(h);
        Ok(ok.then(|| String::from_utf16_lossy(&buf[..len as usize])))
    }
}

/// The `FileDescription` in an executable's version resource (`Microsoft Teams`), in its first listed language.
fn file_description(path: &str) -> Option<String> {
    let wpath = crate::displays::wide(path);
    // SAFETY: a version block of the size Windows asked for, and pointers into it read within the lengths it gives.
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(wpath.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut block = vec![0u8; size as usize];
        GetFileVersionInfoW(
            PCWSTR(wpath.as_ptr()),
            None,
            size,
            block.as_mut_ptr().cast(),
        )
        .ok()?;
        let query = |sub: &str| -> Option<(*const u8, u32)> {
            let sub = crate::displays::wide(sub);
            let (mut ptr, mut len) = (std::ptr::null_mut(), 0u32);
            VerQueryValueW(
                block.as_ptr().cast(),
                PCWSTR(sub.as_ptr()),
                &mut ptr,
                &mut len,
            )
            .as_bool()
            .then_some((ptr as *const u8, len))
            .filter(|&(p, l)| !p.is_null() && l > 0)
        };
        // Each translation is a language and a code page, two u16s; US English Unicode where none is listed.
        let (lang, page) = match query("\\VarFileInfo\\Translation") {
            Some((p, l)) if l >= 4 => {
                let t = std::slice::from_raw_parts(p as *const u16, 2);
                (t[0], t[1])
            }
            _ => (0x0409, 0x04b0),
        };
        let (p, len) = query(&format!(
            "\\StringFileInfo\\{lang:04x}{page:04x}\\FileDescription"
        ))?;
        // A string value's length is in characters, its terminating zero included.
        let chars = std::slice::from_raw_parts(p as *const u16, len as usize);
        Some(crate::displays::from_wide(chars).trim().to_string())
    }
}

/// A string COM allocated for the caller, read and freed.
///
/// # Safety
/// `p` is null or a CoTaskMemAlloc'd, zero-terminated string nothing else frees.
unsafe fn take_co_string(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    // SAFETY: the caller's string, read once and freed once.
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}
