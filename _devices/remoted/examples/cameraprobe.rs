//! cameraprobe: this computer's cameras through remoted's camera layer, for checking a platform backend on real
//! hardware. Prints what it finds and measures as plain lines; writes the snapshots it takes into `--out`.
//!
//! `cameraprobe [--camera <id>|default] [--control <id>] [--out <dir>] [--seconds N] [--width W]
//! [--only list,controls,snapshot,stream,busy,route]`
//!
//! - `list`: every camera with its kind and availability, and each available one's native formats and controls.
//! - `controls`: one control of the camera (`--control <id>`, else brightness) read, set a step away, read back, and set
//!   back as it was (its auto mode too).
//! - `snapshot`: the camera started, its first frames discarded while exposure settles, one frame taken and stopped;
//!   the JPEG written to `--out` and decoded back: its size, mean brightness, spread, not one flat colour.
//! - `stream`: N seconds (3) read straight off the device: frames a second, frames missing by their timestamps, and a
//!   few frames decoded the same way.
//! - `route`: the same through remoted's own routes and hub (`/camera/list`, a stream's frames with their `seq`, a
//!   snapshot, a control set and put back), against the real camera, as a sandbox would see it.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use remoted::camera::{self, Asked, Cameras, Device, Kind, Setting, choose, jpeg};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |k: &str| {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let only = arg("--only");
    let wanted = |step: &str| {
        only.as_deref()
            .is_none_or(|only| only.split(',').any(|s| s == step))
    };
    let out = PathBuf::from(arg("--out").unwrap_or_else(|| ".".into()));
    let seconds: f64 = arg("--seconds").and_then(|s| s.parse().ok()).unwrap_or(3.0);
    let width: Option<u32> = arg("--width").and_then(|s| s.parse().ok());
    let cameras = camera::platform();
    println!("backend: {}", cameras.backend());

    let listed = cameras.list();
    for camera in &listed {
        println!(
            "camera {} {:?} kind={:?} available={} reason={:?}",
            camera.id, camera.label, camera.kind, camera.available, camera.reason
        );
    }
    let asked_id = arg("--camera").unwrap_or_else(|| "default".into());
    let Some(chosen) = (if asked_id == "default" {
        listed.iter().find(|c| c.available && c.kind == Kind::Color)
    } else {
        listed.iter().find(|c| c.id == asked_id)
    }) else {
        println!("no camera {asked_id} to probe");
        return;
    };
    println!("probing {} ({})", chosen.id, chosen.label);

    if wanted("list") {
        for camera in listed.iter().filter(|c| c.available) {
            let opened = Instant::now();
            let mut device = match cameras.open(&camera.id) {
                Ok(device) => device,
                Err(e) => {
                    println!("  {}: open refused: {e:?}", camera.id);
                    continue;
                }
            };
            match device.formats() {
                Ok(formats) => {
                    println!(
                        "  {}: {} formats (opened in {} ms), default {:?}",
                        camera.id,
                        formats.list.len(),
                        opened.elapsed().as_millis(),
                        formats.default
                    );
                    for format in &formats.list {
                        println!(
                            "    {}x{} {} fps {:?}",
                            format.width, format.height, format.fps, format.encoding
                        );
                    }
                }
                Err(e) => println!("  {}: formats failed: {e}", camera.id),
            }
            match device.controls() {
                Ok(controls) => {
                    for c in controls {
                        println!(
                            "    control {} ({}) {:?} {}..{} step {} default {} value {} auto {}/{} unit {:?} options {:?}",
                            c.id,
                            c.label,
                            c.kind,
                            c.min,
                            c.max,
                            c.step,
                            c.default,
                            c.value,
                            c.auto_capable,
                            c.auto,
                            c.unit,
                            c.options.map(|o| o
                                .into_iter()
                                .map(|o| format!("{}={}", o.value, o.label))
                                .collect::<Vec<_>>())
                        );
                    }
                }
                Err(e) => println!("  {}: controls failed: {e}", camera.id),
            }
        }
    }

    if wanted("controls") {
        probe_controls(&cameras, &chosen.id, arg("--control").as_deref());
    }
    if wanted("snapshot") {
        snapshot(&cameras, &chosen.id, width, &out);
    }
    if wanted("stream") {
        stream(&cameras, &chosen.id, width, seconds);
    }
    if wanted("busy") {
        busy(&cameras, &chosen.id);
    }
    if wanted("route") {
        route(cameras.clone(), &chosen.id, width, seconds, &out);
    }
}

