//! The pipeline with no platform under it: a screen in memory the test paints, captured the way a DXGI backend's CPU
//! path does (a thread of the platform's own reports damage and signals a wake; `grab` copies the damaged rows), an
//! encoder that writes stand-in NAL units saying what picture it was handed, and a viewer read straight off the hub.
//! Runs where there is neither X nor x264 (Windows), on CPU I420 frames and on native frames.

use cast_core::capture::{Capture, Damage, ScreenSource};
use cast_core::encoder::{Encoded, EncoderConfig, EncoderKind, Encoders, VideoEncoder};
use cast_core::frame::{Frame, FrameFormat, NativeFrame, Picture};
use cast_core::geometry::{Band, Rect, ResizeLimits};
use cast_core::header::{FLAG_KEY, FLAG_REFINE, KIND_VIDEO};
use cast_core::hub::{Client, Clip, Hub, Joining, Out, WantSize};
use cast_core::packed;
use cast_core::video::{self, VideoConfig};
use cast_core::wake::{Waitable, Wake};
use std::any::Any;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The screen the test paints: BGRX rows, and what changed since the capture last pumped.
struct Screen {
    w: u32,
    h: u32,
    px: Vec<u8>,
    dirty: Vec<(u32, u32, u32, u32)>,
    resized: bool,
}

impl Screen {
    /// Fills rows [y0, y1) with grey `v` and says so.
    fn paint(&mut self, y0: u32, y1: u32, v: u8) {
        let row = self.w as usize * 4;
        self.px[y0 as usize * row..y1 as usize * row].fill(v);
        self.dirty.push((0, y0, self.w, y1));
    }

    /// Draws `r` with the colour `of` each of its pixels and says so.
    fn draw(&mut self, r: Rect, of: impl Fn(u32, u32) -> [u8; 3]) {
        for y in r.y..r.y + r.h {
            for x in r.x..r.x + r.w {
                let at = ((y * self.w + x) * 4) as usize;
                self.px[at..at + 3].copy_from_slice(&of(x, y));
            }
        }
        self.dirty.push((r.x, r.y, r.x + r.w, r.y + r.h));
    }
}

/// A screen of `w`x`h` nothing has been painted on, for a pipeline of its own.
fn blank(w: u32, h: u32, native: bool) -> Shared {
    Shared {
        screen: Arc::new(Mutex::new(Screen {
            w,
            h,
            px: vec![0x20; (w * h * 4) as usize],
            dirty: Vec::new(),
            resized: false,
        })),
        wake: Arc::new(Wake::new().unwrap()),
        native,
    }
}

#[derive(Clone)]
struct Shared {
    screen: Arc<Mutex<Screen>>,
    /// Signalled whenever the screen changed: what the capture thread waits on (a DXGI thread's own wake).
    wake: Arc<Wake>,
    native: bool,
}

struct Source(Shared);

impl ScreenSource for Source {
    fn open(&mut self, crop: Option<Rect>) -> Result<Box<dyn Capture>, String> {
        assert!(crop.is_none());
        let s = self.0.screen.lock().unwrap();
        let (w, h) = (s.w, s.h);
        drop(s);
        Ok(Box::new(Memory {
            shared: self.0.clone(),
            w,
            h,
            frame: vec![0; (w * h * 4) as usize],
            damage: Damage::new(w, h),
            rebuild: false,
        }))
    }

    fn resize_limits(&self) -> Option<ResizeLimits> {
        Some(((32, 32), (256, 256)))
    }

    fn resize(&mut self, w: u32, h: u32) -> Result<(), String> {
        let mut s = self.0.screen.lock().unwrap();
        *s = Screen {
            w,
            h,
            px: vec![0x40; (w * h * 4) as usize],
            dirty: Vec::new(),
            resized: false,
        };
        Ok(())
    }
}

/// The capture: its own copy of the picture, brought up to date band by band.
struct Memory {
    shared: Shared,
    w: u32,
    h: u32,
    frame: Vec<u8>,
    damage: Damage,
    rebuild: bool,
}

/// A "GPU texture": the picture's bytes, filled by the capture and read by the encoder through downcasts.
struct Texture {
    w: u32,
    h: u32,
    bytes: Vec<u8>,
}

