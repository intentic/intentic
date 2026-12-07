//! `GET /audio/sources` and `GET /audio/stream`, as `schemas/device-audio.ts` has them. A stream's body is fed by a task
//! of its own ([`write`]) through a short channel: when the sandbox reads slowly that task waits, and its reader's
//! inbox, not the capture, takes the loss.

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
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::clock::{mono_ns, wall_ms};
use super::wire::{self, End, EndReason, Event, Hello};
use super::{Key, Opening, Refused, Seat, SourceId, Switch};
use crate::daemon::Daemon;
use crate::http::param;

/// A body of frames, or a JSON answer.
pub type Answer = Response<Either<Full<Bytes>, Frames>>;

/// How long a stream may send nothing before it says it lives.
pub const TICK_EVERY: Duration = Duration::from_secs(1);

/// Frames waiting for the sandbox to read them, past the reader's own inbox.
const BODY_FRAMES: usize = 8;

/// The body: whatever the stream's task sends, until it ends.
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

/// A whole JSON body.
pub type Json = Response<Full<Bytes>>;

fn json_body(status: StatusCode, body: &Value) -> Json {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body.to_string())))
        .expect("a JSON answer always builds")
}

fn json_answer(status: StatusCode, body: &Value) -> Answer {
    json_body(status, body).map(Either::Left)
}

fn refusal(status: StatusCode, words: &str) -> Answer {
    json_answer(status, &json!({ "error": words }))
}

fn refused(refused: Refused) -> Answer {
    match refused {
        Refused::NoSuch(words) => refusal(StatusCode::NOT_FOUND, &words),
        Refused::NotHere(words) => refusal(StatusCode::NOT_IMPLEMENTED, &words),
        Refused::Unavailable(words) => refusal(StatusCode::SERVICE_UNAVAILABLE, &words),
    }
}

/// `GET /audio/sources`: the default output and microphone, each output and microphone connected (the default among
/// them said), and (with `hearOutput` on) the programs playing sound, each with whether it can be opened, whether this
/// uplink may hear it, and how many streams of it are read now.
pub async fn sources(daemon: &Arc<Daemon>, uplink: &str) -> Json {
    let allow = daemon
        .uplink(uplink)
        .map(|held| held.allow)
        .unwrap_or_default();
    let sounds = daemon.hearing.sounds().clone();
    let apps = allow.hear_output;
    let listed = match tokio::task::spawn_blocking(move || sounds.list(apps)).await {
        Ok(listed) => listed,
        Err(e) => {
            return json_body(
                StatusCode::INTERNAL_SERVER_ERROR,
                &json!({ "error": format!("listing the sound sources failed: {e}") }),
            );
        }
    };
    let listeners = daemon.hearing.listeners();
    let sources: Vec<Value> = listed
        .into_iter()
        .map(|source| {
            let mut entry = json!({
                "id": source.id.to_string(),
                "kind": source.id.kind(),
                "label": source.label,
                "available": source.available,
                "granted": source.id.kind().switch().on(&allow),
                "listeners": listeners.get(&source.id).copied().unwrap_or(0),
            });
            if let Some(endpoint) = source.id.endpoint() {
                entry["endpoint"] = json!(endpoint.as_str());
                entry["isDefault"] = json!(source.is_default);
            }
            if let SourceId::App(pid) = source.id {
                entry["pid"] = json!(pid);
            }
            if let Some(process) = source.process {
                entry["process"] = json!(process);
            }
            if let Some(reason) = source.reason {
                entry["reason"] = json!(reason);
            }
            entry
        })
        .collect();
    json_body(StatusCode::OK, &json!({ "sources": sources }))
}

/// What a stream asked for, read off its query.
#[derive(Debug, PartialEq, Eq)]
pub struct Asked {
    pub key: Key,
    pub channels: u8,
}

