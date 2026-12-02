//! One program's sound alone, or everything the computer plays except one program's: WASAPI process loopback
//! (`ActivateAudioInterfaceAsync` on `VAD\Process_Loopback`), which hears a process and every process it started (a
//! browser's or a meeting app's helpers come with it). [`LoopbackMode::IncludeTree`] is the source `app:<pid>`;
//! [`LoopbackMode::ExcludeTree`] is "everything but this program", which keeps a sandbox from hearing its own speech
//! played on the computer it listens to.
//!
//! The virtual device has no mix format to ask for (`GetMixFormat` is not implemented), so the stream is initialized
//! for 48 kHz stereo 16-bit outright and Windows converts to it, and it signals each packet with an event (as
//! Microsoft's ApplicationLoopback sample does) rather than being polled. The activation completes on a thread of
//! Windows' own, which wakes the opening thread; the client is then taken from the operation on the opening thread.
//!
//! The target process is held open while it is captured, so its exit is seen (a read fails, and cast-core's open after
//! it fails too, since there is nothing left to hear) and its pid cannot be reused by another program meanwhile.

use super::{DEFAULT_BACKLOG_MS, Discontinuities, Stream, join_mta};
use cast_core::audio::AudioSource;
use std::mem::ManuallyDrop;
use std::sync::OnceLock;
use std::sync::mpsc::{SyncSender, sync_channel};
use std::time::Duration;
use windows::Wdk::System::SystemServices::RtlGetVersion;
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, HANDLE, WAIT_OBJECT_0,
};
use windows::Win32::Media::Audio::{
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioClient, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
};
use windows::Win32::System::Com::BLOB;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
};
use windows::Win32::System::Variant::VT_BLOB;
use windows::core::{HRESULT, IUnknown, Interface, Ref, implement};

/// The first Windows build process loopback is used on: 19041, Windows 10 version 2004. Microsoft documents
/// `AUDIOCLIENT_ACTIVATION_PARAMS` from 20348 (Windows Server 2022), a build no Windows 10 PC ever ran, but the API
/// shipped in 19041 and works there: OBS offers its application audio capture from 19041 ("MS says 20348, but process
/// filtering seems to work earlier", plugins/win-wasapi/plugin-main.cpp). Verified here on Windows 11 build 26300
/// (rog), the only build the computers at hand run; nothing older was there to try.
const PROCESS_LOOPBACK_BUILD: u32 = 19041;

/// How long Windows may take to activate a process loopback client.
const ACTIVATE_TIMEOUT: Duration = Duration::from_secs(5);

/// Whether this Windows has process loopback ([`PROCESS_LOOPBACK_BUILD`] or later), read with `RtlGetVersion`, which
/// unlike `GetVersionEx` is not lied to by the application's manifest.
pub fn process_loopback_supported() -> bool {
    static BUILD: OnceLock<(u32, u32)> = OnceLock::new();
    let &(major, build) = BUILD.get_or_init(|| {
        let mut info = OSVERSIONINFOW {
            dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        // SAFETY: a version structure of its stated size.
        let status = unsafe { RtlGetVersion(&mut info) };
        if status.is_ok() {
            (info.dwMajorVersion, info.dwBuildNumber)
        } else {
            (0, 0)
        }
    });
    major >= 10 && build >= PROCESS_LOOPBACK_BUILD
}

/// Which side of a process tree is heard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoopbackMode {
    /// The process and every process it started, alone.
    IncludeTree,
    /// Everything the computer plays except the process and its descendants.
    ExcludeTree,
}

/// WASAPI process loopback of one process tree, or of everything but it.
pub struct ProcessLoopback {
    pid: u32,
    mode: LoopbackMode,
    /// The buffer asked for at each open.
    backlog_ms: u32,
    stream: Option<Stream>,
    /// The target process, held open while it is captured (SYNCHRONIZE: signalled when it exits); None where Windows
    /// would not let it be opened (a protected process), whose exit then goes unnoticed.
    process: Option<HANDLE>,
}

// The COM objects and the process handle are used on the audio thread alone, which opens, reads and closes them.
unsafe impl Send for ProcessLoopback {}

impl ProcessLoopback {
    pub fn new(pid: u32, mode: LoopbackMode) -> ProcessLoopback {
        ProcessLoopback {
            pid,
            mode,
            backlog_ms: DEFAULT_BACKLOG_MS,
            stream: None,
            process: None,
        }
    }

    /// The same, keeping `ms` of sound for a reader that falls behind (see [`super::DEFAULT_BACKLOG_MS`]).
    pub fn with_backlog_ms(mut self, ms: u32) -> ProcessLoopback {
        self.backlog_ms = ms;
        self
    }

    /// The packets flagged as discontinuous since it last opened.
    pub fn discontinuities(&self) -> Discontinuities {
        self.stream
            .as_ref()
            .map(|stream| stream.discontinuities)
            .unwrap_or_default()
    }