impl NativeFrame for Texture {
    fn width(&self) -> u32 {
        self.w
    }
    fn height(&self) -> u32 {
        self.h
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

impl Capture for Memory {
    fn area(&self) -> Rect {
        Rect {
            x: 0,
            y: 0,
            w: self.w,
            h: self.h,
        }
    }
    fn screen(&self) -> (u32, u32) {
        (self.w, self.h)
    }
    fn cropped(&self) -> bool {
        false
    }
    fn damage(&mut self) -> &mut Damage {
        &mut self.damage
    }
    fn waitable(&self) -> Option<Waitable<'_>> {
        Some(self.shared.wake.waitable())
    }
    fn pump(&mut self) -> Result<(), String> {
        self.shared.wake.drain();
        let mut s = self.shared.screen.lock().unwrap();
        if s.resized {
            self.rebuild = true;
        }
        for (x0, y0, x1, y1) in std::mem::take(&mut s.dirty) {
            self.damage.add(x0, y0, x1, y1);
        }
        Ok(())
    }
    fn needs_rebuild(&self) -> bool {
        self.rebuild
    }
    fn grab(&mut self, band: Band) -> Result<(), String> {
        let row = self.w as usize * 4;
        let s = self.shared.screen.lock().unwrap();
        let (a, b) = (band.y0 as usize * row, band.y1 as usize * row);
        if s.px.len() >= b {
            self.frame[a..b].copy_from_slice(&s.px[a..b]);
        }
        Ok(())
    }
    fn pixels(&self) -> Option<(&[u8], usize)> {
        Some((&self.frame, self.w as usize * 4))
    }
    fn formats(&self) -> &[FrameFormat] {
        if self.shared.native {
            &[FrameFormat::Native, FrameFormat::I420]
        } else {
            &[FrameFormat::I420, FrameFormat::Bgra]
        }
    }
    fn new_frame(&mut self, format: FrameFormat) -> Result<Frame, String> {
        match format {
            FrameFormat::Native => Ok(Frame::Native(Box::new(Texture {
                w: self.w,
                h: self.h,
                bytes: vec![0; self.frame.len()],
            }))),
            other => Frame::cpu(other, self.w as usize, self.h as usize).ok_or("no".into()),
        }
    }
    fn fill(
        &mut self,
        dst: &mut Frame,
        y0: usize,
        y1: usize,
        threads: usize,
    ) -> Result<(), String> {
        let Frame::Native(t) = dst else {
            let (px, stride) = (&self.frame, self.w as usize * 4);
            match dst {
                Frame::I420(buf) => {
                    cast_core::convert::convert_band(px, stride, buf, y0, y1, threads)
                }
                Frame::Bgra(buf) => buf.copy_rows(px, stride, y0, y1),
                Frame::Native(_) => unreachable!(),
            }
            return Ok(());
        };
        let t = t
            .as_any_mut()
            .downcast_mut::<Texture>()
            .ok_or("not my texture")?;
        let row = self.w as usize * 4;
        t.bytes[y0 * row..y1 * row].copy_from_slice(&self.frame[y0 * row..y1 * row]);
        Ok(())
    }
}

/// Writes an IDR (with SPS and PPS) or a delta slice, followed by the mean of the luma (or of the texture's bytes)
/// it was handed and what kind of frame it was. Says another still run would sharpen until it has had `sharp_runs`.
struct Stand {
    formats: &'static [FrameFormat],
    still_runs: Arc<AtomicU32>,
    sharp_runs: u32,
    /// How long it takes over a picture.
    takes: Duration,
}

impl VideoEncoder for Stand {
    fn name(&self) -> &'static str {
        "stand-in"
    }
    fn threaded(&self) -> bool {
        false
    }
    fn formats(&self) -> &'static [FrameFormat] {
        self.formats
    }
    fn set_rate(&mut self, _crf: f32, _max_kbps: u32) {}
    fn set_rate_buf(&mut self, _crf: f32, _max_kbps: u32, _buf_kbit: u32) {}
    fn set_rate_still(&mut self, _crf: f32, _max_kbps: u32, budget_kbit: u32) {
        assert!(budget_kbit > 0);
        self.still_runs.fetch_add(1, Ordering::Relaxed);
    }
    fn sharper(&self) -> bool {
        self.still_runs.load(Ordering::Relaxed) < self.sharp_runs
    }
    fn encode(
        &mut self,
        p: &Picture,
        _ts_ms: i64,
        force_idr: bool,
        _qp: Option<i32>,
        _mb_info: Option<&mut [u8]>,
        out: &mut Vec<u8>,
    ) -> Result<Encoded, String> {
        std::thread::sleep(self.takes);
        let (kind, mean) = match p {
            Picture::I420(planes) => (b'i', mean(planes.y)),
            Picture::Bgra { data, .. } => (b'b', mean(data)),
            Picture::Native(t) => {
                let t = t
                    .as_any()
                    .downcast_ref::<Texture>()
                    .ok_or("not a texture")?;
                (b'n', mean(&t.bytes))
            }
        };
        if force_idr {
            out.extend_from_slice(&self.headers());
            out.extend_from_slice(&[0, 0, 0, 1, 0x65]);
        } else {
            out.extend_from_slice(&[0, 0, 0, 1, 0x41]);
        }
        out.extend_from_slice(&[kind, mean]);
        Ok(Encoded {
            keyframe: force_idr,
            qp: None,
            crf_avg: 0.0,
        })
    }
    fn headers(&mut self) -> Vec<u8> {
        vec![0, 0, 0, 1, 0x67, 0x64, 0x00, 0x1f, 0, 0, 0, 1, 0x68, 0xee]
    }
}

