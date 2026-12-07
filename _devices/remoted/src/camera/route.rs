//! `/camera/list`, `/camera/stream`, `/camera/snapshot` and `GET|POST /camera/controls`, as `schemas/device-camera.ts`
//! has them. A stream's body is fed by a task of its own ([`write`]) through a channel of two frames: when the sandbox
//! reads slowly that task waits, and its reader's slot, holding only the newest frame, takes the loss.

use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http::header::{CACHE_CONTROL, CONTENT_TYPE};
use http::{Response, StatusCode};
use http_body_util::{Either, Full};
use hyper::body::{Body, Frame};
use serde::Deserialize;
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::choose::{self, Asked};
use super::platform::{Kind, Listed, Refused, Setting};
use super::wire::{self, End, EndReason, Event, Hello};
use super::{Opened, Opening, QUALITY_DEFAULT, Seat, SetFailed, granted};
use crate::audio::clock::{mono_ns, wall_ms};
use crate::daemon::Daemon;
use crate::http::param;

/// A body of frames, or a whole answer.
pub type Answer = Response<Either<Full<Bytes>, Frames>>;

/// A stream's body: whatever its task sends, until it ends.
pub struct Frames(mpsc::Receiver<Bytes>);

impl Body for Frames {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.0
            .poll_recv(cx)
            .map(|frame| frame.map(|bytes| Ok(Frame::data(bytes))))
    }
}

/// A whole answer: JSON, or a snapshot's JPEG.
pub type Whole = Response<Full<Bytes>>;

/// How long a stream may send nothing before it says it lives.
pub const TICK_EVERY: Duration = Duration::from_secs(1);

/// Frames waiting for the sandbox to read them, past the reader's own slot: few, so a slow reader drops frames at the
/// slot (a gap in `seq`) rather than falling seconds behind.
const BODY_FRAMES: usize = 2;

/// How long a snapshot waits for a settled frame, the camera's start included.
const SNAPSHOT_PATIENCE: Duration = Duration::from_secs(8);

/// How long a snapshot holds its seat at least, so the status line the agent reads (and audits) shows it even when it
/// took a running stream's frame at once.
const SNAPSHOT_SEEN: Duration = Duration::from_millis(500);

/// How old a running capture's newest frame may be for a snapshot to take it rather than wait for the next.
const NEWEST_FRESH_NS: u64 = 2_000_000_000;

fn json_body(status: StatusCode, body: &Value) -> Whole {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body.to_string())))
        .expect("a JSON answer always builds")
}

fn refusal(status: StatusCode, words: &str) -> Whole {
    json_body(status, &json!({ "error": words }))
}

fn refused(refused: &Refused) -> Whole {
    let status = match refused {
        Refused::NoSuch(_) => StatusCode::NOT_FOUND,
        Refused::Busy(_) => StatusCode::CONFLICT,
        Refused::NotHere(_) => StatusCode::NOT_IMPLEMENTED,
        Refused::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
    };
    refusal(status, refused.words())
}

fn whole(answer: Whole) -> Answer {
    answer.map(Either::Left)
}

/// `GET /camera/list`: every camera, whether it can be opened, whether this uplink may see it, how many streams and
/// snapshots of it are read now; with `seeCamera` on, each one's native formats and controls.
pub async fn list(daemon: &Arc<Daemon>, uplink: &str) -> Whole {
    let allow = daemon
        .uplink(uplink)
        .map(|held| held.allow)
        .unwrap_or_default();
    let granted = granted(&allow);
    let cameras = daemon.seeing.cameras().clone();
    let listed = match tokio::task::spawn_blocking(move || cameras.list()).await {
        Ok(listed) => listed,
        Err(e) => {
            return refusal(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("listing the cameras failed: {e}"),
            );
        }
    };
    let watchers = daemon.seeing.watchers();
    let mut out = Vec::with_capacity(listed.len());
    for camera in listed {
        let mut entry = json!({
            "id": camera.id,
            "label": camera.label,
            "kind": camera.kind,
            "facing": camera.facing,
            "available": camera.available,
            "granted": granted,
            "watchers": watchers.get(&camera.id).copied().unwrap_or(0),
        });
        let mut reason = camera.reason;
        if granted && camera.available {
            match daemon.seeing.describe(&camera.id).await {
                Ok(described) => {
                    entry["formats"] = json!(described.formats.list);
                    entry["controls"] = json!(described.controls);
                }
                Err(why) => {
                    entry["available"] = json!(false);
                    reason = Some(why.words().to_owned());
                }
            }
        }
        if let Some(reason) = reason {
            entry["reason"] = json!(reason);
        }
        out.push(entry);
    }
    json_body(StatusCode::OK, &json!({ "cameras": out }))
}