fn probe_controls(cameras: &Arc<dyn Cameras>, id: &str, named: Option<&str>) {
    let mut device = match cameras.open(id) {
        Ok(device) => device,
        Err(e) => return println!("controls: open refused: {e:?}"),
    };
    let controls = device.controls().unwrap_or_default();
    let preferred: Vec<&str> = match named {
        Some(id) => vec![id],
        None => vec!["brightness", "contrast", "saturation", "sharpness"],
    };
    let Some(control) = preferred
        .iter()
        .find_map(|id| controls.iter().find(|c| c.id == *id))
        .or_else(|| controls.iter().find(|c| c.max > c.min))
        .cloned()
    else {
        return println!("controls: none to try");
    };
    let to = if control.value + control.step <= control.max {
        control.value + control.step
    } else {
        control.value - control.step
    };
    println!(
        "controls: {} is {} (auto {}); setting {to}",
        control.id, control.value, control.auto
    );
    let set = camera::apply(&mut *device, &[(control.id.clone(), Setting::Value(to))]);
    let after = set
        .as_ref()
        .ok()
        .and_then(|cs| cs.iter().find(|c| c.id == control.id).map(|c| c.value));
    println!(
        "controls: after the set {} reads {after:?} ({})",
        control.id,
        if after == Some(to) {
            "taken"
        } else {
            "NOT taken"
        }
    );
    let mut back = vec![(control.id.clone(), Setting::Value(control.value))];
    if control.auto {
        back.push((control.id.clone(), Setting::Auto));
    }
    let restored = camera::apply(&mut *device, &back);
    let now = restored.as_ref().ok().and_then(|cs| {
        cs.iter()
            .find(|c| c.id == control.id)
            .map(|c| (c.value, c.auto))
    });
    println!(
        "controls: set back, {} reads {now:?} ({})",
        control.id,
        if now.map(|(v, _)| v) == Some(control.value) {
            "restored"
        } else {
            "NOT restored"
        }
    );
    // One out of range: refused by name, nothing changed.
    let refused = camera::apply(
        &mut *device,
        &[(
            control.id.clone(),
            Setting::Value(control.max + control.step),
        )],
    );
    println!(
        "controls: out of range answered {refused:?}",
        refused = refused.err()
    );
}

/// Size, brightness and spread of a JPEG decoded back.
fn stats(jpeg: &[u8]) -> String {
    let mut decoder = jpeg_decoder::Decoder::new(jpeg);
    let pixels = match decoder.decode() {
        Ok(pixels) => pixels,
        Err(e) => return format!("DOES NOT DECODE: {e}"),
    };
    let info = decoder.info().expect("decoded");
    let luma: Vec<f64> = match info.pixel_format {
        jpeg_decoder::PixelFormat::L8 => pixels.iter().map(|&p| f64::from(p)).collect(),
        jpeg_decoder::PixelFormat::RGB24 => pixels
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| 0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]))
            .collect(),
        other => return format!("{}x{} {other:?}", info.width, info.height),
    };
    let n = luma.len() as f64;
    let mean = luma.iter().sum::<f64>() / n;
    let spread = (luma.iter().map(|l| (l - mean).powi(2)).sum::<f64>() / n).sqrt();
    let (min, max) = luma
        .iter()
        .fold((255.0_f64, 0.0_f64), |(lo, hi), &l| (lo.min(l), hi.max(l)));
    format!(
        "{}x{} {:?} {} bytes, mean luma {mean:.1}, spread {spread:.1}, range {min:.0}..{max:.0}{}",
        info.width,
        info.height,
        info.pixel_format,
        jpeg.len(),
        if spread < 2.0 {
            " FLAT"
        } else if mean < 8.0 {
            " BLACK"
        } else {
            ""
        }
    )
}

fn start(
    cameras: &Arc<dyn Cameras>,
    id: &str,
    width: Option<u32>,
) -> Option<(Box<dyn Device>, camera::Format)> {
    let mut device = match cameras.open(id) {
        Ok(device) => device,
        Err(e) => {
            println!("{id}: open refused: {e:?}");
            return None;
        }
    };
    let formats = device.formats().ok()?;
    let format = choose::choose(
        &formats,
        &Asked {
            width,
            ..Asked::default()
        },
    )?;
    let started = Instant::now();
    match device.start(&format) {
        Ok(format) => {
            println!(
                "{id}: started {format:?} in {} ms",
                started.elapsed().as_millis()
            );
            Some((device, format))
        }
        Err(e) => {
            println!("{id}: start refused: {e:?}");
            None
        }
    }
}