fn mean(b: &[u8]) -> u8 {
    (b.iter().map(|&x| u64::from(x)).sum::<u64>() / b.len().max(1) as u64) as u8
}

struct StandKind {
    formats: &'static [FrameFormat],
    still_runs: Arc<AtomicU32>,
    sharp_runs: u32,
    takes: Duration,
}

impl StandKind {
    fn new(formats: &'static [FrameFormat]) -> Arc<StandKind> {
        Arc::new(StandKind {
            formats,
            still_runs: Arc::default(),
            sharp_runs: 0,
            takes: Duration::ZERO,
        })
    }
}

impl EncoderKind for StandKind {
    fn name(&self) -> &'static str {
        "stand-in"
    }
    fn hardware(&self) -> bool {
        true
    }
    fn open(&self, _cfg: &EncoderConfig) -> Result<Box<dyn VideoEncoder>, String> {
        Ok(Box::new(Stand {
            formats: self.formats,
            still_runs: self.still_runs.clone(),
            sharp_runs: self.sharp_runs,
            takes: self.takes,
        }))
    }
}

fn config(encoder: Encoders) -> VideoConfig {
    VideoConfig {
        crop: None,
        fps: 60,
        preset: "ultrafast".into(),
        threads: 1,
        convert_threads: 1,
        crf: 24.0,
        max_kbps: 8000,
        paintover_crf: 16.0,
        paintover_burst: 3,
        paintover_delay_ms: 150,
        min_kbps: 500,
        local_crf: 18.0,
        local_max_kbps: 200_000,
        local_fps: 60,
        lossless: false,
        lossless_delay: Duration::from_millis(100),
        coalesce: Duration::ZERO,
        stripes: 1,
        adaptive_threads: true,
        encoder,
    }
}

/// A video message's payload and flags, or a hello's size, as the viewer reads them.
#[derive(Debug, PartialEq)]
enum Seen {
    Video {
        key: bool,
        refine: bool,
        tail: Vec<u8>,
    },
    Hello {
        width: u32,
        height: u32,
    },
}