/// What a stream or a snapshot asked for, read off its query.
#[derive(Debug, PartialEq)]
pub struct Query {
    pub camera: String,
    pub asked: Asked,
    pub quality: u8,
}

/// Whether `id` is the contract's `default` or a camera's id: `^[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6}$`.
pub fn valid_id(id: &str) -> bool {
    if id == super::DEFAULT {
        return true;
    }
    let Some((slug, hash)) = id.rsplit_once('-') else {
        return false;
    };
    let bytes = slug.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 41
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        && hash.len() == 6
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The camera named by a query, or why not (404: none named, or not an id).
pub fn camera_of(query: &str) -> Result<String, (StatusCode, String)> {
    match param(query, "camera") {
        Some(id) if valid_id(id) => Ok(id.to_owned()),
        _ => Err((
            StatusCode::NOT_FOUND,
            "no such camera: `default` or a camera's id, as /camera/list says".into(),
        )),
    }
}

/// The query read, or the answer refusing it.
pub fn query(query: &str) -> Result<Query, (StatusCode, String)> {
    let camera = camera_of(query)?;
    let positive = |name: &str| -> Result<Option<u32>, (StatusCode, String)> {
        match param(query, name) {
            None => Ok(None),
            Some(text) => match text.parse::<u32>() {
                Ok(n) if (1..=16_384).contains(&n) => Ok(Some(n)),
                _ => Err((
                    StatusCode::BAD_REQUEST,
                    format!("{name} is a whole number of pixels, not {text:?}"),
                )),
            },
        }
    };
    let fps = match param(query, "fps") {
        None => None,
        Some(text) => match text.parse::<f64>() {
            Ok(fps) if fps > 0.0 && fps <= 1000.0 => Some(fps),
            _ => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("fps is a positive number, not {text:?}"),
                ));
            }
        },
    };
    let quality = match param(query, "quality") {
        None => QUALITY_DEFAULT,
        Some(text) => match text.parse::<u8>() {
            Ok(q) if (1..=100).contains(&q) => q,
            _ => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("quality is 1 to 100, not {text:?}"),
                ));
            }
        },
    };
    Ok(Query {
        camera,
        asked: Asked {
            width: positive("width")?,
            height: positive("height")?,
            fps,
        },
        quality,
    })
}

/// The gate every route but the list passes (the uplink still held, `seeCamera` on for it, a backend here), or the
/// answer refusing the call.
fn gate(daemon: &Daemon, uplink: &str) -> Option<Whole> {
    let Some(held) = daemon.uplink(uplink) else {
        return Some(refusal(
            StatusCode::SERVICE_UNAVAILABLE,
            "this uplink is being closed",
        ));
    };
    if !granted(&held.allow) {
        return Some(json_body(
            StatusCode::FORBIDDEN,
            &json!({
                "error": "\"See through its cameras\" is switched off for this sandbox on this computer",
                "switch": super::SWITCH,
            }),
        ));
    }
    if !daemon.seeing.cameras().backend() {
        return Some(refused(&Refused::NotHere(super::platform::not_here())));
    }
    None
}

/// The camera an id names now: `default` is the first colour camera the OS lists that can be opened.
pub fn resolve(listed: &[Listed], id: &str) -> Result<Listed, Refused> {
    let found = if id == super::DEFAULT {
        let colour = || listed.iter().filter(|c| c.kind == Kind::Color);
        match colour().find(|c| c.available).or_else(|| colour().next()) {
            Some(camera) => camera,
            None => {
                return Err(Refused::NoSuch("this computer has no colour camera".into()));
            }
        }
    } else {
        match listed.iter().find(|c| c.id == id) {
            Some(camera) => camera,
            None => {
                return Err(Refused::NoSuch(format!(
                    "this computer has no camera {id} now (unplugged?)"
                )));
            }
        }
    };
    if !found.available {
        return Err(Refused::Unavailable(found.reason.clone().unwrap_or_else(
            || format!("{} cannot be opened now", found.label),
        )));
    }
    Ok(found.clone())
}

