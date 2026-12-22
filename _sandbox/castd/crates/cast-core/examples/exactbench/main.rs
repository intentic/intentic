//! exactbench: how long a screen that changed takes to be exact in a real browser across a network, and what the exact
//! copies cost the frames beside them; and how long a key takes from the page's sending it to its letter on the canvas.
//! cast-core serves screenshots as a screen, and a letter where the pointer is for each key; the editor's own decode worker
//! (bundled) draws the stream; and the page reads its canvas back and compares it, pixel by pixel, with what the server
//! says is on the screen. The page's side is the editor's own model of a picture (`mediaPicture`), so `?track=1` measures
//! a connected computer's screen as the editor shows one: the browser's `<video>`, and the exact tiles over it. The media
//! socket goes through a link of this binary's own (`--rtt`, `--kbps`: a delay each way
//! and a bottleneck downstream), so it runs wherever a browser does, with no network namespaces; a
//! track goes past it, over this computer's own loopback.
//!
//! `exactbench --listen 127.0.0.1:47820 --worker decodeWorker.js --picture mediaPicture.js --size 2560x1600 --pages a.bgrx,b.bgrx
//!  [--rtt 50] [--kbps 20000] [--max-kbps 30000] [--app-ms 8]`, then open `http://127.0.0.1:47820/` (`?packed=0`: as a viewer that
//! does not ask for exact copies). A page is raw BGRX rows, `--size` of them. The report is the page's `document.title`
//! ("done") and `window.report`, and is printed here.
//!
//! The two scripts, from `_editor/web/src/models/browsers/media`: `esbuild worker/decodeWorker.ts --bundle --format=esm
//! --outfile=decodeWorker.js` and `esbuild mediaPicture.ts --bundle --format=esm --conditions=@intentic/src
//! '--define:import.meta.env={"BASE_URL":"/"}' --outfile=mediaPicture.js`.

use axum::Router;
use axum::extract::{Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use cast_core::capture::{Capture, Damage, ScreenSource};
use cast_core::encoder::{EncoderKind, Encoders};
use cast_core::geometry::{Band, Rect};
use cast_core::hub::Hub;
use cast_core::input::{self, InputEvent, InputSink};
use cast_core::server::{App, router};
use cast_core::video::{self, VideoConfig};
use cast_core::wake::{Waitable, Wake};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SESSION: &str = "exact";
const PAGE: &str = include_str!("page.html");

/// The screen the page asks for: BGRX rows, and what changed since the capture last looked.
struct Screen {
    w: u32,
    h: u32,
    px: Vec<u8>,
    dirty: Vec<Rect>,
}

#[derive(Clone)]
struct Shared {
    screen: Arc<Mutex<Screen>>,
    wake: Arc<Wake>,
}

struct Source(Shared);

impl ScreenSource for Source {
    fn open(&mut self, _crop: Option<Rect>) -> Result<Box<dyn Capture>, String> {
        let s = self.0.screen.lock().unwrap();
        let (w, h) = (s.w, s.h);
        let frame = s.px.clone();
        drop(s);
        Ok(Box::new(Memory {
            shared: self.0.clone(),
            w,
            h,
            frame,
            damage: Damage::new(w, h),
        }))
    }
}

struct Memory {
    shared: Shared,
    w: u32,
    h: u32,
    frame: Vec<u8>,
    damage: Damage,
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
        for r in std::mem::take(&mut self.shared.screen.lock().unwrap().dirty) {
            self.damage.add(r.x, r.y, r.x + r.w, r.y + r.h);
        }
        Ok(())
    }
    fn needs_rebuild(&self) -> bool {
        false
    }
    fn grab(&mut self, band: Band) -> Result<(), String> {
        let row = self.w as usize * 4;
        let (a, b) = (band.y0 as usize * row, band.y1 as usize * row);
        self.frame[a..b].copy_from_slice(&self.shared.screen.lock().unwrap().px[a..b]);
        Ok(())
    }
    fn pixels(&self) -> Option<(&[u8], usize)> {
        Some((&self.frame, self.w as usize * 4))
    }
}