/// The next video message or hello for `c`, its frames acknowledged at once.
fn next(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Out>, c: &Client, hub: &Hub) -> Seen {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match rx.try_recv() {
            Ok(Out::Media(m)) if m.header.kind == KIND_VIDEO => {
                c.on_ack(m.header.id);
                hub.wake();
                let p = &m.payload;
                return Seen::Video {
                    key: m.header.flags & FLAG_KEY != 0,
                    refine: m.header.flags & FLAG_REFINE != 0,
                    tail: p[p.len() - 2..].to_vec(),
                };
            }
            Ok(Out::Hello(text)) => {
                let v: serde_json::Value = serde_json::from_str(&text).unwrap();
                return Seen::Hello {
                    width: v["width"].as_u64().unwrap() as u32,
                    height: v["height"].as_u64().unwrap() as u32,
                };
            }
            Ok(_) => {}
            Err(_) => {
                assert!(
                    Instant::now() < deadline,
                    "nothing from the pipeline within 10 s"
                );
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }
}

/// The next picture that is not a paint-over pass.
fn next_picture(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Out>, c: &Client, hub: &Hub) -> Seen {
    loop {
        match next(rx, c, hub) {
            Seen::Video { refine: true, .. } => {}
            seen => return seen,
        }
    }
}

fn run(native: bool, capture_native: bool) {
    let shared = Shared {
        screen: Arc::new(Mutex::new(Screen {
            w: 64,
            h: 48,
            px: vec![0x20; 64 * 48 * 4],
            dirty: Vec::new(),
            resized: false,
        })),
        wake: Arc::new(Wake::new().unwrap()),
        native: capture_native,
    };
    let formats: &'static [FrameFormat] = if native {
        &[FrameFormat::Native]
    } else {
        &[FrameFormat::I420]
    };
    let encoders = Encoders {
        primary: StandKind::new(formats),
        fallback: StandKind::new(&[FrameFormat::I420]),
    };
    let hub = Hub::new(1.0, None);
    video::spawn(
        config(encoders),
        hub.clone(),
        Box::new(Source(shared.clone())),
    )
    .unwrap();
    assert_eq!(
        hub.resize_limits.lock().map(|(_, max)| max),
        Some((256, 256))
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let c = hub.add_client(tx, Joining::default());
    c.video.store(true, Ordering::Relaxed);
    hub.wake();
    // The frames read are what the capture could fill of what the encoder takes.
    let kind = if native && capture_native { b'n' } else { b'i' };
    // What the encoder saw of a grey screen: the bytes themselves on a texture, else BT.601 luma (16 + v * 219 / 255,
    // which libyuv's SIMD rows and the portable ones round each their own way: a step either side).
    let grey = |bgrx: u8| -> u8 {
        if kind == b'n' {
            bgrx
        } else {
            ((u32::from(bgrx) * 220 + 0x1080) >> 8) as u8
        }
    };
    let close = |seen: Seen, key: bool, bgrx: u8| match seen {
        Seen::Video {
            key: k,
            refine: false,
            tail,
        } if k == key && tail[0] == kind && tail[1].abs_diff(grey(bgrx)) <= 1 => {}
        other => panic!(
            "expected a {} of grey {bgrx:#x} on {}, got {other:?}",
            if key { "keyframe" } else { "delta" },
            kind as char
        ),
    };
    // The first picture is a keyframe of the whole screen.
    close(next_picture(&mut rx, &c, &hub), true, 0x20);
    assert_eq!(*hub.encoder.lock(), "stand-in");
    assert_eq!(hub.codec.lock().as_str(), "avc1.64001f");
    // Paint the whole screen: the next picture is a delta of the new content.
    shared.screen.lock().unwrap().paint(0, 48, 0xa0);
    shared.wake.signal();
    close(next_picture(&mut rx, &c, &hub), false, 0xa0);
    // A screenshot is the picture as captured, and /wait has seen the change.
    let (shot_tx, shot_rx) = tokio::sync::oneshot::channel();
    hub.snapshots.lock().push(shot_tx);
    hub.wake();
    let shot = shot_rx.blocking_recv().unwrap();
    assert_eq!((shot.width, shot.height), (64, 48));
    assert!(shot.bgrx.iter().all(|&b| b == 0xa0));
    assert!(
        shot.seq >= 2,
        "the paint reached /wait's activity ({})",
        shot.seq
    );
    // The viewer's box asks for another size: the screen is resized between captures, and the viewer hears the new
    // geometry before a keyframe of it.
    hub.on_resize(
        &c,
        WantSize {
            width: 100,
            height: 60,
            scale: 1.0,
        },
    );
    loop {
        match next(&mut rx, &c, &hub) {
            Seen::Hello { width, height } => {
                assert_eq!((width, height), (100, 60));
                break;
            }
            Seen::Video { .. } => {}
        }
    }
    close(next_picture(&mut rx, &c, &hub), true, 0x40);
    assert_eq!(hub.width.load(Ordering::Relaxed), 100);
}

#[test]
fn a_painted_screen_streams_through_the_pipeline_on_cpu_frames() {
    run(false, false);
}

#[test]
fn a_native_capture_and_encoder_meet_on_native_frames() {
    run(true, true);
}

#[test]
fn an_encoder_of_native_frames_alone_falls_back_where_the_capture_makes_none() {
    run(true, false);
}

/// Every video message for `c` within `wait`, as (keyframe, paint-over) pairs, its frames acknowledged at once.
fn within(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<Out>,
    c: &Client,
    hub: &Hub,
    wait: Duration,
) -> Vec<(bool, bool)> {
    let (until, mut seen) = (Instant::now() + wait, Vec::new());
    while Instant::now() < until {
        match rx.try_recv() {
            Ok(Out::Media(m)) if m.header.kind == KIND_VIDEO => {
                c.on_ack(m.header.id);
                hub.wake();
                seen.push((
                    m.header.flags & FLAG_KEY != 0,
                    m.header.flags & FLAG_REFINE != 0,
                ));
            }
            Ok(_) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(2)),
        }
    }
    seen
}