async fn resolved(daemon: &Daemon, id: &str) -> Result<Listed, Refused> {
    let cameras = daemon.seeing.cameras().clone();
    let id = id.to_owned();
    tokio::task::spawn_blocking(move || resolve(&cameras.list(), &id))
        .await
        .unwrap_or_else(|e| {
            Err(Refused::Unavailable(format!(
                "listing the cameras failed: {e}"
            )))
        })
}

/// A seat on the camera's capture: the running one, or one started in the format `asked` chooses; answered once the
/// camera has started (or would not).
async fn seat(
    daemon: &Arc<Daemon>,
    uplink: &str,
    camera: &Listed,
    asked: Asked,
    quality: u8,
) -> Result<Seat, Refused> {
    let seeing = &daemon.seeing;
    let seat = match seeing.join(&camera.id, uplink, quality, None) {
        Some(seat) => seat,
        None => {
            let cameras = seeing.cameras().clone();
            let (id, label) = (camera.id.clone(), camera.label.clone());
            let opened = tokio::task::spawn_blocking(move || -> Result<Opened, Refused> {
                let mut device = cameras.open(&id)?;
                let formats = device.formats().map_err(Refused::Unavailable)?;
                let format = choose::choose(&formats, &asked).ok_or_else(|| {
                    Refused::Unavailable(format!("{label} offers no format remoted can capture"))
                })?;
                Ok(Opened {
                    device,
                    format,
                    label,
                })
            })
            .await
            .unwrap_or_else(|e| {
                Err(Refused::Unavailable(format!(
                    "opening the camera failed: {e}"
                )))
            })?;
            seeing
                .join(&camera.id, uplink, quality, Some(opened))
                .expect("a seat is always given with a camera to start")
        }
    };
    match seat.capture.opened().await {
        Opening::Failed(why) => Err(why),
        _ => Ok(seat),
    }
}

/// `GET /camera/stream`: 200 and a body of frames until either end closes, or why not.
pub async fn stream(daemon: &Arc<Daemon>, uplink: &str, query_text: &str) -> Answer {
    let asked = match query(query_text) {
        Ok(asked) => asked,
        Err((status, words)) => return whole(refusal(status, &words)),
    };
    if let Some(answer) = gate(daemon, uplink) {
        return whole(answer);
    }
    let camera = match resolved(daemon, &asked.camera).await {
        Ok(camera) => camera,
        Err(why) => return whole(refused(&why)),
    };
    let seat = match seat(daemon, uplink, &camera, asked.asked, asked.quality).await {
        Ok(seat) => seat,
        Err(why) => return whole(refused(&why)),
    };
    let format = seat.capture.format();
    log::info!(
        "uplink {uplink}: watching {} ({}x{} at {} fps)",
        camera.id,
        format.width,
        format.height,
        format.fps
    );
    let (frames, body) = mpsc::channel(BODY_FRAMES);
    tokio::spawn(write(daemon.clone(), uplink.to_owned(), seat, frames));
    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, wire::CONTENT_TYPE)
        .header(CACHE_CONTROL, "no-store")
        .body(Either::Right(Frames(body)))
        .expect("a stream's answer always builds")
}

/// Whether `seeCamera` is still on for this uplink in the configuration as it stands.
fn still_granted(config: &crate::config::Config, uplink: &str) -> bool {
    config
        .uplinks
        .iter()
        .any(|held| held.id == uplink && granted(&held.allow))
}

