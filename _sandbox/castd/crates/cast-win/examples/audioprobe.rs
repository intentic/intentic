//! cast-win-audioprobe: what this Windows computer offers to listen to, as JSON lines: whether it has process loopback,
//! the default output's and microphone's names, every connected output and microphone, the programs with sound, then a
//! few seconds captured from each kind of source (the output, the microphone, one program, everything but this probe,
//! one output and one microphone that are not the default) with each one's peak level. Levels only: no sound is kept.
//! `audioprobe [--seconds N] [--pid N] [--tone] [--mic-device ID] [--output-device ID] [--stall-ms N]
//! [--only mic,output,app,except,missing,exit,mic-device,output-device,stall]`.
//!
//! `--pid` picks the program (else the first one playing, else the first listed). `--tone` plays a quiet 1 kHz tone
//! from the probe itself (-50 dBFS, stopped before the probe ends) while the output and both process loopbacks are
//! captured, the program then being the probe, and measures the tone in each: the output and the probe's own tree
//! hear it, everything but the probe does not. `--mic-device` and `--output-device` pick a device by its Windows id
//! (else the first that is not the default); the output's tone, with `--tone`, plays on that device. `stall` captures a
//! microphone twice, with the 100 ms buffer and with 2 s, the reader sleeping `--stall-ms` (500) a second in, and says
//! how much sound each lost: the reads' sound against the time that passed, the packets flagged discontinuous, and
//! what a timeline stamped as remoted's is (by arrival, knowing `backlog_ns`) would call lost.