#[test]
fn a_still_screen_is_painted_over_after_every_keyframe_and_topped_off_while_the_encoder_can_sharpen()
 {
    let shared = Shared {
        screen: Arc::new(Mutex::new(Screen {
            w: 64,
            h: 48,
            px: vec![0x20; 64 * 48 * 4],
            dirty: Vec::new(),
            resized: false,
        })),
        wake: Arc::new(Wake::new().unwrap()),
        native: false,
    };
    // An encoder whose first still run leaves more to sharpen, and whose second does not.
    let kind = Arc::new(StandKind {
        formats: &[FrameFormat::I420],
        still_runs: Arc::default(),
        sharp_runs: 2,
        takes: Duration::ZERO,
    });
    let encoders = Encoders {
        primary: kind.clone(),
        fallback: kind.clone(),
    };
    let hub = Hub::new(1.0, None);
    video::spawn(config(encoders), hub.clone(), Box::new(Source(shared))).unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let c = hub.add_client(tx, Joining::default());
    c.video.store(true, Ordering::Relaxed);
    hub.wake();
    // The first keyframe, its burst of three paint-over passes, and a second later a top-off burst: then nothing, the
    // encoder having said the top-off left nothing to sharpen.
    let key = (true, false);
    let pass = (false, true);
    assert_eq!(
        within(&mut rx, &c, &hub, Duration::from_millis(700)),
        [key, pass, pass, pass]
    );
    assert_eq!(kind.still_runs.load(Ordering::Relaxed), 1);
    assert_eq!(
        within(&mut rx, &c, &hub, Duration::from_millis(1000)),
        [pass, pass, pass]
    );
    assert_eq!(kind.still_runs.load(Ordering::Relaxed), 2);
    assert_eq!(within(&mut rx, &c, &hub, Duration::from_millis(1500)), []);
    // A keyframe the viewer asks for while the screen stays still (a decoder that lost a picture) is squeezed into the
    // rate as the first was, and painted over the same.
    c.needs_keyframe.store(true, Ordering::Relaxed);
    hub.wake();
    assert_eq!(
        within(&mut rx, &c, &hub, Duration::from_millis(700)),
        [key, pass, pass, pass]
    );
}

