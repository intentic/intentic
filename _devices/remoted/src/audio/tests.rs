//! The hub and the stream route against a source of our own: one capture shared by every reader, the frames a reader
//! gets, the person's pause, a switch turned off, and the status the machine agent reads.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bytes::{Buf, Bytes, BytesMut};
use cast_core::audio::AudioSource;
use http::StatusCode;
use http_body_util::{BodyExt, Either};
use tokio::sync::{Notify, watch};

use super::platform::{Listed, Opened, Refused, Sounds};
use super::route::{self, Frames};
use super::{Inbox, Packet, QUEUE_PACKETS, Reader, SourceId};
use crate::config::{Allow, Config, UplinkConfig};
use crate::daemon::Daemon;
use crate::media::Screens;
use crate::media::platform::Unsupported;
use crate::status::Status;

/// A tone, read in real time: 10 ms a read; while `gone`, its device is unplugged and neither reads nor opens.
struct Tone {
    t: usize,
    opens: Arc<AtomicUsize>,
    open: Arc<AtomicUsize>,
    gone: Arc<AtomicBool>,
}

impl AudioSource for Tone {
    fn open(&mut self) -> Result<(), String> {
        if self.gone.load(Ordering::SeqCst) {
            return Err("the device is gone".into());
        }
        self.opens.fetch_add(1, Ordering::SeqCst);
        self.open.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        std::thread::sleep(Duration::from_millis(10));
        if self.gone.load(Ordering::SeqCst) {
            return Err("the device is gone".into());
        }
        for pair in pcm.as_chunks_mut::<2>().0 {
            let v = ((self.t as f32 * 0.05).sin() * 6000.0) as i16;
            pair.fill(v);
            self.t += 1;
        }
        Ok(())
    }
    fn close(&mut self) {
        self.open.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Default)]
struct Fake {
    /// Every open of a source, and the sources open now.
    opens: Arc<AtomicUsize>,
    open: Arc<AtomicUsize>,
    refuse: Mutex<Option<Refused>>,
    /// The device unplugged: every source opened from here fails to read and to open again.
    gone: Arc<AtomicBool>,
}

impl Sounds for Fake {
    fn backend(&self) -> bool {
        true
    }
    fn list(&self, apps: bool) -> Vec<Listed> {
        let mut listed = vec![
            Listed::available(SourceId::Output, "Speakers".into()),
            Listed::unavailable(
                SourceId::Mic,
                "Microphone".into(),
                "this computer has no microphone".into(),
            ),
        ];
        if apps {
            listed.push(Listed {
                id: SourceId::App(42),
                label: "Teams".into(),
                process: Some("Teams.exe".into()),
                available: true,
                reason: None,
            });
        }
        listed
    }
    fn open(&self, _id: &SourceId, _exclude: Option<u32>) -> Result<Opened, Refused> {
        if let Some(refused) = self.refuse.lock().unwrap().clone() {
            return Err(refused);
        }
        Ok(Opened {
            source: Box::new(Tone {
                t: 0,
                opens: self.opens.clone(),
                open: self.open.clone(),
                gone: self.gone.clone(),
            }),
            label: "Speakers".into(),
            relabel: None,
        })
    }
}

fn uplink(id: &str, allow: Allow) -> UplinkConfig {
    UplinkConfig {
        id: id.into(),
        url: "http://127.0.0.1:1".into(),
        device: "dev".into(),
        uplink_token: "t".into(),
        media_key: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc".into(),
        allow,
        generation: 1,
        ice_servers: None,
    }
}

const HEAR: Allow = Allow {
    view: false,
    control: false,
    terminal: false,
    hear_output: true,
    hear_mic: false,
};

fn daemon(uplinks: Vec<UplinkConfig>) -> (Arc<Daemon>, Arc<Fake>, watch::Sender<Config>) {
    let (sender, config) = watch::channel(Config {
        uplinks,
        ..Config::default()
    });
    let fake = Arc::new(Fake::default());
    let daemon = Daemon::with_platforms(
        Arc::new(Status::default()),
        config,
        Screens::new(Arc::new(Unsupported), Duration::from_secs(1)),
        fake.clone(),
    );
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

    /// The next frame's type and payload; None once the body ended.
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

    /// Frames until one of `kind`, which is answered; the others are dropped.
    async fn until(&mut self, kind: u8) -> Bytes {
        loop {
            let (got, payload) = self.next().await.expect("the stream ended first");
            if got == kind {
                return payload;
            }
        }
    }
}