#[derive(Clone)]
struct Bench {
    shared: Shared,
    pages: Arc<Vec<Vec<u8>>>,
    hub: Arc<Hub>,
    config: serde_json::Value,
    worker: Arc<Vec<u8>>,
    picture: Arc<Vec<u8>>,
}

fn args() -> HashMap<String, String> {
    let v: Vec<String> = std::env::args().skip(1).collect();
    v.chunks(2)
        .filter_map(|p| Some((p[0].strip_prefix("--")?.to_string(), p.get(1)?.clone())))
        .collect()
}

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() {
    if let Err(e) = run(args()).await {
        eprintln!("exactbench: {e}");
        std::process::exit(1);
    }
}

async fn run(a: HashMap<String, String>) -> Result<(), String> {
    let num = |k: &str, d: f64| a.get(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
    let read = |p: &str| std::fs::read(p).map_err(|e| format!("{p}: {e}"));
    let listen: SocketAddr = a
        .get("listen")
        .ok_or("--listen IP:PORT")?
        .parse()
        .map_err(|e| format!("--listen: {e}"))?;
    let (w, h) = a
        .get("size")
        .and_then(|s| s.split_once('x'))
        .and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?)))
        .ok_or("--size WxH")?;
    let pages = a
        .get("pages")
        .ok_or("--pages A,B")?
        .split(',')
        .map(read)
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(p) = pages.iter().find(|p| p.len() != (w * h * 4) as usize) {
        return Err(format!("a page of {} bytes is not {w}x{h}", p.len()));
    }
    let worker = read(a.get("worker").ok_or("--worker decodeWorker.js")?)?;
    let picture = read(a.get("picture").ok_or("--picture mediaPicture.js")?)?;

    let shared = Shared {
        screen: Arc::new(Mutex::new(Screen {
            w,
            h,
            px: pages[0].clone(),
            dirty: Vec::new(),
        })),
        wake: Arc::new(Wake::new().map_err(|e| e.to_string())?),
    };
    let hub = Hub::new(1.0, None);
    *hub.input.lock() = Some(input::spawn(Editor {
        shared: shared.clone(),
        pointer: (0, 0),
        takes: Duration::from_secs_f64(num("app-ms", 8.0) / 1000.0),
    })?);
    let key = b"exactbench-key".to_vec();
    let token = cast_core::token::sign(
        &key,
        &cast_core::token::Claims {
            s: SESSION.into(),
            exp: cast_core::token::now_ms() + 3_600_000,
            ro: false,
            iat: 0,
        },
    );
    let kind: Arc<dyn EncoderKind> = Arc::new(cast_core::openh264::OpenH264);
    let cores = std::thread::available_parallelism().map_or(2, |n| n.get()) as u32;
    // remoted's settings (`base_video`).
    let cfg = VideoConfig {
        crop: None,
        fps: 60,
        preset: "ultrafast".into(),
        threads: (cores / 4).clamp(1, 4),
        convert_threads: (cores as usize / 2).clamp(1, 4),
        crf: 24.0,
        max_kbps: num("max-kbps", 30_000.0) as u32,
        paintover_crf: 16.0,
        paintover_burst: 3,
        paintover_delay_ms: 150,
        min_kbps: 500,
        local_crf: 18.0,
        local_max_kbps: 200_000,
        local_fps: 60,
        lossless: true,
        lossless_delay: Duration::from_millis(100),
        coalesce: Duration::ZERO,
        stripes: 1,
        adaptive_threads: true,
        encoder: Encoders {
            primary: kind.clone(),
            fallback: kind,
        },
    };
    let peers = SocketAddr::new(listen.ip(), 0);
    cast_core::rtc::start(peers, vec![peers])
        .await
        .map_err(|e| format!("peers on {peers}: {e}"))?;
    video::spawn(cfg, hub.clone(), Box::new(Source(shared.clone())))?;
    let app = App {
        hub: hub.clone(),
        key: Arc::new(key),
        session: Arc::new(SESSION.into()),
        recorder: cast_core::record::Recorder::new(hub.clone(), Duration::from_secs(5), None),
    };
    let far = SocketAddr::new(listen.ip(), listen.port() + 1);
    let bench = Bench {
        shared,
        pages: Arc::new(pages),
        hub,
        config: serde_json::json!({
            "width": w, "height": h, "rtt": num("rtt", 50.0), "kbps": num("kbps", 20_000.0),
            "base": format!("http://{far}"), "token": token,
            "path": format!("{}/{SESSION}", browser_wire::BROWSER_MEDIA_PATH),
        }),
        worker: Arc::new(worker),
        picture: Arc::new(picture),
    };
    let routes = router(app).merge(
        Router::new()
            .route(
                "/",
                get(async || ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], PAGE)),
            )
            .route(
                "/config",
                get(async |State(b): State<Bench>| json(b.config)),
            )
            .route(
                "/worker.js",
                get(async |State(b): State<Bench>| script(&b.worker)),
            )
            .route(
                "/picture.js",
                get(async |State(b): State<Bench>| script(&b.picture)),
            )
            .route("/truth", get(truth))
            .route("/act", post(act))
            .route("/counts", get(counts))
            .route("/result", post(async |body: String| println!("{body}")))
            .with_state(bench),
    );
    let link = Link {
        way: Duration::from_secs_f64(num("rtt", 50.0) / 2000.0),
        kbps: num("kbps", 20_000.0),
    };
    let near = tokio::net::TcpListener::bind(far)
        .await
        .map_err(|e| format!("{far}: {e}"))?;
    tokio::spawn(async move {
        while let Ok((viewer, _)) = near.accept().await {
            let Ok(server) = tokio::net::TcpStream::connect(listen).await else {
                continue;
            };
            if let Err(e) = link.join(viewer, server) {
                eprintln!("the link: {e}");
            }
        }
    });
    let listener = tokio::net::TcpListener::bind(listen)
        .await
        .map_err(|e| format!("--listen {listen}: {e}"))?;
    println!("READY http://{listen}/");
    axum::serve(listener, routes)
        .await
        .map_err(|e| e.to_string())
}