#[test]
fn an_encoder_slower_than_the_screen_is_handed_the_picture_of_the_moment_it_comes_free() {
    let takes = Duration::from_millis(60);
    let shared = blank(64, 48, true);
    let kind = Arc::new(StandKind {
        formats: &[FrameFormat::Native],
        still_runs: Arc::default(),
        sharp_runs: 0,
        takes,
    });
    let encoders = Encoders {
        primary: kind.clone(),
        fallback: kind,
    };
    let hub = Hub::new(1.0, None);
    let video = video::spawn(
        config(encoders),
        hub.clone(),
        Box::new(Source(shared.clone())),
    )
    .unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let c = hub.add_client(tx, Joining::default());
    c.video.store(true, Ordering::Relaxed);
    hub.wake();
    // The screen says what time it is, in steps of 4 ms as a shade of grey, and so does the picture made of it.
    let t0 = Instant::now();
    let shade = |t0: Instant| (t0.elapsed().as_millis() / 4) as u8;
    let mut ages = Vec::new();
    while ages.len() < 20 {
        assert!(t0.elapsed() < Duration::from_secs(10), "{ages:?}");
        shared.screen.lock().unwrap().paint(0, 48, shade(t0));
        shared.wake.signal();
        while let Ok(out) = rx.try_recv() {
            if let Out::Media(m) = out {
                c.on_ack(m.header.id);
                hub.wake();
                let shown = m.payload[m.payload.len() - 1];
                ages.push(f64::from(shade(t0).wrapping_sub(shown)) * 4.0);
            }
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    video.stop();
    // The first pictures teach it how long one takes. One encode old, then: taken when the last came out of the encoder
    // it was two.
    let mut settled = ages[5..].to_vec();
    settled.sort_by(f64::total_cmp);
    let (median, encode) = (settled[settled.len() / 2], takes.as_secs_f64() * 1000.0);
    assert!(
        median < encode * 1.6,
        "pictures {median} ms old of an encoder taking {encode} ms: {ages:?}"
    );
}

/// What a viewer across a network has on its canvas: video's drawing as a colour no screen here has, and the exact tiles.
struct Canvas {
    w: u32,
    px: Vec<[u8; 3]>,
    /// The tiles drawn since last asked.
    tiles: Vec<Rect>,
}

const VIDEO: [u8; 3] = [1, 2, 3];

impl Canvas {
    /// Draws what comes for `c` until `done` says so, answering each message as the viewer does.
    fn until(
        &mut self,
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<Out>,
        c: &Client,
        hub: &Hub,
        mut done: impl FnMut(&Canvas) -> bool,
    ) -> Duration {
        let from = Instant::now();
        while !done(self) {
            assert!(from.elapsed() < Duration::from_secs(10), "not in 10 s");
            match rx.try_recv() {
                Ok(Out::Clipped(m, Clip::Several(rects))) => {
                    for r in rects.iter() {
                        self.fill(*r, |_, _| VIDEO);
                    }
                    c.on_ack(m.header.id);
                    hub.wake();
                }
                Ok(Out::Packed(copy, after)) => {
                    for (rect, png) in packed::read_payload(&copy.tiles) {
                        let mut reader = png::Decoder::new(std::io::Cursor::new(png))
                            .read_info()
                            .unwrap();
                        let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
                        let info = reader.next_frame(&mut rgb).unwrap();
                        assert_eq!((info.width, info.height), (rect.w, rect.h));
                        self.fill(rect, |x, y| {
                            let at = (((y - rect.y) * rect.w + x - rect.x) * 3) as usize;
                            [rgb[at + 2], rgb[at + 1], rgb[at]]
                        });
                        self.tiles.push(rect);
                    }
                    c.copies
                        .lock()
                        .copied(after, 0.0, c.rtt_ms(), Instant::now());
                    hub.wake();
                }
                // On a track the browser draws every frame whole, by itself, under the tiles; what is `VIDEO` here is
                // where none lies.
                Ok(Out::Media(_)) if c.on_track().is_some() => {}
                Ok(Out::Uncovered(gone)) => {
                    assert!(c.on_track().is_some(), "not for this viewer");
                    for r in gone.rects {
                        self.fill(r, |_, _| VIDEO);
                    }
                }
                Ok(Out::Media(_) | Out::Lossless(..)) => panic!("not for this viewer"),
                Ok(_) => {}
                Err(_) => std::thread::sleep(Duration::from_millis(1)),
            }
        }
        from.elapsed()
    }

    fn fill(&mut self, r: Rect, of: impl Fn(u32, u32) -> [u8; 3]) {
        for y in r.y..r.y + r.h {
            for x in r.x..r.x + r.w {
                self.px[(y * self.w + x) as usize] = of(x, y);
            }
        }
    }

    /// How many pixels of `r` are not the screen's.
    fn wrong(&self, shared: &Shared, r: Rect) -> usize {
        let s = shared.screen.lock().unwrap();
        (r.y..r.y + r.h)
            .flat_map(|y| (r.x..r.x + r.w).map(move |x| (y * self.w + x) as usize))
            .filter(|&i| self.px[i] != s.px[i * 4..i * 4 + 3])
            .count()
    }
}

#[test]
fn a_viewer_across_a_network_gets_what_is_still_exact_tile_by_tile() {
    let (w, h) = (640, 256);
    let shared = blank(w, h, false);
    let whole = Rect { x: 0, y: 0, w, h };
    // Stripes, as text is to PNG.
    let text = |x: u32, y: u32| [(x / 3 % 2 * 200) as u8, (y / 5 % 2 * 90) as u8, 40];
    shared.screen.lock().unwrap().draw(whole, text);
    let encoders = Encoders {
        primary: StandKind::new(&[FrameFormat::I420]),
        fallback: StandKind::new(&[FrameFormat::I420]),
    };
    let hub = Hub::new(1.0, None);
    let mut cfg = config(encoders);
    cfg.lossless = true;
    let video = video::spawn(cfg, hub.clone(), Box::new(Source(shared.clone()))).unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let c = hub.add_client(
        tx,
        Joining {
            lossless: true,
            packed: true,
            ..Joining::default()
        },
    );
    c.video.store(true, Ordering::Relaxed);
    hub.wake();
    let mut canvas = Canvas {
        w,
        px: vec![[0; 3]; (w * h) as usize],
        tiles: Vec::new(),
    };
    // The whole picture is exact once it has been still.
    canvas.until(&mut rx, &c, &hub, |v| v.wrong(&shared, whole) == 0);
    assert!(!c.exact.lock().wants_copy());

    // A letter: exact at once, the tile around it alone, and no sharpening pass sent after it.
    canvas.tiles.clear();
    let passes = hub.stats.paintovers.load(Ordering::Relaxed);
    let letter = Rect {
        x: 100,
        y: 50,
        w: 9,
        h: 12,
    };
    shared
        .screen
        .lock()
        .unwrap()
        .draw(letter, |x, _| [0, 0, (x * 20) as u8]);
    shared.wake.signal();
    let took = canvas.until(&mut rx, &c, &hub, |v| v.wrong(&shared, whole) == 0);
    assert!(
        took < packed::STILL,
        "a letter took {took:?} to become exact"
    );
    let around = Rect {
        x: 96,
        y: 48,
        w: 16,
        h: 16,
    };
    assert_eq!(canvas.tiles, [around]);
    let end = Instant::now() + Duration::from_millis(300);
    canvas.until(&mut rx, &c, &hub, |_| Instant::now() > end);
    assert_eq!(hub.stats.paintovers.load(Ordering::Relaxed), passes);

    // A new page, and a key pressed just before its copies are due: they leave the link to the key's answer first.
    shared
        .screen
        .lock()
        .unwrap()
        .draw(whole, |x, y| text(x + 2, y));
    shared.wake.signal();
    let end = Instant::now() + packed::STILL - Duration::from_millis(10);
    canvas.until(&mut rx, &c, &hub, |_| Instant::now() > end);
    canvas.tiles.clear();
    hub.note_press();
    let waited = canvas.until(&mut rx, &c, &hub, |v| !v.tiles.is_empty());
    assert!(
        waited >= packed::CLEAR - Duration::from_millis(2),
        "copies came {waited:?} after a key"
    );
    canvas.until(&mut rx, &c, &hub, |v| v.wrong(&shared, whole) == 0);

    // A spinner that never stops, a new page beside it with a photograph on it. The page becomes exact all the same,
    // the photograph stays video's, and the spinner is not copied at every turn.
    canvas.tiles.clear();
    let spinner = Rect {
        x: 592,
        y: 208,
        w: 48,
        h: 48,
    };
    let photo = Rect {
        x: 0,
        y: 64,
        w: 256,
        h: 64,
    };
    let page = Rect {
        x: 256,
        y: 0,
        w: 320,
        h: 256,
    };
    let noise = |x: u32, y: u32| {
        let v = (x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503).rotate_left(13))
            .wrapping_mul(2_246_822_519);
        [(v >> 8) as u8, (v >> 16) as u8, (v >> 24) as u8]
    };
    {
        let mut s = shared.screen.lock().unwrap();
        s.draw(page, |x, y| text(x + 1, y + 2));
        s.draw(photo, noise);
    }
    shared.wake.signal();
    let mut turn = 0u32;
    canvas.until(&mut rx, &c, &hub, |v| {
        turn += 1;
        if turn.is_multiple_of(16) {
            let shade = turn;
            shared
                .screen
                .lock()
                .unwrap()
                .draw(spinner, |x, y| [(x + shade) as u8, y as u8, 7]);
            shared.wake.signal();
        }
        v.wrong(&shared, page) == 0 && hub.stats.photo_tiles.load(Ordering::Relaxed) > 0
    });
    let spun = canvas
        .tiles
        .iter()
        .filter(|t| cast_core::exact::overlaps(**t, spinner))
        .count();
    assert!(spun <= 1 + usize::from(packed::HOT), "{spun} copies of it");
    assert_eq!(canvas.wrong(&shared, photo), 256 * 64);
    video.stop();
}

#[test]
fn a_viewer_on_a_video_track_gets_exact_tiles_to_lay_over_it() {
    let (w, h) = (640, 256);
    let shared = blank(w, h, false);
    let whole = Rect { x: 0, y: 0, w, h };
    let text = |x: u32, y: u32| [(x / 3 % 2 * 200) as u8, (y / 5 % 2 * 90) as u8, 40];
    shared.screen.lock().unwrap().draw(whole, text);
    let encoders = Encoders {
        primary: StandKind::new(&[FrameFormat::I420]),
        fallback: StandKind::new(&[FrameFormat::I420]),
    };
    let hub = Hub::new(1.0, None);
    let mut cfg = config(encoders);
    cfg.lossless = true;
    let video = video::spawn(cfg, hub.clone(), Box::new(Source(shared.clone()))).unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let c = hub.add_client(
        tx,
        Joining {
            lossless: true,
            packed: true,
            ..Joining::default()
        },
    );
    *c.track.lock() = Some(Arc::default());
    c.video.store(true, Ordering::Relaxed);
    hub.wake();
    let mut canvas = Canvas {
        w,
        px: vec![[0; 3]; (w * h) as usize],
        tiles: Vec::new(),
    };
    canvas.until(&mut rx, &c, &hub, |v| v.wrong(&shared, whole) == 0);

    // A letter: its block alone is the video's again until its own tile comes.
    canvas.tiles.clear();
    let letter = Rect {
        x: 100,
        y: 50,
        w: 9,
        h: 12,
    };
    shared
        .screen
        .lock()
        .unwrap()
        .draw(letter, |x, _| [0, 0, (x * 20) as u8]);
    shared.wake.signal();
    let block = Rect {
        x: 96,
        y: 48,
        w: 16,
        h: 16,
    };
    canvas.until(&mut rx, &c, &hub, |v| v.px.contains(&VIDEO));
    assert_eq!(canvas.px.iter().filter(|&&p| p == VIDEO).count(), 16 * 16);
    assert_eq!(canvas.wrong(&shared, block), 16 * 16);
    canvas.until(&mut rx, &c, &hub, |v| v.wrong(&shared, whole) == 0);
    assert_eq!(canvas.tiles, [block]);

    // A decoder that lost the stream asks for a keyframe: no tile is left over what follows, and all come again.
    c.restart_video();
    hub.wake();
    canvas.until(&mut rx, &c, &hub, |v| v.px.iter().all(|&p| p == VIDEO));
    canvas.until(&mut rx, &c, &hub, |v| v.wrong(&shared, whole) == 0);
    video.stop();
}

/// What waits in `rx` for a viewer whose socket takes nothing, as keyframe or not, one per video message.
fn waiting(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Out>) -> Vec<bool> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|m| match m {
            Out::Media(m) if m.header.kind == KIND_VIDEO => Some(m.header.flags & FLAG_KEY != 0),
            _ => None,
        })
        .collect()
}