/// A query value with the two escapes a client's URL encoder writes into this grammar undone: `%3A` in `app:<pid>`, `%2C`
/// in an `exclude` list. Nothing else in a source id, a channel count or a pid list is ever escaped.
fn unescaped(value: &str) -> String {
    value
        .replace("%3A", ":")
        .replace("%3a", ":")
        .replace("%2C", ",")
        .replace("%2c", ",")
}

/// The query read, or the answer refusing it.
pub fn asked(query: &str) -> Result<Asked, (StatusCode, String)> {
    let source = param(query, "source").map(unescaped);
    let exclude = param(query, "exclude").map(unescaped);
    let Some(source) = source.as_deref().and_then(SourceId::parse) else {
        return Err((
            StatusCode::NOT_FOUND,
            "no such source: `output`, `mic`, `output:<endpoint>`, `mic:<endpoint>` or `app:<pid>`"
                .into(),
        ));
    };
    let channels = match param(query, "channels") {
        None | Some("1") => 1,
        Some("2") => 2,
        Some(other) => {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("channels is 1 or 2, not {other:?}"),
            ));
        }
    };
    let exclude = match exclude.as_deref().filter(|list| !list.is_empty()) {
        None => None,
        Some(_) if source != SourceId::Output => {
            return Err((
                StatusCode::BAD_REQUEST,
                "only `output` leaves programs out".into(),
            ));
        }
        Some(list) => {
            let pids: Option<Vec<u32>> = list
                .split(',')
                .map(|pid| pid.parse().ok().filter(|&pid| pid > 0))
                .collect();
            match pids.as_deref() {
                None => {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!("exclude is a list of process ids, not {list:?}"),
                    ));
                }
                Some([one]) => Some(*one),
                // WASAPI's process loopback leaves out one process tree; none here leaves out more.
                Some(_) => {
                    return Err((
                        StatusCode::NOT_IMPLEMENTED,
                        "one program at most can be left out of what this computer plays".into(),
                    ));
                }
            }
        }
    };
    Ok(Asked {
        key: Key { source, exclude },
        channels,
    })
}

/// `GET /audio/stream`: 200 and a body of frames until either end closes, or why not.
pub async fn stream(daemon: &Arc<Daemon>, uplink: &str, query: &str) -> Answer {
    let Asked { key, channels } = match asked(query) {
        Ok(asked) => asked,
        Err((status, words)) => return refusal(status, &words),
    };
    let Some(held) = daemon.uplink(uplink) else {
        return refusal(
            StatusCode::SERVICE_UNAVAILABLE,
            "this uplink is being closed",
        );
    };
    let switch = key.source.kind().switch();
    if !switch.on(&held.allow) {
        return json_answer(
            StatusCode::FORBIDDEN,
            &json!({
                "error": format!("{} is switched off for this sandbox on this computer", switch_words(switch)),
                "switch": switch.name(),
            }),
        );
    }
    let sounds = daemon.hearing.sounds().clone();
    if !sounds.backend() {
        return refused(Refused::NotHere(format!(
            "intentic-remoted hears no sound on {}",
            std::env::consts::OS
        )));
    }
    let opened =
        match tokio::task::spawn_blocking(move || sounds.open(&key.source, key.exclude)).await {
            Ok(Ok(opened)) => opened,
            Ok(Err(why)) => return refused(why),
            Err(e) => {
                return refusal(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!("opening the source failed: {e}"),
                );
            }
        };
    let seat = daemon.hearing.join(key, uplink, channels, opened);
    if let Opening::Failed(why) = seat.capture.opened().await {
        return refused(Refused::Unavailable(format!(
            "the capture did not open: {why}"
        )));
    }
    log::info!(
        "uplink {uplink}: hearing {} ({} channel{})",
        key.source,
        channels,
        if channels == 1 { "" } else { "s" }
    );
    let (frames, body) = mpsc::channel(BODY_FRAMES);
    tokio::spawn(write(
        daemon.clone(),
        uplink.to_owned(),
        switch,
        seat,
        frames,
    ));
    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, wire::CONTENT_TYPE)
        .header(CACHE_CONTROL, "no-store")
        .body(Either::Right(Frames(body)))
        .expect("a stream's answer always builds")
}