    /// The client for this process tree, activated on the virtual process loopback device.
    ///
    /// # Safety
    /// COM on this thread.
    unsafe fn activate(&self) -> Result<IAudioClient, String> {
        let e = |e: windows::core::Error| format!("process loopback: {e}");
        let params = AUDIOCLIENT_ACTIVATION_PARAMS {
            ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                    TargetProcessId: self.pid,
                    ProcessLoopbackMode: match self.mode {
                        LoopbackMode::IncludeTree => {
                            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
                        }
                        LoopbackMode::ExcludeTree => {
                            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
                        }
                    },
                },
            },
        };
        // The parameters as a VT_BLOB that points at them. Never dropped: the windows crate's PROPVARIANT clears itself
        // on drop, which would free the blob, and the blob is `params` on this stack.
        let mut prop = ManuallyDrop::new(PROPVARIANT::default());
        // SAFETY: the variant's tag and its blob member, written together; `params` outlives the activation below.
        unsafe {
            let inner = &mut *prop.Anonymous.Anonymous;
            inner.vt = VT_BLOB;
            inner.Anonymous.blob = BLOB {
                cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                pBlobData: (&raw const params).cast_mut().cast(),
            };
        }
        let (done, activated) = sync_channel(1);
        let handler: IActivateAudioInterfaceCompletionHandler = Activated { done }.into();
        // SAFETY: the device path, interface id and parameters Windows reads during the call; the operation is kept
        // until its result is taken.
        unsafe {
            let op = ActivateAudioInterfaceAsync(
                VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
                &IAudioClient::IID,
                Some(&*prop),
                &handler,
            )
            .map_err(e)?;
            activated
                .recv_timeout(ACTIVATE_TIMEOUT)
                .map_err(|_| "process loopback: Windows did not activate it in 5 s".to_string())?;
            let (mut hr, mut client) = (HRESULT(0), None::<IUnknown>);
            op.GetActivateResult(&mut hr, &mut client).map_err(e)?;
            hr.ok().map_err(e)?;
            client
                .ok_or("process loopback: activated with no client")?
                .cast::<IAudioClient>()
                .map_err(e)
        }
    }

    /// Fails once the target process has exited.
    fn check_alive(&self) -> Result<(), String> {
        if let Some(p) = self.process
            // SAFETY: the handle `open` took, alive until `close`; a zero wait only asks.
            && unsafe { WaitForSingleObject(p, 0) } == WAIT_OBJECT_0
        {
            return Err(format!("process loopback: process {} exited", self.pid));
        }
        Ok(())
    }
}

impl AudioSource for ProcessLoopback {
    fn open(&mut self) -> Result<(), String> {
        self.close();
        if !process_loopback_supported() {
            return Err(format!(
                "process loopback needs Windows 10 version 2004 (build {PROCESS_LOOPBACK_BUILD}) or later"
            ));
        }
        join_mta();
        // SAFETY: a handle closed in `close`.
        match unsafe {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                false,
                self.pid,
            )
        } {
            Ok(h) => self.process = Some(h),
            // Running, but not ours to open (a protected or another session's process): heard without watching it.
            Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => {}
            Err(e) => {
                let gone = e.code() == ERROR_INVALID_PARAMETER.to_hresult();
                return Err(if gone {
                    format!("process loopback: no process {}", self.pid)
                } else {
                    format!("process loopback: process {}: {e}", self.pid)
                });
            }
        }
        // SAFETY: COM joined above, on this (the audio) thread.
        let started = unsafe {
            self.activate().and_then(|client| {
                Stream::start(
                    "process loopback",
                    client,
                    AUDCLNT_STREAMFLAGS_LOOPBACK
                        | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                        | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                        | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                    2,
                    self.backlog_ms,
                )
            })
        };
        match started {
            Ok(s) => {
                self.stream = Some(s);
                Ok(())
            }
            Err(e) => {
                self.close();
                Err(e)
            }
        }
    }

    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        self.check_alive()?;
        self.stream
            .as_mut()
            .ok_or("process loopback is not open")?
            .read(pcm)
    }

    fn close(&mut self) {
        self.stream = None;
        if let Some(p) = self.process.take() {
            // SAFETY: the handle `open` took, closed once.
            let _ = unsafe { CloseHandle(p) };
        }
    }

    // The buffer WASAPI gave while open, else the one asked for.
    fn backlog_ns(&self) -> u64 {
        self.stream.as_ref().map_or_else(
            || u64::from(self.backlog_ms) * 1_000_000,
            |stream| stream.buffer_ns,
        )
    }
}

impl Drop for ProcessLoopback {
    fn drop(&mut self) {
        self.close();
    }
}

/// The activation's completion handler: wakes the opening thread, which takes the result from the operation itself.
/// Called on a thread of Windows' own; `#[implement]` makes it agile, as `ActivateAudioInterfaceAsync` requires.
#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Activated {
    done: SyncSender<()>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(
        &self,
        _op: Ref<IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        let _ = self.done.try_send(());
        Ok(())
    }
}