/// Feeds one stream's body until the sandbox stops reading or the stream ends; its seat goes with it.
async fn write(daemon: Arc<Daemon>, uplink: String, seat: Seat, frames: mpsc::Sender<Bytes>) {
    let reader = seat.reader.clone();
    let mut config = daemon.config();
    let mut paused = config.borrow_and_update().paused;
    let camera = seat.capture.camera.clone();
    let format = seat.capture.format();
    let hello = Hello::new(
        camera.clone(),
        seat.capture.label.clone(),
        (format.width, format.height, format.fps),
        mono_ns(),
        wall_ms(),
    );
    let send = |frame: Bytes| {
        let frames = frames.clone();
        async move { frames.send(frame).await.is_ok() }
    };
    if !send(wire::hello(&hello)).await || (paused && !send(wire::event(&Event::Paused)).await) {
        return;
    }
    let mut last_sent = Instant::now();
    // allow(product-polling): woken by the capture, the config and the reader going; its one timer is the stream's
    // tick, a frame at most a second apart while nothing else is sent, which the contract (device-camera.ts) makes the
    // stream's liveness. None while paused, and none once the sandbox stops reading.
    let why = loop {
        let (allowed, now_paused) = {
            let now = config.borrow_and_update();
            (still_granted(&now, &uplink), now.paused)
        };
        if !allowed {
            let _ = send(wire::end(&End::new(EndReason::Revoked, None))).await;
            break "its switch was turned off";
        }
        let mut out: Vec<Bytes> = Vec::new();
        if now_paused != paused {
            paused = now_paused;
            out.push(wire::event(if paused {
                &Event::Paused
            } else {
                &Event::Resumed
            }));
        }
        let slot = reader.take();
        // While paused nothing is sent, and a frame captured before the pause reached the camera is dropped.
        if !paused {
            out.extend(slot.events.iter().map(wire::event));
            if let Some(picture) = &slot.picture {
                out.push(wire::picture(picture.seq, picture.mono_ns, &picture.jpeg));
            }
        }
        if let Some(end) = &slot.end {
            out.push(wire::end(end));
        }
        if out.is_empty() && !paused && last_sent.elapsed() >= TICK_EVERY {
            out.push(wire::tick(mono_ns()));
        }
        if !out.is_empty() {
            last_sent = Instant::now();
        }
        for frame in out {
            if !send(frame).await {
                break;
            }
        }
        if frames.is_closed() {
            break "the sandbox stopped reading";
        }
        if let Some(end) = slot.end {
            break match end.reason {
                EndReason::Lost => "the camera went away",
                EndReason::Shutdown => "remoted is stopping",
                _ => "capture failed",
            };
        }
        tokio::select! {
            () = reader.wake.notified() => {}
            changed = config.changed() => if changed.is_err() {
                let _ = send(wire::end(&End::new(EndReason::Shutdown, None))).await;
                break "remoted is stopping";
            },
            () = tokio::time::sleep_until(last_sent + TICK_EVERY), if !paused => {}
            () = frames.closed() => break "the sandbox stopped reading",
        }
    };
    log::info!("uplink {uplink}: stopped watching {camera}: {why}");
    drop(seat);
}

/// `GET /camera/snapshot`: one settled frame as `image/jpeg`, its capture time in `x-intentic-captured`. A running
/// capture's newest frame when it has one; else the camera is started, its first frames discarded while exposure
/// settles, one taken, and stopped again as the snapshot's seat is given up.
pub async fn snapshot(daemon: &Arc<Daemon>, uplink: &str, query_text: &str) -> Whole {
    let asked = match query(query_text) {
        Ok(asked) => asked,
        Err((status, words)) => return refusal(status, &words),
    };
    if let Some(answer) = gate(daemon, uplink) {
        return answer;
    }
    let camera = match resolved(daemon, &asked.camera).await {
        Ok(camera) => camera,
        Err(why) => return refused(&why),
    };
    let joined = Instant::now();
    let seat = match seat(daemon, uplink, &camera, asked.asked, asked.quality).await {
        Ok(seat) => seat,
        Err(why) => return refused(&why),
    };
    let deadline = joined + SNAPSHOT_PATIENCE;
    let picture = loop {
        if let Some(newest) = seat.capture.newest_settled()
            && mono_ns().saturating_sub(newest.mono_ns) < NEWEST_FRESH_NS
        {
            break newest;
        }
        let slot = seat.reader.take();
        if let Some(picture) = slot.picture
            && seat.capture.settled(picture.mono_ns)
        {
            break picture;
        }
        if let Some(end) = slot.end {
            return refused(&Refused::Unavailable(format!(
                "the camera stopped before a frame was taken{}",
                end.message.map(|m| format!(": {m}")).unwrap_or_default()
            )));
        }
        if tokio::time::timeout_at(deadline, seat.reader.wake.notified())
            .await
            .is_err()
        {
            return refused(&Refused::Unavailable(format!(
                "{} gave no frame within {} s",
                camera.label,
                SNAPSHOT_PATIENCE.as_secs()
            )));
        }
    };
    tokio::time::sleep_until(joined + SNAPSHOT_SEEN).await;
    drop(seat);
    // The switch turned off while the camera settled: nothing is handed over.
    if !still_granted(&daemon.config().borrow(), uplink) {
        return refused_switch();
    }
    let now_mono = mono_ns();
    let wall = wall_ms().saturating_sub(now_mono.saturating_sub(picture.mono_ns) / 1_000_000);
    log::info!(
        "uplink {uplink}: took a snapshot of {} (frame {})",
        camera.id,
        picture.seq
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, "image/jpeg")
        .header(CACHE_CONTROL, "no-store")
        .header(wire::CAPTURED_HEADER, format!("{} {wall}", picture.mono_ns))
        .body(Full::new(picture.jpeg))
        .expect("a snapshot's answer always builds")
}