/// A link with a delay each way and, downstream, a bottleneck whose buffer holds 200 ms. Of threads: tokio's timers wake
/// a Windows task up to 16 ms late, which a viewer would read as the link's own queue.
#[derive(Clone, Copy)]
struct Link {
    way: Duration,
    kbps: f64,
}

impl Link {
    fn join(
        self,
        viewer: tokio::net::TcpStream,
        server: tokio::net::TcpStream,
    ) -> std::io::Result<()> {
        let blocking = |s: tokio::net::TcpStream| {
            let s = s.into_std()?;
            s.set_nonblocking(false)?;
            s.set_nodelay(true)?;
            Ok::<_, std::io::Error>((s.try_clone()?, s))
        };
        let ((from_viewer, to_viewer), (from_server, to_server)) =
            (blocking(viewer)?, blocking(server)?);
        self.carry(from_server, to_viewer, self.kbps);
        self.carry(from_viewer, to_server, 0.0);
        Ok(())
    }

    fn carry(self, mut from: std::net::TcpStream, mut to: std::net::TcpStream, kbps: f64) {
        let (tx, rx) = std::sync::mpsc::channel::<(Instant, Vec<u8>)>();
        std::thread::spawn(move || {
            let mut free = Instant::now();
            // About two packets, so the bottleneck interleaves nothing coarser than a real one.
            let mut buf = vec![0; 3000];
            while let Ok(n @ 1..) = from.read(&mut buf) {
                let now = Instant::now();
                free = free.max(now);
                if kbps > 0.0 {
                    free += Duration::from_secs_f64(n as f64 * 8.0 / kbps / 1000.0);
                }
                if tx.send((free + self.way, buf[..n].to_vec())).is_err() {
                    return;
                }
                std::thread::sleep((free - now).saturating_sub(Duration::from_millis(200)));
            }
        });
        std::thread::spawn(move || {
            while let Ok((at, bytes)) = rx.recv() {
                std::thread::sleep(at.saturating_duration_since(Instant::now()));
                if to.write_all(&bytes).is_err() {
                    return;
                }
            }
        });
    }
}