#[test]
fn a_viewer_whose_socket_stopped_taking_is_sent_nothing_more_until_it_has_taken_what_waits() {
    let shared = blank(64, 48, false);
    let encoders = Encoders {
        primary: StandKind::new(&[FrameFormat::I420]),
        fallback: StandKind::new(&[FrameFormat::I420]),
    };
    let hub = Hub::new(1.0, None);
    video::spawn(
        config(encoders),
        hub.clone(),
        Box::new(Source(shared.clone())),
    )
    .unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let c = hub.add_client(tx, Joining::default());
    c.video.store(true, Ordering::Relaxed);
    c.audio.store(true, Ordering::Relaxed);
    hub.wake();
    // The screen keeps changing under a viewer that acknowledges nothing and takes nothing, until well past the four
    // seconds its silence is waited out.
    let mut grey = 0;
    let mut paint = |until: Instant| {
        while Instant::now() < until {
            grey = if grey == 0x80 { 0x90 } else { 0x80 };
            shared.screen.lock().unwrap().paint(0, 48, grey);
            shared.wake.signal();
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    paint(Instant::now() + Duration::from_millis(5500));
    assert!(c.is_stuck());
    assert!(hub.video_clients().is_empty());
    let sent = waiting(&mut rx);
    assert_eq!(c.queued(), sent.len());
    // The keyframe it began with, what followed until it was seen to be behind, and no second one behind those.
    assert!(sent[0] && sent[1..].iter().all(|key| !key), "{sent:?}");
    // Its socket takes them: only the last one starts it over, from a keyframe, and the stream goes on.
    for left in (0..sent.len()).rev() {
        assert_eq!(c.taken(), left == 0);
    }
    hub.wake();
    paint(Instant::now() + Duration::from_millis(100));
    let after = waiting(&mut rx);
    assert!(after.first().is_some_and(|key| *key), "{after:?}");
    // Sound skips it while a second of it waits.
    assert!(c.takes_sound());
    for _ in after.len()..100 {
        let sound = cast_core::hub::Media {
            header: cast_core::header::Header::default(),
            captured: Instant::now(),
            payload: bytes::Bytes::new(),
        };
        c.send(Out::Media(Arc::new(sound)));
    }
    assert!(!c.takes_sound());
    // So does an exact copy packed for a network, which castd holds as long.
    let waits = c.queued();
    let copy = cast_core::hub::Packed {
        captured: Instant::now(),
        tiles: Vec::new(),
    };
    c.send(Out::Packed(copy, 0));
    assert_eq!(c.queued(), waits + 1);
    hub.stop();
}