fn refused_switch() -> Whole {
    json_body(
        StatusCode::FORBIDDEN,
        &json!({
            "error": "\"See through its cameras\" was switched off for this sandbox on this computer",
            "switch": super::SWITCH,
        }),
    )
}

/// `GET /camera/controls`: the camera's controls as they stand, read without starting its capture.
pub async fn controls(daemon: &Arc<Daemon>, uplink: &str, query_text: &str) -> Whole {
    let camera = match camera_of(query_text) {
        Ok(camera) => camera,
        Err((status, words)) => return refusal(status, &words),
    };
    if let Some(answer) = gate(daemon, uplink) {
        return answer;
    }
    let camera = match resolved(daemon, &camera).await {
        Ok(camera) => camera,
        Err(why) => return refused(&why),
    };
    match daemon.seeing.describe(&camera.id).await {
        Ok(described) => json_body(StatusCode::OK, &json!({ "controls": described.controls })),
        Err(why) => refused(&why),
    }
}

/// A control set's body, its settings kept in the order given (they are applied in it).
#[derive(Debug, Deserialize)]
struct SetBody {
    set: Ordered,
}

#[derive(Debug)]
struct Ordered(Vec<(String, Value)>);

impl<'de> Deserialize<'de> for Ordered {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Ordered, D::Error> {
        struct Entries;
        impl<'de> Visitor<'de> for Entries {
            type Value = Ordered;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("an object of control ids and values")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Ordered, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry::<String, Value>()? {
                    entries.push(entry);
                }
                Ok(Ordered(entries))
            }
        }
        deserializer.deserialize_map(Entries)
    }
}

