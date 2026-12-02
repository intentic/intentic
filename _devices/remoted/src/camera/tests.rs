//! The hub and the routes against a camera of our own: one capture shared by every reader, the newest frame and a gap in
//! `seq` for a slow one, the person's pause, a switch turned off, snapshots cold and warm, controls all or none, a
//! camera that goes, and the status the machine agent reads.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::{Buf, Bytes, BytesMut};
use http::StatusCode;
use http_body_util::{BodyExt, Either};
use tokio::sync::watch;

use super::platform::{
    Cameras, Control, ControlType, Device, Encoding, Facing, Format, Formats, Image, Kind, Listed,
    Refused, Setting, Shot,
};
use super::route::{self, Frames};
use super::{SETTLE, camera_id};
use crate::audio::clock::mono_ns;
use crate::config::{Allow, Config, UplinkConfig};
use crate::daemon::Daemon;
use crate::media::Screens;
use crate::status::Status;

/// What the fake camera's controls are and do, shared by every device opened of it.
#[derive(Default)]
struct Fake {
    backend_off: bool,
    /// Devices opened, captures started, captures running now.
    opens: AtomicUsize,
    starts: AtomicUsize,
    running: AtomicUsize,
    refuse_start: Mutex<Option<Refused>>,
    /// Unplugged: reads fail, and so does every start.
    gone: AtomicBool,
    /// Stalled in the dark: reads answer nothing.
    stalled: AtomicBool,
    controls: Mutex<Vec<Control>>,
    /// A control the device refuses when set, though it is in range.
    balks: Mutex<Option<String>>,
    sets: Mutex<Vec<(String, Setting)>>,
}

const FRAME_EVERY: Duration = Duration::from_millis(20);

fn webcam_id() -> String {
    camera_id("Fake webcam", "usb-1")
}

fn control(id: &str, min: i64, max: i64, value: i64, auto_capable: bool) -> Control {
    Control {
        id: id.into(),
        label: id.into(),
        kind: ControlType::Range,
        min,
        max,
        step: 1,
        default: value,
        value,
        auto_capable,
        auto: auto_capable,
        options: None,
        unit: None,
    }
}

impl Fake {
    fn new() -> Arc<Fake> {
        let fake = Fake::default();
        *fake.controls.lock().unwrap() = vec![
            control("zoom", 100, 500, 100, false),
            control("focus", 0, 250, 30, true),
            control("brightness", 0, 255, 128, false),
        ];
        Arc::new(fake)
    }
}

struct FakeCameras(Arc<Fake>);

impl Cameras for FakeCameras {
    fn backend(&self) -> bool {
        !self.0.backend_off
    }
    fn list(&self) -> Vec<Listed> {
        vec![
            Listed {
                id: camera_id("Fake IR camera", "usb-2"),
                label: "Fake IR camera".into(),
                kind: Kind::Infrared,
                facing: Facing::Front,
                available: true,
                reason: None,
            },
            Listed {
                id: webcam_id(),
                label: "Fake webcam".into(),
                kind: Kind::Color,
                facing: Facing::External,
                available: true,
                reason: None,
            },
        ]
    }
    fn open(&self, id: &str) -> Result<Box<dyn Device>, Refused> {
        if !self.list().iter().any(|c| c.id == id) {
            return Err(Refused::NoSuch(format!("no camera {id}")));
        }
        self.0.opens.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(FakeDevice {
            fake: self.0.clone(),
            started: false,
            t: 0,
        }))
    }
}

struct FakeDevice {
    fake: Arc<Fake>,
    started: bool,
    t: u8,
}