fn snapshot(cameras: &Arc<dyn Cameras>, id: &str, width: Option<u32>, out: &Path) {
    let Some((mut device, _)) = start(cameras, id, width) else {
        return;
    };
    let began = Instant::now();
    let mut first: Option<u64> = None;
    let mut discarded = 0;
    let shot = loop {
        if began.elapsed() > Duration::from_secs(8) {
            break None;
        }
        match device.read() {
            Ok(Some(shot)) => {
                let settled_from =
                    *first.get_or_insert(shot.mono_ns) + camera::SETTLE.as_nanos() as u64;
                if shot.mono_ns >= settled_from {
                    break Some(shot);
                }
                discarded += 1;
            }
            Ok(None) => {}
            Err(e) => {
                println!("{id}: read failed: {e:?}");
                break None;
            }
        }
    };
    device.stop();
    let Some(shot) = shot else {
        return println!("{id}: no settled frame within 8 s");
    };
    let encoded = Instant::now();
    match jpeg::encode(&shot.image, 85) {
        Ok(bytes) => {
            let path = out.join(format!("snapshot-{id}.jpg"));
            std::fs::write(&path, &bytes).expect("the snapshot is written");
            println!(
                "{id}: snapshot after {} ms ({discarded} frames discarded settling), JPEG in {} ms, {} -> {}",
                began.elapsed().as_millis(),
                encoded.elapsed().as_millis(),
                stats(&bytes),
                path.display()
            );
        }
        Err(e) => println!("{id}: the frame did not make a JPEG: {e}"),
    }
}

fn stream(cameras: &Arc<dyn Cameras>, id: &str, width: Option<u32>, seconds: f64) {
    let Some((mut device, format)) = start(cameras, id, width) else {
        return;
    };
    let began = Instant::now();
    let mut stamps = Vec::new();
    let mut samples = Vec::new();
    let mut encode_ms = 0_u128;
    while began.elapsed().as_secs_f64() < seconds {
        match device.read() {
            Ok(Some(shot)) => {
                stamps.push(shot.mono_ns);
                let at = Instant::now();
                let jpeg = jpeg::encode(&shot.image, 80);
                encode_ms += at.elapsed().as_millis();
                if stamps.len() == 1 || stamps.len() % 30 == 0 {
                    samples.push(jpeg);
                }
            }
            Ok(None) => println!("{id}: no frame within a read"),
            Err(e) => {
                println!("{id}: read failed: {e:?}");
                break;
            }
        }
    }
    device.stop();
    let frames = stamps.len();
    if frames < 2 {
        return println!("{id}: {frames} frames in {seconds} s");
    }
    let span = (stamps[frames - 1] - stamps[0]) as f64 / 1e9;
    let mut intervals: Vec<u64> = stamps
        .windows(2)
        .map(|w| w[1].saturating_sub(w[0]))
        .collect();
    intervals.sort_unstable();
    let median_ms = intervals[intervals.len() / 2] as f64 / 1e6;
    let expected = 1.0 / format.fps;
    let mut missing = 0;
    let mut worst = 0.0_f64;
    for pair in stamps.windows(2) {
        let interval = (pair[1].saturating_sub(pair[0])) as f64 / 1e9;
        worst = worst.max(interval);
        let lost = (interval / expected).round() as i64 - 1;
        if lost > 0 && interval > expected * 1.5 {
            missing += lost;
        }
    }
    println!(
        "{id}: {frames} frames in {:.2} s, {:.1} frames/s (asked {}, median interval {median_ms:.1} ms), {missing} missing by timestamp at the asked rate, worst gap {:.0} ms, JPEG {:.1} ms a frame",
        span,
        (frames - 1) as f64 / span,
        format.fps,
        worst * 1000.0,
        encode_ms as f64 / frames as f64
    );
    for (at, sample) in samples.iter().enumerate() {
        match sample {
            Ok(bytes) => println!("{id}: frame sample {at}: {}", stats(bytes)),
            Err(e) => println!("{id}: frame sample {at}: {e}"),
        }
    }
}