fn json(payload: &Bytes) -> serde_json::Value {
    serde_json::from_slice(payload).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_readers_share_one_capture_each_hears_its_channels_and_the_status_lists_them() {
    let (daemon, fake, _config) = daemon(vec![uplink("a", HEAR), uplink("b", HEAR)]);
    let mut mono = Stream::open(&daemon, "a", "source=output").await;
    let (kind, hello) = mono.next().await.unwrap();
    assert_eq!(kind, 1);
    let hello = json(&hello);
    assert_eq!(hello["channels"], 1);
    assert_eq!(hello["source"], "output");
    assert_eq!(hello["label"], "Speakers");
    assert_eq!(hello["sampleRate"], 48000);
    assert!(hello["clock"]["monoNs"].is_string());
    let mut stereo = Stream::open(&daemon, "b", "source=output&channels=2").await;
    assert_eq!(json(&stereo.until(1).await)["channels"], 2);
    let first = mono.until(2).await;
    let (seq, mono_ns) = (
        first.slice(..8),
        u64::from_le_bytes(first[8..16].try_into().unwrap()),
    );
    assert_eq!(&seq[..], &0_u64.to_le_bytes());
    assert_eq!(first[16] & 0b100, 0, "a mono packet");
    let next = mono.until(2).await;
    assert_eq!(
        &next[..8],
        &1_u64.to_le_bytes(),
        "seq counts the packets sent"
    );
    assert!(u64::from_le_bytes(next[8..16].try_into().unwrap()) > mono_ns);
    assert_eq!(stereo.until(2).await[16] & 0b100, 0b100, "a stereo packet");
    assert_eq!(fake.opens.load(Ordering::SeqCst), 1, "one capture for both");
    let line = daemon.status.line();
    assert_eq!(line.listening.len(), 1);
    assert_eq!(line.listening[0].source, "output");
    let uplinks: Vec<&str> = line.listening[0]
        .readers
        .iter()
        .map(|r| r.uplink.as_str())
        .collect();
    assert_eq!(uplinks, ["a", "b"]);
    assert_eq!(daemon.hearing.listeners().get(&SourceId::Output), Some(&2));
    // Both readers gone: the capture closes and leaves the status.
    drop(mono);
    drop(stereo);
    tokio::time::timeout(Duration::from_secs(3), async {
        while fake.open.load(Ordering::SeqCst) > 0 || !daemon.status.line().listening.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the capture closes once nobody reads it");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pause_closes_the_capture_and_sends_nothing_until_it_lifts_and_a_switch_turned_off_ends_the_stream()
 {
    let (daemon, fake, config) = daemon(vec![uplink("a", HEAR)]);
    let mut stream = Stream::open(&daemon, "a", "source=output").await;
    stream.until(2).await;
    config.send_modify(|config| config.paused = true);
    assert_eq!(
        json(&stream.until(4).await),
        serde_json::json!({"kind": "paused"})
    );
    // Nothing at all while paused, ticks included, and the source closed.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(
        fake.open.load(Ordering::SeqCst),
        0,
        "nothing is captured while paused"
    );
    config.send_modify(|config| config.paused = false);
    let (kind, payload) = stream.next().await.unwrap();
    assert_eq!(
        (kind, json(&payload)),
        (4, serde_json::json!({"kind": "resumed"}))
    );
    stream.until(2).await;
    assert_eq!(
        fake.opens.load(Ordering::SeqCst),
        2,
        "opened again on resume"
    );
    config.send_modify(|config| config.uplinks[0].allow.hear_output = false);
    assert_eq!(
        json(&stream.until(5).await),
        serde_json::json!({"reason": "revoked"})
    );
    assert!(stream.next().await.is_none(), "the body ends after `end`");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_source_that_fails_as_its_last_reader_leaves_is_retired_and_the_next_stream_captures_it_afresh()
 {
    let (daemon, fake, _config) = daemon(vec![uplink("a", HEAR)]);
    let mut stream = Stream::open(&daemon, "a", "source=output").await;
    stream.until(2).await;
    // The device goes (unplugged, the sound server restarting): the capture tries it again a second apart, and its only
    // reader leaves meanwhile.
    fake.gone.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(200)).await;
    drop(stream);
    // Hang bounds, far above the reopen's one second between tries.
    tokio::time::timeout(Duration::from_secs(10), async {
        while !daemon.status.line().listening.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the capture leaves the status once nobody reads it");
    // Back: the next stream hears sound from a capture of its own, not ticks from the one that stopped.
    fake.gone.store(false, Ordering::SeqCst);
    let mut again = Stream::open(&daemon, "a", "source=output").await;
    tokio::time::timeout(Duration::from_secs(10), again.until(2))
        .await
        .expect("the next stream hears sound");
    assert_eq!(fake.opens.load(Ordering::SeqCst), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stream_is_refused_with_its_switch_off_or_its_source_missing_and_listed_by_what_this_uplink_may_hear()
 {
    let (daemon, fake, _config) = daemon(vec![uplink("a", HEAR)]);
    let answer = route::stream(&daemon, "a", "source=mic").await;
    assert_eq!(answer.status(), StatusCode::FORBIDDEN);
    let Either::Left(body) = answer.into_body() else {
        panic!("a JSON refusal");
    };
    let body = json(&body.collect().await.unwrap().to_bytes());
    assert_eq!(body["switch"], "hearMic");
    *fake.refuse.lock().unwrap() = Some(Refused::NoSuch("no program 9".into()));
    assert_eq!(
        route::stream(&daemon, "a", "source=app:9").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        route::stream(&daemon, "gone", "source=output")
            .await
            .status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    let listed = route::sources(&daemon, "a").await;
    let listed = json(&listed.into_body().collect().await.unwrap().to_bytes());
    assert_eq!(
        listed,
        serde_json::json!({"sources": [
            {"id": "output", "kind": "output", "label": "Speakers", "available": true, "granted": true, "listeners": 0},
            {"id": "mic", "kind": "mic", "label": "Microphone", "available": false, "granted": false, "listeners": 0,
             "reason": "this computer has no microphone"},
            {"id": "app:42", "kind": "app", "label": "Teams", "pid": 42, "process": "Teams.exe", "available": true,
             "granted": true, "listeners": 0},
        ]})
    );
    // Without hearOutput, no program is listed.
    let (daemon, _, _) = self::daemon(vec![uplink(
        "a",
        Allow {
            hear_mic: true,
            ..Allow::default()
        },
    )]);
    let listed = json(
        &route::sources(&daemon, "a")
            .await
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    );
    assert_eq!(listed["sources"].as_array().unwrap().len(), 2);
}

#[test]
fn a_source_id_is_the_contracts_and_nothing_else() {
    assert_eq!(SourceId::parse("output"), Some(SourceId::Output));
    assert_eq!(SourceId::parse("mic"), Some(SourceId::Mic));
    assert_eq!(SourceId::parse("app:4242"), Some(SourceId::App(4242)));
    assert_eq!(SourceId::App(4242).to_string(), "app:4242");
    for refused in [
        "",
        "app:",
        "app:0",
        "app:012",
        "app:-1",
        "app:12a",
        "app:99999999999",
        "Output",
        "app:4294967296",
    ] {
        assert_eq!(SourceId::parse(refused), None, "{refused}");
    }
    assert_eq!(
        SourceId::parse("app:4294967295"),
        Some(SourceId::App(u32::MAX))
    );
}

#[test]
fn a_program_is_heard_under_what_the_computer_plays_and_the_microphone_under_its_own() {
    let allow = Allow {
        hear_output: true,
        ..Allow::default()
    };
    assert!(SourceId::App(7).kind().switch().on(&allow));
    assert!(SourceId::Output.kind().switch().on(&allow));
    assert!(!SourceId::Mic.kind().switch().on(&allow));
    assert_eq!(SourceId::Mic.kind().switch().name(), "hearMic");
}

#[test]
fn a_reader_a_second_behind_loses_its_oldest_packets_and_counts_them() {
    let reader = Reader {
        id: 1,
        uplink: "a".into(),
        channels: 1,
        since: 0,
        inbox: Mutex::new(Inbox::default()),
        wake: Notify::new(),
    };
    for n in 0..(QUEUE_PACKETS as u64 + 3) {
        reader.push(Packet {
            mono_ns: n,
            data: Bytes::new(),
        });
    }
    let inbox = reader.take();
    assert_eq!(inbox.packets.len(), QUEUE_PACKETS);
    assert_eq!(inbox.packets.front().map(|p| p.mono_ns), Some(3));
    assert_eq!(inbox.dropped_ms, 60);
    assert_eq!(reader.take().dropped_ms, 0);
}