/// Whether `id` is a control id as the contract has them: `^[a-z][a-z0-9-]{0,47}$`.
fn valid_control(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 48
        && bytes[0].is_ascii_lowercase()
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// A set's body read: each control a value or `"auto"`, in order; or the 400 refusing it, naming the control.
pub fn settings(body: &[u8]) -> Result<Vec<(String, Setting)>, Value> {
    let body: SetBody = serde_json::from_slice(body).map_err(|e| {
        json!({ "error": format!("the body is {{\"set\": {{<control>: <value> | \"auto\"}}}}: {e}") })
    })?;
    body.set
        .0
        .into_iter()
        .map(|(id, value)| {
            if !valid_control(&id) {
                return Err(
                    json!({ "error": format!("{id:?} is not a control id"), "control": id }),
                );
            }
            let setting = match &value {
                Value::String(word) if word == "auto" => Setting::Auto,
                Value::Number(n) if n.as_i64().is_some() => {
                    Setting::Value(n.as_i64().unwrap_or_default())
                }
                _ => {
                    return Err(json!({
                        "error": format!("{id} is set to a whole number or \"auto\", not {value}"),
                        "control": id,
                    }));
                }
            };
            Ok((id, setting))
        })
        .collect()
}

/// `POST /camera/controls`: the settings applied all or none; 200 the controls as they stand after, 400 `{error,
/// control}` for one the camera cannot take (nothing changed).
pub async fn set_controls(
    daemon: &Arc<Daemon>,
    uplink: &str,
    query_text: &str,
    body: &[u8],
) -> Whole {
    let camera = match camera_of(query_text) {
        Ok(camera) => camera,
        Err((status, words)) => return refusal(status, &words),
    };
    if let Some(answer) = gate(daemon, uplink) {
        return answer;
    }
    let set = match settings(body) {
        Ok(set) => set,
        Err(refusal) => return json_body(StatusCode::BAD_REQUEST, &refusal),
    };
    let camera = match resolved(daemon, &camera).await {
        Ok(camera) => camera,
        Err(why) => return refused(&why),
    };
    let words: Vec<String> = set
        .iter()
        .map(|(id, setting)| match setting {
            Setting::Auto => format!("{id} auto"),
            Setting::Value(v) => format!("{id} {v}"),
        })
        .collect();
    match daemon.seeing.set(&camera.id, set).await {
        Ok(controls) => {
            log::info!("uplink {uplink}: set {} on {}", words.join(", "), camera.id);
            json_body(StatusCode::OK, &json!({ "controls": controls }))
        }
        Err(SetFailed::Rejected(rejected)) => json_body(
            StatusCode::BAD_REQUEST,
            &json!({ "error": rejected.error, "control": rejected.control }),
        ),
        Err(SetFailed::Refused(why)) => refused(&why),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_is_read_as_the_contract_says() {
        assert_eq!(
            query("camera=default"),
            Ok(Query {
                camera: "default".into(),
                asked: Asked::default(),
                quality: QUALITY_DEFAULT,
            })
        );
        assert_eq!(
            query("camera=asus-fhd-webcam-3f2a1c&width=1280&height=720&fps=15&quality=60"),
            Ok(Query {
                camera: "asus-fhd-webcam-3f2a1c".into(),
                asked: Asked {
                    width: Some(1280),
                    height: Some(720),
                    fps: Some(15.0)
                },
                quality: 60,
            })
        );
        let status = |text| query(text).map_err(|(status, _)| status).err();
        assert_eq!(status("width=640"), Some(StatusCode::NOT_FOUND));
        assert_eq!(status("camera=Webcam"), Some(StatusCode::NOT_FOUND));
        assert_eq!(status("camera=webcam-3f2a1"), Some(StatusCode::NOT_FOUND));
        assert_eq!(status("camera=webcam-3F2A1C"), Some(StatusCode::NOT_FOUND));
        assert_eq!(
            status("camera=default&width=0"),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            status("camera=default&fps=-1"),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            status("camera=default&quality=101"),
            Some(StatusCode::BAD_REQUEST)
        );
        assert!(valid_id(&super::super::camera_id(
            "HD Pro Webcam C920",
            "x"
        )));
    }

    #[test]
    fn a_control_set_keeps_its_order_and_names_the_control_it_cannot_read() {
        assert_eq!(
            settings(br#"{"set": {"zoom": 200, "focus": "auto", "exposure": -6}}"#),
            Ok(vec![
                ("zoom".to_owned(), Setting::Value(200)),
                ("focus".to_owned(), Setting::Auto),
                ("exposure".to_owned(), Setting::Value(-6)),
            ])
        );
        assert_eq!(settings(br#"{"set": {}}"#), Ok(vec![]));
        assert_eq!(
            settings(br#"{"set": {"zoom": 1.5}}"#).unwrap_err()["control"],
            "zoom"
        );
        assert_eq!(
            settings(br#"{"set": {"zoom": "max"}}"#).unwrap_err()["control"],
            "zoom"
        );
        assert_eq!(
            settings(br#"{"set": {"Zoom": 1}}"#).unwrap_err()["control"],
            "Zoom"
        );
        assert!(settings(br#"{"zoom": 1}"#).unwrap_err()["control"].is_null());
    }

    fn listed(id: &str, kind: Kind, available: bool) -> Listed {
        Listed {
            id: id.into(),
            label: id.into(),
            kind,
            facing: super::super::Facing::Unknown,
            available,
            reason: (!available).then(|| "the camera privacy setting is off".into()),
        }
    }

    #[test]
    fn default_is_the_first_colour_camera_that_can_be_opened() {
        let cameras = [
            listed("ir-camera-000001", Kind::Infrared, true),
            listed("unplugged-000002", Kind::Color, false),
            listed("webcam-000003", Kind::Color, true),
        ];
        assert_eq!(resolve(&cameras, "default").unwrap().id, "webcam-000003");
        assert_eq!(
            resolve(&cameras, "ir-camera-000001").unwrap().id,
            "ir-camera-000001"
        );
        assert_eq!(
            resolve(&cameras, "unplugged-000002"),
            Err(Refused::Unavailable(
                "the camera privacy setting is off".into()
            ))
        );
        assert!(matches!(
            resolve(&cameras, "gone-000004"),
            Err(Refused::NoSuch(_))
        ));
        assert!(matches!(
            resolve(&cameras[..1], "default"),
            Err(Refused::NoSuch(_))
        ));
        // Every colour camera unavailable: why the first is.
        assert!(matches!(
            resolve(&cameras[..2], "default"),
            Err(Refused::Unavailable(_))
        ));
    }
}
