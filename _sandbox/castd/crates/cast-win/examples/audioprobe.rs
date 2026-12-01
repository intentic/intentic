//! cast-win-audioprobe: what this Windows computer offers to listen to, as JSON lines: whether it has process loopback,
//! the default output's and microphone's names, the programs with sound, then a few seconds captured from each kind of
//! source (the output, the microphone, one program, everything but this probe) with each one's peak level.
//! `audioprobe [--seconds N] [--pid N] [--tone] [--only mic,output,app,except,missing,exit]`.
//!
//! `--pid` picks the program (else the first one playing, else the first listed). `--tone` plays a quiet 1 kHz tone
//! from the probe itself (-50 dBFS, stopped before the probe ends) while the output and both process loopbacks are
//! captured, the program then being the probe, and measures the tone in each: the output and the probe's own tree
//! hear it, everything but the probe does not.

#[cfg(windows)]
fn main() {
    use cast_win::audio::{
        Flow, Loopback, LoopbackMode, Microphone, ProcessLoopback, default_device_label,
        process_loopback_supported, sessions,
    };
    let args: Vec<String> = std::env::args().collect();
    let arg = |k: &str| {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let seconds: f64 = arg("--seconds").and_then(|s| s.parse().ok()).unwrap_or(3.0);
    let with_tone = args.iter().any(|a| a == "--tone");
    let me = std::process::id();

    let only = arg("--only");
    let wanted = |kind: &str| {
        only.as_deref()
            .is_none_or(|o| o.split(',').any(|k| k == kind))
    };

    let list = sessions();
    let listing = serde_json::json!({
        "build": windows_build(),
        "processLoopback": process_loopback_supported(),
        "output": default_device_label(Flow::Render),
        "mic": default_device_label(Flow::Capture),
        "sessions": list.iter().map(|s| serde_json::json!({
            "pid": s.pid, "process": s.process, "displayName": s.display_name, "active": s.active,
        })).collect::<Vec<_>>(),
    });
    println!("{listing}");
    let app = arg("--pid")
        .and_then(|p| p.parse().ok())
        .or(with_tone.then_some(me))
        .or_else(|| list.iter().find(|s| s.active).map(|s| s.pid))
        .or_else(|| list.first().map(|s| s.pid));

    // Each capture's line as soon as it is taken.
    let report = |source: String, mut result: serde_json::Value| {
        result["source"] = source.into();
        println!("{result}");
    };
    if wanted("mic") {
        report(
            "mic".into(),
            capture(&mut Microphone::new(), seconds, false),
        );
    }
    let tone = with_tone.then(tone::Tone::start);
    if wanted("output") {
        report(
            "output".into(),
            capture(&mut Loopback::new(), seconds, with_tone),
        );
    }
    if let Some(pid) = app.filter(|_| wanted("app")) {
        let mut src = ProcessLoopback::new(pid, LoopbackMode::IncludeTree);
        report(format!("app:{pid}"), capture(&mut src, seconds, with_tone));
    }
    if wanted("except") {
        let mut src = ProcessLoopback::new(me, LoopbackMode::ExcludeTree);
        report(
            format!("output except {me}"),
            capture(&mut src, seconds, with_tone),
        );
    }
    drop(tone);
    // A process that is not there: open must say so.
    if wanted("missing") {
        let mut src = ProcessLoopback::new(u32::MAX - 3, LoopbackMode::IncludeTree);
        report("app:no-such-process".into(), capture(&mut src, 0.1, false));
    }
    // A process that exits a second into its capture: the read must fail.
    if wanted("exit")
        && let Ok(mut child) = std::process::Command::new("ping")
            .args(["-n", "2", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
    {
        let mut src = ProcessLoopback::new(child.id(), LoopbackMode::IncludeTree);
        report(
            format!("app:{} (exits)", child.id()),
            capture(&mut src, 5.0, false),
        );
        let _ = child.wait();
    }
}

/// `seconds` of `src`: how long it took to open, how many reads, how many of them had sound, the loudest sample and,
/// with `tone`, the probe's 1 kHz tone's level in the left channel.
#[cfg(windows)]
fn capture(
    src: &mut impl cast_core::audio::AudioSource,
    seconds: f64,
    tone: bool,
) -> serde_json::Value {
    use cast_core::audio::{CHANNELS, FRAME};
    use std::time::{Duration, Instant};
    let t = Instant::now();
    if let Err(e) = src.open() {
        return serde_json::json!({"error": e});
    }
    let open_ms = t.elapsed().as_secs_f64() * 1000.0;
    let mut pcm = vec![0i16; FRAME * CHANNELS as usize];
    let (mut reads, mut sounding, mut peak) = (0u32, 0u32, 0i32);
    let (mut tone_sum, mut tone_max) = (0.0f64, 0.0f64);
    let mut error = None;
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs_f64(seconds) {
        if let Err(e) = src.read(&mut pcm) {
            error = Some(e);
            break;
        }
        reads += 1;
        let p = pcm.iter().map(|&s| i32::from(s).abs()).max().unwrap_or(0);
        if p > 0 {
            sounding += 1;
        }
        peak = peak.max(p);
        if tone {
            let level = tone::level(&pcm);
            tone_sum += level;
            tone_max = tone_max.max(level);
        }
    }
    let elapsed = t.elapsed().as_secs_f64();
    src.close();
    let mut out = serde_json::json!({
        "openMs": (open_ms * 10.0).round() / 10.0,
        "seconds": (elapsed * 100.0).round() / 100.0,
        "reads": reads,
        "soundingReads": sounding,
        "peak": peak,
        // None for a capture that heard nothing at all.
        "peakDbfs": (peak > 0).then(|| (200.0 * (f64::from(peak) / 32768.0).log10()).round() / 10.0),
    });
    if tone {
        out["toneLevelMean"] = ((tone_sum / f64::from(reads.max(1)) * 10.0).round() / 10.0).into();
        out["toneLevelMax"] = ((tone_max * 10.0).round() / 10.0).into();
        out["toneAmplitude"] = tone::AMPLITUDE.into();
    }
    if let Some(e) = error {
        out["error"] = e.into();
    }
    out
}

/// The Windows build, as `RtlGetVersion` reads it.
#[cfg(windows)]
fn windows_build() -> u32 {
    use windows::Wdk::System::SystemServices::RtlGetVersion;
    use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    // SAFETY: a version structure of its stated size.
    let _ = unsafe { RtlGetVersion(&mut info) };
    info.dwBuildNumber
}

/// The probe's own quiet tone, played on the default output from a thread of its own, and its level in what was heard.
#[cfg(windows)]
mod tone {
    use cast_core::audio::{CHANNELS, FRAME, RATE};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use windows::Win32::Media::Audio::{
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, IAudioClient, IAudioRenderClient,
        IMMDeviceEnumerator, MMDeviceEnumerator, WAVEFORMATEX, eConsole, eRender,
    };
    use windows::Win32::System::Com::{
        CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
    };

    /// 1 kHz: bin 10 of a 10 ms packet at 48 kHz, so one packet measures it exactly.
    pub const HZ: f64 = 1000.0;
    /// -50 dBFS: plain to the measurement, barely audible.
    pub const AMPLITUDE: f64 = 100.0;

    /// The tone while it lives; stopped on drop.
    pub struct Tone {
        stop: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl Tone {
        pub fn start() -> Tone {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let thread = std::thread::spawn(move || {
                if let Err(e) = play(&flag) {
                    eprintln!("tone: {e}");
                }
            });
            // Playing before the first capture opens.
            std::thread::sleep(Duration::from_millis(200));
            Tone {
                stop,
                thread: Some(thread),
            }
        }
    }

    impl Drop for Tone {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    fn play(stop: &AtomicBool) -> windows::core::Result<()> {
        // SAFETY: COM on this thread, and a render client's buffer written within the frames it hands out.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let client: IAudioClient = en
                .GetDefaultAudioEndpoint(eRender, eConsole)?
                .Activate(CLSCTX_ALL, None)?;
            let align = u16::from(CHANNELS) * 2;
            let fmt = WAVEFORMATEX {
                wFormatTag: 1,
                nChannels: u16::from(CHANNELS),
                nSamplesPerSec: RATE,
                nAvgBytesPerSec: RATE * u32::from(align),
                nBlockAlign: align,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                1_000_000,
                0,
                &fmt,
                None,
            )?;
            let total = client.GetBufferSize()?;
            let render: IAudioRenderClient = client.GetService()?;
            let mut n = 0u64;
            let mut fill = |frames: u32| -> windows::core::Result<()> {
                let buf = render.GetBuffer(frames)?;
                let out = std::slice::from_raw_parts_mut(
                    buf as *mut i16,
                    frames as usize * CHANNELS as usize,
                );
                for frame in out.as_chunks_mut::<{ CHANNELS as usize }>().0 {
                    let v = (AMPLITUDE
                        * (2.0 * std::f64::consts::PI * HZ * n as f64 / f64::from(RATE)).sin())
                        as i16;
                    frame.fill(v);
                    n += 1;
                }
                render.ReleaseBuffer(frames, 0)
            };
            fill(total)?;
            client.Start()?;
            while !stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(5));
                let free = total - client.GetCurrentPadding()?;
                if free > 0 {
                    fill(free)?;
                }
            }
            client.Stop()?;
        }
        Ok(())
    }

    /// The amplitude of the 1 kHz component in a packet's left channel (one DFT bin).
    pub fn level(pcm: &[i16]) -> f64 {
        let (mut re, mut im) = (0.0f64, 0.0f64);
        for (i, frame) in pcm
            .as_chunks::<{ CHANNELS as usize }>()
            .0
            .iter()
            .take(FRAME)
            .enumerate()
        {
            let a = 2.0 * std::f64::consts::PI * HZ * i as f64 / f64::from(RATE);
            re += f64::from(frame[0]) * a.cos();
            im -= f64::from(frame[0]) * a.sin();
        }
        2.0 * (re * re + im * im).sqrt() / FRAME as f64
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("audioprobe runs on Windows");
}