fn json(value: serde_json::Value) -> Response {
    let kind = [(header::CONTENT_TYPE, "application/json")];
    (kind, value.to_string()).into_response()
}

fn script(source: &[u8]) -> Response {
    let js = [(header::CONTENT_TYPE, "text/javascript")];
    (js, source.to_vec()).into_response()
}

/// The screen as it is, RGBA.
async fn truth(State(b): State<Bench>) -> Response {
    let s = b.shared.screen.lock().unwrap();
    s.px.as_chunks::<4>()
        .0
        .iter()
        .flat_map(|p| [p[2], p[1], p[0], 255])
        .collect::<Vec<u8>>()
        .into_response()
}

async fn counts(State(b): State<Bench>) -> Response {
    use std::sync::atomic::Ordering::Relaxed;
    let s = &b.hub.stats;
    json(serde_json::json!({
        "videoBytes": s.bytes.load(Relaxed),
        "packed": s.packed.load(Relaxed),
        "packedBytes": s.packed_bytes.load(Relaxed),
        "packUs": s.pack_us.load(Relaxed),
        "photoTiles": s.photo_tiles.load(Relaxed),
        "paintovers": s.paintovers.load(Relaxed),
        "copied": b.hub.video_clients().iter().all(|c| {
            !c.exact.lock().wants_copy() && !c.copies.lock().busy()
        }),
    }))
}

/// `?page=N`: another page takes the whole screen. Answers the wall-clock millisecond it was painted at.
async fn act(State(b): State<Bench>, Query(q): Query<HashMap<String, u32>>) -> Response {
    {
        let mut s = b.shared.screen.lock().unwrap();
        let page = q.get("page").copied().unwrap_or(0) as usize;
        s.px = b.pages[page % b.pages.len()].clone();
        let whole = Rect {
            x: 0,
            y: 0,
            w: s.w,
            h: s.h,
        };
        s.dirty.push(whole);
    }
    b.shared.wake.signal();
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    json(serde_json::json!({ "at": at }))
}

/// The program on the screen: a key pressed draws a letter's worth of red at the pointer, `takes` after it came.
struct Editor {
    shared: Shared,
    pointer: (u32, u32),
    takes: Duration,
}

impl InputSink for Editor {
    fn types_key(_key: &str, _code: Option<&str>) -> bool {
        true
    }

    fn handle(&mut self, ev: InputEvent) {
        match ev {
            InputEvent::Mouse { x, y, .. } => self.pointer = (x.max(0) as u32, y.max(0) as u32),
            InputEvent::Key { .. } => {
                std::thread::sleep(self.takes);
                let mut s = self.shared.screen.lock().unwrap();
                let (w, h) = (s.w, s.h);
                let r = Rect {
                    x: self.pointer.0.min(w - 9),
                    y: self.pointer.1.min(h - 15),
                    w: 9,
                    h: 15,
                };
                for y in r.y..r.y + r.h {
                    for x in r.x..r.x + r.w {
                        let i = ((y * w + x) * 4) as usize;
                        // A stroke, a counter and the paper around them (page.html draws the same to compare with).
                        let ink = ((x - r.x) / 2).is_multiple_of(2) && (y - r.y) % 7 != 3;
                        let bgr = if ink { &[40, 30, 220] } else { &[250; 3] };
                        s.px[i..i + 3].copy_from_slice(bgr);
                    }
                }
                s.dirty.push(r);
                drop(s);
                self.shared.wake.signal();
            }
            _ => {}
        }
    }
}