fn switch_words(switch: Switch) -> &'static str {
    match switch {
        Switch::HearOutput => "\"Hear what this computer plays\"",
        Switch::HearMic => "\"Hear its microphone\"",
    }
}

/// Feeds one stream's body until the sandbox stops reading or the stream ends; its seat goes with it.
async fn write(
    daemon: Arc<Daemon>,
    uplink: String,
    switch: Switch,
    seat: Seat,
    frames: mpsc::Sender<Bytes>,
) {
    let reader = seat.reader.clone();
    let mut config = daemon.config();
    let mut paused = config.borrow_and_update().paused;
    let source = seat.capture.key.source;
    let hello = Hello::new(
        source.to_string(),
        seat.capture.label(),
        reader.channels,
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
    let mut seq = 0_u64;
    let mut last_sent = Instant::now();
    // allow(product-polling): woken by the capture, the config and the reader going; its one timer is the stream's
    // tick, a frame at most a second apart while nothing else is sent, which the contract (device-audio.ts) makes the
    // stream's liveness. None while paused, and none once the sandbox stops reading.
    let why = loop {
        let (allowed, now_paused) = {
            let now = config.borrow_and_update();
            let allowed = now
                .uplinks
                .iter()
                .any(|held| held.id == uplink && switch.on(&held.allow));
            (allowed, now.paused)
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
        let inbox = reader.take();
        // While paused nothing is sent, and what was captured before the pause reached the capture is dropped.
        if !paused {
            if inbox.dropped_ms > 0 {
                out.push(wire::event(&Event::Overrun {
                    dropped_ms: inbox.dropped_ms,
                }));
            }
            out.extend(inbox.events.iter().map(wire::event));
            for packet in &inbox.packets {
                out.push(wire::audio(seq, packet.mono_ns, &packet.data));
                seq += 1;
            }
        }
        if let Some(end) = &inbox.end {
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
        if let Some(end) = inbox.end {
            break match end.reason {
                EndReason::Lost => "the source went away",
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
    log::info!("uplink {uplink}: stopped hearing {source}: {why}");
    drop(seat);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_streams_query_is_read_as_the_contract_says() {
        assert_eq!(
            asked("source=mic"),
            Ok(Asked {
                key: Key {
                    source: SourceId::Mic,
                    exclude: None
                },
                channels: 1
            })
        );
        assert_eq!(
            asked("source=output&channels=2&exclude=4242"),
            Ok(Asked {
                key: Key {
                    source: SourceId::Output,
                    exclude: Some(4242)
                },
                channels: 2
            })
        );
        // As a URL encoder writes them (URLSearchParams does): read the same as the literal form.
        assert_eq!(
            asked("source=app%3A4242").map(|asked| asked.key.source),
            Ok(SourceId::App(4242))
        );
        let status = |query| asked(query).map_err(|(status, _)| status).err();
        assert_eq!(
            status("source=output&exclude=1%2C2"),
            Some(StatusCode::NOT_IMPLEMENTED)
        );
        assert_eq!(
            asked("source=mic%3Ausb-microphone-3f2a1c").map(|asked| asked.key.source.to_string()),
            Ok("mic:usb-microphone-3f2a1c".to_owned())
        );
        assert_eq!(status("source=speakers"), Some(StatusCode::NOT_FOUND));
        assert_eq!(
            status("source=mic:Usb-Mic-3f2a1c"),
            Some(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            status("source=output:speakers-3f2a1c&exclude=4"),
            Some(StatusCode::BAD_REQUEST),
            "only the default output leaves a program out"
        );
        assert_eq!(status("channels=2"), Some(StatusCode::NOT_FOUND));
        assert_eq!(
            status("source=output&channels=6"),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            status("source=mic&exclude=1"),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            status("source=output&exclude=x"),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            status("source=output&exclude=1,2"),
            Some(StatusCode::NOT_IMPLEMENTED)
        );
    }
}