/// The camera opened twice at two formats, as two programs would: whether Windows shares it, or refuses the second
/// (which remoted answers 409).
fn busy(cameras: &Arc<dyn Cameras>, id: &str) {
    let Some((mut first, format)) = start(cameras, id, None) else {
        return;
    };
    let _ = first.read();
    let mut second = match cameras.open(id) {
        Ok(device) => device,
        Err(e) => return println!("busy: the second open was refused: {e:?}"),
    };
    let formats = second.formats().unwrap_or_default();
    let other = formats
        .list
        .iter()
        .find(|f| !f.same_picture(&format))
        .copied()
        .unwrap_or(format);
    match second.start(&other) {
        Ok(got) => match second.read() {
            Ok(shot) => println!(
                "busy: a second capture at {got:?} while the first runs at {format:?}: read {}",
                if shot.is_some() { "a frame" } else { "nothing" }
            ),
            Err(e) => {
                println!("busy: a second capture at {got:?} started, its read refused: {e:?}")
            }
        },
        Err(e) => println!("busy: a second capture at {other:?} refused: {e:?}"),
    }
    second.stop();
    first.stop();
}

fn route(cameras: Arc<dyn Cameras>, id: &str, width: Option<u32>, seconds: f64, out: &Path) {
    use bytes::Buf;
    use http_body_util::BodyExt;
    use remoted::config::{Allow, Config, UplinkConfig};
    use remoted::daemon::Daemon;
    use remoted::status::Status;

    let runtime = tokio::runtime::Runtime::new().expect("a runtime");
    runtime.block_on(async move {
        let (_config, watching) = tokio::sync::watch::channel(Config {
            uplinks: vec![UplinkConfig {
                id: "probe".into(),
                url: "http://127.0.0.1:1".into(),
                device: "probe".into(),
                uplink_token: "t".into(),
                media_key: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc".into(),
                allow: Allow {
                    see_camera: true,
                    ..Allow::default()
                },
                generation: 1,
                ice_servers: None,
            }],
            ..Config::default()
        });
        let status = Arc::new(Status::default());
        let daemon = Daemon::with_cameras(
            status.clone(),
            watching,
            remoted::media::Screens::new(Arc::new(remoted::media::platform::Unsupported), Duration::from_secs(1)),
            Arc::new(remoted::audio::platform::Unsupported),
            cameras,
        );
        let body = |answer: http::Response<http_body_util::Full<bytes::Bytes>>| async move {
            let status = answer.status();
            let bytes = answer.into_body().collect().await.unwrap().to_bytes();
            (status, bytes)
        };
        let (code, listed) = body(camera::route::list(&daemon, "probe").await).await;
        let listed: serde_json::Value = serde_json::from_slice(&listed).unwrap();
        for camera in listed["cameras"].as_array().into_iter().flatten() {
            println!(
                "route: list {} kind {} available {} formats {} controls {}",
                camera["id"],
                camera["kind"],
                camera["available"],
                camera["formats"].as_array().map_or(0, Vec::len),
                camera["controls"].as_array().map_or(0, Vec::len)
            );
        }
        println!("route: list answered {code}");
        let query = format!(
            "camera={id}{}",
            width.map(|w| format!("&width={w}")).unwrap_or_default()
        );
        // A stream read for N seconds, its seq checked for holes.
        let answer = camera::route::stream(&daemon, "probe", &query).await;
        println!("route: stream answered {}", answer.status());
        if let http_body_util::Either::Right(mut frames) = answer.into_body() {
            let began = Instant::now();
            let mut held = bytes::BytesMut::new();
            let (mut pictures, mut ticks, mut holes, mut last_seq) = (0_u64, 0, 0_u64, None::<u64>);
            let mut last_jpeg = bytes::Bytes::new();
            'read: while began.elapsed().as_secs_f64() < seconds {
                let Ok(Some(Ok(frame))) = tokio::time::timeout(Duration::from_secs(2), frames.frame()).await else {
                    println!("route: the stream gave nothing for 2 s");
                    break;
                };
                held.extend_from_slice(&frame.into_data().unwrap());
                while held.len() >= 4 {
                    let len = u32::from_le_bytes(held[..4].try_into().unwrap()) as usize;
                    if held.len() < 4 + len {
                        break;
                    }
                    held.advance(4);
                    let frame = held.split_to(len).freeze();
                    match frame[0] {
                        1 => println!("route: hello {}", String::from_utf8_lossy(&frame[1..])),
                        2 => {
                            let seq = u64::from_le_bytes(frame[1..9].try_into().unwrap());
                            if let Some(last) = last_seq {
                                holes += seq.saturating_sub(last + 1);
                            }
                            last_seq = Some(seq);
                            pictures += 1;
                            last_jpeg = frame.slice(17..);
                        }
                        3 => ticks += 1,
                        4 => println!("route: event {}", String::from_utf8_lossy(&frame[1..])),
                        5 => {
                            println!("route: end {}", String::from_utf8_lossy(&frame[1..]));
                            break 'read;
                        }
                        other => println!("route: frame of type {other}"),
                    }
                }
            }
            let line = status.line();
            println!(
                "route: {pictures} frames in {:.1} s ({:.1}/s), {holes} missing by seq, {ticks} ticks; watching {:?}",
                began.elapsed().as_secs_f64(),
                pictures as f64 / began.elapsed().as_secs_f64(),
                line.watching.iter().map(|w| (&w.camera, &w.label, w.readers.len())).collect::<Vec<_>>()
            );
            println!("route: last frame {}", stats(&last_jpeg));
            // A snapshot over the running stream: its newest frame.
            let asked = Instant::now();
            let answer = camera::route::snapshot(&daemon, "probe", &query).await;
            let captured = answer.headers().get("x-intentic-captured").cloned();
            let (code, jpeg) = body(answer).await;
            println!(
                "route: warm snapshot {code} in {} ms, captured {captured:?}, {}",
                asked.elapsed().as_millis(),
                stats(&jpeg)
            );
            // A control set through the running capture, and put back.
            let (_, controls) = body(camera::route::controls(&daemon, "probe", &query).await).await;
            let controls: serde_json::Value = serde_json::from_slice(&controls).unwrap();
            if let Some(brightness) = controls["controls"]
                .as_array()
                .and_then(|cs| cs.iter().find(|c| c["id"] == "brightness"))
            {
                let (value, step, max) = (
                    brightness["value"].as_i64().unwrap(),
                    brightness["step"].as_i64().unwrap(),
                    brightness["max"].as_i64().unwrap(),
                );
                let to = if value + step <= max { value + step } else { value - step };
                let (code, after) = body(
                    camera::route::set_controls(&daemon, "probe", &query, format!(r#"{{"set":{{"brightness":{to}}}}}"#).as_bytes())
                        .await,
                )
                .await;
                let after: serde_json::Value = serde_json::from_slice(&after).unwrap();
                let read = after["controls"].as_array().and_then(|cs| cs.iter().find(|c| c["id"] == "brightness")).map(|c| c["value"].clone());
                println!("route: set brightness {value} -> {to}: {code}, reads {read:?}");
                let (code, _) = body(
                    camera::route::set_controls(&daemon, "probe", &query, format!(r#"{{"set":{{"brightness":{value}}}}}"#).as_bytes())
                        .await,
                )
                .await;
                println!("route: set brightness back to {value}: {code}");
                let (code, refused) = body(
                    camera::route::set_controls(&daemon, "probe", &query, br#"{"set":{"brightness":99999}}"#).await,
                )
                .await;
                println!("route: brightness 99999 answered {code} {}", String::from_utf8_lossy(&refused));
            }
            drop(frames);
        }
        // Closed once nobody reads: the light off.
        let closed = Instant::now();
        while !status.line().watching.is_empty() && closed.elapsed() < Duration::from_secs(5) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        println!("route: the capture closed {} ms after the last reader left", closed.elapsed().as_millis());
        // A cold snapshot: started, settled, one frame, stopped.
        let asked = Instant::now();
        let (code, jpeg) = body(camera::route::snapshot(&daemon, "probe", &query).await).await;
        let path = out.join(format!("route-snapshot-{id}.jpg"));
        if code == http::StatusCode::OK {
            std::fs::write(&path, &jpeg).expect("the snapshot is written");
        }
        println!(
            "route: cold snapshot {code} in {} ms, {} -> {}",
            asked.elapsed().as_millis(),
            stats(&jpeg),
            path.display()
        );
        let closed = Instant::now();
        while !status.line().watching.is_empty() && closed.elapsed() < Duration::from_secs(5) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        println!("route: closed again {} ms later", closed.elapsed().as_millis());
    });
}