impl Device for FakeDevice {
    fn formats(&mut self) -> Result<Formats, String> {
        Ok(Formats {
            list: vec![
                Format::new(16, 8, 50.0, Encoding::Raw),
                Format::new(32, 16, 50.0, Encoding::Raw),
            ],
            default: Some(Format::new(16, 8, 50.0, Encoding::Raw)),
        })
    }
    fn controls(&mut self) -> Result<Vec<Control>, String> {
        Ok(self.fake.controls.lock().unwrap().clone())
    }
    fn set(&mut self, id: &str, setting: Setting) -> Result<(), String> {
        if self.fake.balks.lock().unwrap().as_deref() == Some(id) {
            return Err("the driver said no".into());
        }
        self.fake.sets.lock().unwrap().push((id.into(), setting));
        let mut controls = self.fake.controls.lock().unwrap();
        let control = controls.iter_mut().find(|c| c.id == id).unwrap();
        match setting {
            Setting::Auto => control.auto = true,
            Setting::Value(value) => {
                control.value = value;
                control.auto = false;
            }
        }
        Ok(())
    }
    fn start(&mut self, format: &Format) -> Result<Format, Refused> {
        if let Some(refused) = self.fake.refuse_start.lock().unwrap().clone() {
            return Err(refused);
        }
        if self.fake.gone.load(Ordering::SeqCst) {
            return Err(Refused::NoSuch("unplugged".into()));
        }
        self.fake.starts.fetch_add(1, Ordering::SeqCst);
        self.fake.running.fetch_add(1, Ordering::SeqCst);
        self.started = true;
        Ok(*format)
    }
    fn read(&mut self) -> Result<Option<Shot>, Refused> {
        std::thread::sleep(FRAME_EVERY);
        if self.fake.gone.load(Ordering::SeqCst) {
            return Err(Refused::NoSuch("unplugged".into()));
        }
        if self.fake.stalled.load(Ordering::SeqCst) {
            return Ok(None);
        }
        self.t = self.t.wrapping_add(7);
        Ok(Some(Shot {
            mono_ns: mono_ns(),
            image: Image::Yuy2 {
                width: 16,
                height: 8,
                stride: 32,
                data: (0..256).map(|i| (i as u8).wrapping_add(self.t)).collect(),
            },
        }))
    }
    fn stop(&mut self) {
        if self.started {
            self.started = false;
            self.fake.running.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

impl Drop for FakeDevice {
    fn drop(&mut self) {
        self.stop();
    }
}

fn uplink(id: &str, see_camera: bool) -> UplinkConfig {
    UplinkConfig {
        id: id.into(),
        url: "http://127.0.0.1:1".into(),
        device: "dev".into(),
        uplink_token: "t".into(),
        media_key: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc".into(),
        allow: Allow {
            see_camera,
            ..Allow::default()
        },
        generation: 1,
        ice_servers: None,
    }
}

fn daemon_with(
    fake: Arc<Fake>,
    uplinks: Vec<UplinkConfig>,
) -> (Arc<Daemon>, watch::Sender<Config>) {
    let (sender, config) = watch::channel(Config {
        uplinks,
        ..Config::default()
    });
    let daemon = Daemon::with_cameras(
        Arc::new(Status::default()),
        config,
        Screens::new(
            Arc::new(crate::media::platform::Unsupported),
            Duration::from_secs(1),
        ),
        Arc::new(crate::audio::platform::Unsupported),
        Arc::new(FakeCameras(fake)),
    );
    (daemon, sender)
}

fn daemon(uplinks: Vec<UplinkConfig>) -> (Arc<Daemon>, Arc<Fake>, watch::Sender<Config>) {
    let fake = Fake::new();
    let (daemon, sender) = daemon_with(fake.clone(), uplinks);
    (daemon, fake, sender)
}

/// A stream's frames, read off its body one at a time.
struct Stream {
    body: Frames,
    held: BytesMut,
}

impl Stream {
    async fn open(daemon: &Arc<Daemon>, uplink: &str, query: &str) -> Stream {
        let answer = route::stream(daemon, uplink, query).await;
        assert_eq!(answer.status(), StatusCode::OK);
        let Either::Right(body) = answer.into_body() else {
            panic!("a stream's body");
        };
        Stream {
            body,
            held: BytesMut::new(),
        }
    }

    async fn next(&mut self) -> Option<(u8, Bytes)> {
        loop {
            if self.held.len() >= 4 {
                let len = u32::from_le_bytes(self.held[..4].try_into().unwrap()) as usize;
                if self.held.len() >= 4 + len {
                    self.held.advance(4);
                    let frame = self.held.split_to(len).freeze();
                    return Some((frame[0], frame.slice(1..)));
                }
            }
            let frame = tokio::time::timeout(Duration::from_secs(5), self.body.frame())
                .await
                .expect("a frame within 5 s")?
                .unwrap();
            self.held.extend_from_slice(&frame.into_data().unwrap());
        }
    }

    async fn until(&mut self, kind: u8) -> Bytes {
        loop {
            let (got, payload) = self.next().await.expect("the stream ended first");
            if got == kind {
                return payload;
            }
        }
    }

    /// The next picture's seq, monoNs and JPEG.
    async fn picture(&mut self) -> (u64, u64, Bytes) {
        let payload = self.until(2).await;
        (
            u64::from_le_bytes(payload[..8].try_into().unwrap()),
            u64::from_le_bytes(payload[8..16].try_into().unwrap()),
            payload.slice(16..),
        )
    }
}

fn json(payload: &[u8]) -> serde_json::Value {
    serde_json::from_slice(payload).unwrap()
}

async fn body_json(
    answer: http::Response<http_body_util::Full<Bytes>>,
) -> (StatusCode, serde_json::Value) {
    let status = answer.status();
    (
        status,
        json(&answer.into_body().collect().await.unwrap().to_bytes()),
    )
}

async fn until_closed(daemon: &Daemon, fake: &Fake) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while fake.running.load(Ordering::SeqCst) > 0 || !daemon.status.line().watching.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the camera stops and leaves the status once nobody reads it");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_sandboxes_share_one_capture_and_the_status_lists_both_until_the_last_leaves() {
    let (daemon, fake, _config) = daemon(vec![uplink("a", true), uplink("b", true)]);
    let mut one = Stream::open(&daemon, "a", "camera=default").await;
    let (kind, hello) = one.next().await.unwrap();
    assert_eq!(kind, 1);
    let hello = json(&hello);
    assert_eq!(hello["v"], 1);
    assert_eq!(hello["codec"], "jpeg");
    assert_eq!(
        hello["camera"],
        webcam_id(),
        "default is the colour camera, not the IR one"
    );
    assert_eq!(hello["label"], "Fake webcam");
    assert_eq!(
        (hello["width"].clone(), hello["height"].clone()),
        (16.into(), 8.into())
    );
    assert!(hello["clock"]["monoNs"].is_string());
    let mut two = Stream::open(&daemon, "b", &format!("camera={}&width=32", webcam_id())).await;
    // Joined the running capture: its format, not the one it asked for.
    assert_eq!(json(&two.until(1).await)["width"], 16);
    let (first, at, jpeg) = one.picture().await;
    let (next, later, _) = one.picture().await;
    assert!(next > first && later > at);
    let decoded = jpeg_decoder::Decoder::new(&jpeg[..])
        .decode()
        .expect("a JPEG");
    assert_eq!(decoded.len(), 16 * 8 * 3);
    two.picture().await;
    assert_eq!(
        fake.starts.load(Ordering::SeqCst),
        1,
        "one capture for both"
    );
    let line = daemon.status.line();
    assert_eq!(line.watching.len(), 1);
    assert_eq!(line.watching[0].camera, webcam_id());
    assert_eq!(line.watching[0].label, "Fake webcam");
    let uplinks: Vec<&str> = line.watching[0]
        .readers
        .iter()
        .map(|r| r.uplink.as_str())
        .collect();
    assert_eq!(uplinks, ["a", "b"]);
    assert_eq!(daemon.seeing.watchers().get(&webcam_id()), Some(&2));
    drop(one);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fake.running.load(Ordering::SeqCst), 1, "still read by b");
    drop(two);
    until_closed(&daemon, &fake).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reader_that_falls_behind_gets_the_newest_frame_next_and_a_gap_in_seq() {
    let (daemon, _fake, _config) = daemon(vec![uplink("a", true)]);
    let mut stream = Stream::open(&daemon, "a", "camera=default").await;
    stream.picture().await;
    // Half a second unread: some 25 frames captured, two waiting in the body and one in the slot.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let mut seqs = Vec::new();
    for _ in 0..4 {
        seqs.push(stream.picture().await.0);
    }
    let gap = seqs.windows(2).map(|w| w[1] - w[0]).max().unwrap();
    assert!(gap >= 10, "frames were dropped, not queued: {seqs:?}");
    // Read promptly again: one after the other.
    let (a, _, _) = stream.picture().await;
    let (b, _, _) = stream.picture().await;
    assert!(b - a <= 3, "{a} then {b}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pause_stops_the_camera_and_sends_nothing_until_it_lifts_and_a_switch_turned_off_ends_the_stream()
 {
    let (daemon, fake, config) = daemon(vec![uplink("a", true)]);
    let mut stream = Stream::open(&daemon, "a", "camera=default").await;
    stream.picture().await;
    config.send_modify(|config| config.paused = true);
    assert_eq!(
        json(&stream.until(4).await),
        serde_json::json!({"kind": "paused"})
    );
    // Nothing at all while paused, ticks included, and the light off.
    let quiet = tokio::time::timeout(Duration::from_millis(1500), stream.next()).await;
    assert!(quiet.is_err(), "nothing is sent while paused");
    assert_eq!(
        fake.running.load(Ordering::SeqCst),
        0,
        "the camera is stopped while paused"
    );
    config.send_modify(|config| config.paused = false);
    let (kind, payload) = stream.next().await.unwrap();
    assert_eq!(
        (kind, json(&payload)),
        (4, serde_json::json!({"kind": "resumed"}))
    );
    stream.picture().await;
    assert_eq!(
        fake.starts.load(Ordering::SeqCst),
        2,
        "started again on resume"
    );
    let revoked = Instant::now();
    config.send_modify(|config| config.uplinks[0].allow.see_camera = false);
    assert_eq!(
        json(&stream.until(5).await),
        serde_json::json!({"reason": "revoked"})
    );
    assert!(
        revoked.elapsed() < Duration::from_secs(1),
        "within a second"
    );
    assert!(stream.next().await.is_none(), "the body ends after `end`");
    until_closed(&daemon, &fake).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_stalled_in_the_dark_ticks_every_second() {
    let (daemon, fake, _config) = daemon(vec![uplink("a", true)]);
    let mut stream = Stream::open(&daemon, "a", "camera=default").await;
    stream.picture().await;
    fake.stalled.store(true, Ordering::SeqCst);
    let first = stream.until(3).await;
    let started = Instant::now();
    let second = stream.until(3).await;
    let elapsed = started.elapsed();
    assert!(
        elapsed > Duration::from_millis(700) && elapsed < Duration::from_millis(1500),
        "{elapsed:?}"
    );
    let mono = |tick: &Bytes| u64::from_le_bytes(tick[..8].try_into().unwrap());
    assert!(mono(&second) > mono(&first));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_that_goes_and_does_not_come_back_ends_its_streams_lost() {
    let (daemon, fake, _config) = daemon(vec![uplink("a", true)]);
    let mut stream = Stream::open(&daemon, "a", "camera=default").await;
    stream.picture().await;
    fake.gone.store(true, Ordering::SeqCst);
    // Five starts a second apart, then `lost`.
    let end = tokio::time::timeout(Duration::from_secs(10), stream.until(5))
        .await
        .unwrap();
    assert_eq!(json(&end)["reason"], "lost");
    until_closed(&daemon, &fake).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_route_but_the_list_is_held_to_the_switch_and_refusals_say_the_contracts_statuses() {
    let (daemon, fake, _config) = daemon(vec![uplink("a", false), uplink("b", true)]);
    let id = webcam_id();
    for (status, body) in [
        body_json(route::snapshot(&daemon, "a", "camera=default").await).await,
        body_json(route::controls(&daemon, "a", "camera=default").await).await,
        body_json(
            route::set_controls(&daemon, "a", "camera=default", br#"{"set":{"zoom":200}}"#).await,
        )
        .await,
    ] {
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["switch"], "seeCamera");
    }
    assert_eq!(
        route::stream(&daemon, "a", "camera=default").await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        fake.opens.load(Ordering::SeqCst),
        0,
        "nothing opened for a refused call"
    );
    // The list answers without the switch, with neither formats nor controls.
    let (status, listed) = body_json(route::list(&daemon, "a").await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["cameras"].as_array().unwrap().len(), 2);
    let webcam = &listed["cameras"][1];
    assert_eq!(webcam["id"], id);
    assert_eq!(webcam["kind"], "color");
    assert_eq!(webcam["facing"], "external");
    assert_eq!(webcam["granted"], false);
    assert_eq!(webcam["watchers"], 0);
    assert!(webcam.get("formats").is_none() && webcam.get("controls").is_none());
    assert_eq!(listed["cameras"][0]["kind"], "infrared");
    // With it: both, read from the device without starting it.
    let (_, listed) = body_json(route::list(&daemon, "b").await).await;
    let webcam = &listed["cameras"][1];
    assert_eq!(webcam["granted"], true);
    assert_eq!(
        webcam["formats"][0],
        serde_json::json!({"width": 16, "height": 8, "fps": 50, "encoding": "raw"})
    );
    assert_eq!(webcam["controls"][0]["id"], "zoom");
    assert_eq!(webcam["controls"][0]["type"], "range");
    assert_eq!(webcam["controls"][1]["autoCapable"], true);
    assert_eq!(
        fake.starts.load(Ordering::SeqCst),
        0,
        "listing starts no capture"
    );
    // No such camera, a camera another program holds, a camera that will not open, a platform without cameras.
    assert_eq!(
        route::stream(&daemon, "b", "camera=gone-000000")
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    *fake.refuse_start.lock().unwrap() = Some(Refused::Busy("Teams has it".into()));
    let (status, body) = body_json(route::snapshot(&daemon, "b", "camera=default").await).await;
    assert_eq!(
        (status, body["error"].as_str()),
        (StatusCode::CONFLICT, Some("Teams has it"))
    );
    assert_eq!(
        route::stream(&daemon, "b", "camera=default").await.status(),
        StatusCode::CONFLICT
    );
    *fake.refuse_start.lock().unwrap() = Some(Refused::Unavailable(
        "the camera privacy setting is off".into(),
    ));
    assert_eq!(
        route::stream(&daemon, "b", "camera=default").await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert!(
        daemon.status.line().watching.is_empty(),
        "a capture that never started is not shown"
    );
    assert_eq!(
        route::stream(&daemon, "gone", "camera=default")
            .await
            .status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    let off = Arc::new(Fake {
        backend_off: true,
        ..Fake::default()
    });
    let (elsewhere, _) = daemon_with(off, vec![uplink("b", true)]);
    assert_eq!(
        route::stream(&elsewhere, "b", "camera=default")
            .await
            .status(),
        StatusCode::NOT_IMPLEMENTED
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cold_snapshot_waits_out_the_settling_and_stops_the_camera_a_warm_one_takes_the_streams_newest()
 {
    let (daemon, fake, _config) = daemon(vec![uplink("a", true), uplink("b", true)]);
    let asked = Instant::now();
    let answer = route::snapshot(&daemon, "a", "camera=default&quality=90").await;
    let took = asked.elapsed();
    assert_eq!(answer.status(), StatusCode::OK);
    assert_eq!(answer.headers()["content-type"], "image/jpeg");
    let captured = answer.headers()["x-intentic-captured"]
        .to_str()
        .unwrap()
        .to_owned();
    let (mono, wall) = captured.split_once(' ').unwrap();
    assert!(mono.parse::<u64>().unwrap() <= mono_ns());
    assert!(wall.parse::<u64>().unwrap() > 1_700_000_000_000);
    let jpeg = answer.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        jpeg_decoder::Decoder::new(&jpeg[..])
            .decode()
            .unwrap()
            .len(),
        16 * 8 * 3
    );
    assert!(took >= SETTLE, "the first frames were discarded: {took:?}");
    until_closed(&daemon, &fake).await;
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);

    // Over a running stream: its newest frame, no second start, and both sandboxes shown while it is taken.
    let mut stream = Stream::open(&daemon, "b", "camera=default").await;
    stream.picture().await;
    tokio::time::sleep(SETTLE).await;
    let watching = {
        let daemon = daemon.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            daemon.status.line().watching[0].readers.len()
        })
    };
    let asked = Instant::now();
    let answer = route::snapshot(&daemon, "a", "camera=default").await;
    assert_eq!(answer.status(), StatusCode::OK);
    assert!(
        asked.elapsed() < SETTLE + Duration::from_millis(400),
        "{:?}",
        asked.elapsed()
    );
    assert_eq!(
        watching.await.unwrap(),
        2,
        "the snapshot's sandbox is shown while it is taken"
    );
    assert_eq!(fake.starts.load(Ordering::SeqCst), 2);
    stream.picture().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn controls_are_set_all_or_none_and_every_reader_hears_they_changed() {
    let (daemon, fake, _config) = daemon(vec![uplink("a", true)]);
    let set = |body: &'static str| {
        let daemon = daemon.clone();
        async move {
            body_json(route::set_controls(&daemon, "a", "camera=default", body.as_bytes()).await)
                .await
        }
    };
    // One out of range: refused by name, nothing changed.
    let (status, body) = set(r#"{"set":{"zoom":200,"brightness":300}}"#).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["control"], "brightness");
    assert!(
        fake.sets.lock().unwrap().is_empty(),
        "checked before anything was applied"
    );
    // One the driver balks at after the first was applied: the first put back.
    *fake.balks.lock().unwrap() = Some("brightness".into());
    let (status, body) = set(r#"{"set":{"zoom":200,"brightness":10}}"#).await;
    assert_eq!(
        (status, body["control"].as_str()),
        (StatusCode::BAD_REQUEST, Some("brightness"))
    );
    assert_eq!(
        *fake.sets.lock().unwrap(),
        [
            ("zoom".into(), Setting::Value(200)),
            ("zoom".into(), Setting::Value(100))
        ]
    );
    *fake.balks.lock().unwrap() = None;
    fake.sets.lock().unwrap().clear();
    // Taken whole, on a running stream's device, which hears `controls-changed`.
    let mut stream = Stream::open(&daemon, "a", "camera=default").await;
    stream.picture().await;
    let opens = fake.opens.load(Ordering::SeqCst);
    let (status, body) = set(r#"{"set":{"focus":120,"zoom":300}}"#).await;
    assert_eq!(status, StatusCode::OK);
    let value = |id: &str| {
        body["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(
        (
            value("focus")["value"].clone(),
            value("focus")["auto"].clone()
        ),
        (120.into(), false.into())
    );
    assert_eq!(value("zoom")["value"], 300);
    assert_eq!(
        *fake.sets.lock().unwrap(),
        [
            ("focus".into(), Setting::Value(120)),
            ("zoom".into(), Setting::Value(300))
        ],
        "in the order given"
    );
    assert_eq!(
        fake.opens.load(Ordering::SeqCst),
        opens,
        "through the running capture's own device"
    );
    assert_eq!(
        json(&stream.until(4).await),
        serde_json::json!({"kind": "controls-changed"})
    );
    let (status, body) = set(r#"{"set":{"focus":"auto"}}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["controls"][1]["auto"], true);
    // Read back without a stream: the device opened for the call, its capture never started.
    drop(stream);
    until_closed(&daemon, &fake).await;
    let starts = fake.starts.load(Ordering::SeqCst);
    let (status, body) = body_json(route::controls(&daemon, "a", "camera=default").await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["controls"][0]["value"], 300);
    assert_eq!(fake.starts.load(Ordering::SeqCst), starts);
}