#[cfg(windows)]
fn main() {
    use cast_win::audio::{
        Flow, Loopback, LoopbackMode, Microphone, ProcessLoopback, default_device_label, endpoints,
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
    let (outputs, mics) = (endpoints(Flow::Render), endpoints(Flow::Capture));
    let devices = |all: &[cast_win::audio::AudioEndpoint]| {
        all.iter()
            .map(|d| serde_json::json!({"id": d.id, "label": d.label, "isDefault": d.is_default}))
            .collect::<Vec<_>>()
    };
    let listing = serde_json::json!({
        "build": windows_build(),
        "processLoopback": process_loopback_supported(),
        "output": default_device_label(Flow::Render),
        "mic": default_device_label(Flow::Capture),
        "outputs": devices(&outputs),
        "mics": devices(&mics),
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
    // A device by its id, else the first that is not the default.
    let pick = |all: &[cast_win::audio::AudioEndpoint], asked: Option<String>| {
        asked
            .and_then(|id| all.iter().find(|d| d.id == id).cloned())
            .or_else(|| all.iter().find(|d| !d.is_default).cloned())
    };
    let none = |what: &str| serde_json::json!({"error": format!("no {what} but the default")});
    if wanted("mic") {
        report(
            "mic".into(),
            capture(&mut Microphone::new(), seconds, false, None),
        );
    }
    if wanted("mic-device") {
        match pick(&mics, arg("--mic-device")) {
            Some(device) => {
                let mut src = Microphone::of(device.id.clone());
                let mut out = capture(&mut src, seconds, false, None);
                out["label"] = device.label.into();
                out["isDefault"] = device.is_default.into();
                report(format!("mic:{}", device.id), out);
            }
            None => report("mic-device".into(), none("microphone")),
        }
    }
    if wanted("output-device") {
        match pick(&outputs, arg("--output-device")) {
            Some(device) => {
                let tone = with_tone.then(|| tone::Tone::start(Some(device.id.clone())));
                let mut src = Loopback::of(device.id.clone());
                let mut out = capture(&mut src, seconds, with_tone, None);
                drop(tone);
                out["label"] = device.label.into();
                out["isDefault"] = device.is_default.into();
                report(format!("output:{}", device.id), out);
            }
            None => report("output-device".into(), none("output")),
        }
    }
    if wanted("stall") {
        let stall_ms: u64 = arg("--stall-ms")
            .and_then(|s| s.parse().ok())
            .unwrap_or(500);
        let stall = Some((
            std::time::Duration::from_secs(1),
            std::time::Duration::from_millis(stall_ms),
        ));
        let device = pick(&mics, arg("--mic-device"));
        for backlog in [cast_win::audio::DEFAULT_BACKLOG_MS, 2_000] {
            let src = match &device {
                Some(device) => Microphone::of(device.id.clone()),
                None => Microphone::new(),
            };
            let mut src = src.with_backlog_ms(backlog);
            let mut out = capture(&mut src, seconds.max(3.0), false, stall);
            out["backlogMsAsked"] = backlog.into();
            report(format!("stall {stall_ms} ms, mic"), out);
        }
    }
    let tone = with_tone.then(|| tone::Tone::start(None));
    if wanted("output") {
        report(
            "output".into(),
            capture(&mut Loopback::new(), seconds, with_tone, None),
        );
    }
    if let Some(pid) = app.filter(|_| wanted("app")) {
        let mut src = ProcessLoopback::new(pid, LoopbackMode::IncludeTree);
        report(
            format!("app:{pid}"),
            capture(&mut src, seconds, with_tone, None),
        );
    }
    if wanted("except") {
        let mut src = ProcessLoopback::new(me, LoopbackMode::ExcludeTree);
        report(
            format!("output except {me}"),
            capture(&mut src, seconds, with_tone, None),
        );
    }
    drop(tone);
    // A process that is not there: open must say so.
    if wanted("missing") {
        let mut src = ProcessLoopback::new(u32::MAX - 3, LoopbackMode::IncludeTree);
        report(
            "app:no-such-process".into(),
            capture(&mut src, 0.1, false, None),
        );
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
            capture(&mut src, 5.0, false, None),
        );
        let _ = child.wait();
    }
}

/// A source whose discontinuities can be asked for.
#[cfg(windows)]
trait Probed: cast_core::audio::AudioSource {
    fn glitches(&self) -> cast_win::audio::Discontinuities;
}

#[cfg(windows)]
mod probed {
    use super::Probed;
    use cast_win::audio::{Discontinuities, Loopback, Microphone, ProcessLoopback};
    impl Probed for Loopback {
        fn glitches(&self) -> Discontinuities {
            self.discontinuities()
        }
    }
    impl Probed for Microphone {
        fn glitches(&self) -> Discontinuities {
            self.discontinuities()
        }
    }
    impl Probed for ProcessLoopback {
        fn glitches(&self) -> Discontinuities {
            self.discontinuities()
        }
    }
}

/// `seconds` of `src`: how long it took to open, how many reads, how many of them had sound, the loudest sample, the
/// packets flagged discontinuous and, with `tone`, the probe's 1 kHz tone's level in the left channel. With `stall`
/// (after, for how long) the reader sleeps once, and the sound read is set against the time that passed and stamped
/// as remoted's timeline stamps it.
#[cfg(windows)]
fn capture(
    src: &mut impl Probed,
    seconds: f64,
    tone: bool,
    stall: Option<(std::time::Duration, std::time::Duration)>,
) -> serde_json::Value {
    use cast_core::audio::{CHANNELS, FRAME};
    use std::time::{Duration, Instant};
    let t = Instant::now();
    if let Err(e) = src.open() {
        return serde_json::json!({"error": e});
    }
    let open_ms = t.elapsed().as_secs_f64() * 1000.0;
    let backlog_ns = src.backlog_ns();
    let mut pcm = vec![0i16; FRAME * CHANNELS as usize];
    let (mut reads, mut sounding, mut peak) = (0u32, 0u32, 0i32);
    let (mut tone_sum, mut tone_max) = (0.0f64, 0.0f64);
    let mut error = None;
    let mut stalled = stall.is_none();
    let mut stamps = timeline::Timeline::new(backlog_ns);
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs_f64(seconds) {
        if !stalled && let Some((_, sleep)) = stall.filter(|(after, _)| t.elapsed() >= *after) {
            std::thread::sleep(sleep);
            stalled = true;
        }
        if let Err(e) = src.read(&mut pcm) {
            error = Some(e);
            break;
        }
        stamps.stamp(t.elapsed().as_nanos() as u64);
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
    let glitches = src.glitches();
    src.close();
    let mut out = serde_json::json!({
        "openMs": (open_ms * 10.0).round() / 10.0,
        "seconds": (elapsed * 100.0).round() / 100.0,
        "reads": reads,
        "soundingReads": sounding,
        "peak": peak,
        // None for a capture that heard nothing at all.
        "peakDbfs": (peak > 0).then(|| (200.0 * (f64::from(peak) / 32768.0).log10()).round() / 10.0),
        "backlogMs": backlog_ns / 1_000_000,
        "discontinuities": {
            "packets": glitches.packets,
            "frames": glitches.frames,
            "gapMs": glitches.gap_ns / 1_000_000,
            "overflowedMs": glitches.overflowed_ns / 1_000_000,
        },
    });
    if stall.is_some() {
        // 10 ms a read: the sound read against the time that passed is what the source dropped.
        out["soundMs"] = (u64::from(reads) * 10).into();
        out["wallMs"] = ((elapsed * 1000.0).round() as u64).into();
        out["stamperLostMs"] = (stamps.lost_ns / 1_000_000).into();
        out["stampsInOrder"] = stamps.in_order.into();
    }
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
        /// Played on the output whose Windows id is `device`, else on the default.
        pub fn start(device: Option<String>) -> Tone {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let thread = std::thread::spawn(move || {
                if let Err(e) = play(&flag, device.as_deref()) {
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

    fn play(stop: &AtomicBool, device: Option<&str>) -> windows::core::Result<()> {
        // SAFETY: COM on this thread, and a render client's buffer written within the frames it hands out.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let dev = match device {
                None => en.GetDefaultAudioEndpoint(eRender, eConsole)?,
                Some(id) => {
                    let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                    en.GetDevice(windows::core::PCWSTR(wide.as_ptr()))?
                }
            };
            let client: IAudioClient = dev.Activate(CLSCTX_ALL, None)?;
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

/// Reads stamped as remoted's capture stamps frames (`_devices/remoted/src/audio/clock.rs`), 10 ms a read: by arrival,
/// a frame later than the source could have held it taken as sound dropped.
#[cfg(windows)]
mod timeline {
    const FRAME_NS: u64 = 10_000_000;
    const LATE_NS: u64 = 60_000_000;
    const EARLY_NS: u64 = 10_000_000;

    pub struct Timeline {
        backlog_ns: u64,
        next: Option<u64>,
        last: Option<u64>,
        pub lost_ns: u64,
        pub in_order: bool,
    }

    impl Timeline {
        pub fn new(backlog_ns: u64) -> Timeline {
            Timeline {
                backlog_ns,
                next: None,
                last: None,
                lost_ns: 0,
                in_order: true,
            }
        }

        pub fn stamp(&mut self, arrived_ns: u64) {
            let measured = arrived_ns.saturating_sub(FRAME_NS);
            let at = match self.next {
                None => measured,
                Some(expected) if expected > measured + EARLY_NS => measured,
                Some(expected) if measured > expected + self.backlog_ns + LATE_NS => {
                    let at = measured - self.backlog_ns;
                    self.lost_ns += at - expected;
                    at
                }
                Some(expected) => expected,
            };
            if self.last.is_some_and(|last| at <= last) {
                self.in_order = false;
            }
            self.last = Some(at);
            self.next = Some(at + FRAME_NS);
        }
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("audioprobe runs on Windows");
}
