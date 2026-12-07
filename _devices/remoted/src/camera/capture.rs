//! One capture's thread: starts its camera in the format chosen, reads frame after frame, makes each a JPEG once per
//! quality its readers asked for (a camera's own JPEG once for all), and puts it in every reader's slot without ever
//! waiting for one. Between frames it answers what was asked of the device (its formats and controls, a control set).
//! While the person at the computer has paused, the camera is stopped (its light off); a camera that fails is started
//! again a few times a second apart before its readers hear `lost`. It ends once nobody reads it.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use bytes::Bytes;

use super::platform::{Device, Encoding, Format, Image, Refused};
use super::wire::{self, End, EndReason, Event};
use super::{
    Ask, Capture, Described, Opened, Opening, Picture, Reader, SETTLE, Seeing, apply, jpeg,
};

/// How many times, a second apart, a failed camera is started again before its readers hear `lost`.
const REOPEN_TRIES: u32 = 5;

/// How long a camera may take to hand over its first frame before the stream is answered anyway: a camera in the dark
/// is slow to start, and the stream's ticks say it lives.
const FIRST_FRAME_PATIENCE: Duration = Duration::from_secs(3);

pub(super) fn spawn(seeing: Arc<Seeing>, capture: Arc<Capture>, opened: Opened) {
    let (on_thread, held) = (capture.clone(), seeing.clone());
    let started = std::thread::Builder::new()
        .name(format!("see-{}", capture.camera))
        .spawn(move || run(&held, &on_thread, opened));
    if let Err(e) = started {
        capture
            .opening
            .send_replace(Opening::Failed(Refused::Unavailable(format!(
                "the capture thread did not start: {e}"
            ))));
        seeing.retire(&capture, true);
    }
}

/// What came of starting a camera again.
enum Restarted {
    Started,
    /// The person paused meanwhile: it stays stopped.
    Paused,
    /// Nobody reads it any more.
    Idle,
    Lost(String),
}

fn run(seeing: &Arc<Seeing>, capture: &Arc<Capture>, opened: Opened) {
    let Opened {
        mut device,
        format: asked,
        ..
    } = opened;
    let name = capture.camera.clone();
    // The person may have paused between the stream's ask and now: the camera is not started until it lifts.
    let mut running = false;
    if !seeing.paused() {
        match device.start(&asked) {
            Ok(format) => {
                *capture.format.lock().expect("capture poisoned") = format;
                running = true;
            }
            Err(refused) => {
                log::warn!(
                    "seeing {name}: the camera did not start: {}",
                    refused.words()
                );
                // Out of the hub and the status before the failure is told: the stream answering it finds it gone.
                seeing.retire(capture, true);
                capture.opening.send_replace(Opening::Failed(refused));
                return;
            }
        }
    }
    if running {
        log::info!(
            "seeing {name}: capturing {:?} at {}",
            capture.label,
            describe(&capture.format())
        );
    }
    let started = Instant::now();
    let mut announced = !running;
    if announced {
        capture.opening.send_replace(Opening::Open);
    }
    let mut seq = 0_u64;
    let mut first_frame = true;
    let end = loop {
        answer(&mut *device, capture);
        if seeing.retire(capture, false) {
            break None;
        }
        if seeing.paused() {
            if running {
                device.stop();
                running = false;
                log::info!("seeing {name}: paused by the person at this computer");
            }
            seeing.wait_out_pause(capture);
            continue;
        }
        if !running {
            match restart(&mut *device, seeing, capture) {
                Restarted::Started => running = true,
                Restarted::Paused => continue,
                // Out of the hub and the status, as the loop's own look retires it.
                Restarted::Idle if seeing.retire(capture, false) => break None,
                Restarted::Idle => continue,
                Restarted::Lost(e) => break Some(End::new(EndReason::Lost, Some(e))),
            }
            first_frame = true;
            continue;
        }
        let shot = match device.read() {
            Ok(shot) => shot,
            Err(refused) if !announced => {
                log::warn!(
                    "seeing {name}: the camera did not start: {}",
                    refused.words()
                );
                capture.opening.send_replace(Opening::Failed(refused));
                device.stop();
                seeing.retire(capture, true);
                return;
            }
            Err(refused) => {
                log::warn!("seeing {name}: {}; starting it again", refused.words());
                device.stop();
                running = false;
                continue;
            }
        };
        let Some(shot) = shot else {
            if !announced && started.elapsed() >= FIRST_FRAME_PATIENCE {
                announced = true;
                capture.opening.send_replace(Opening::Open);
            }
            continue;
        };
        seq += 1;
        if first_frame {
            first_frame = false;
            capture
                .settled_from
                .store(shot.mono_ns + SETTLE.as_nanos() as u64, Ordering::SeqCst);
        }
        if !announced {
            announced = true;
            capture.opening.send_replace(Opening::Open);
        }
        let readers = capture.readers();
        if let Err(e) = hand_out(capture, &readers, seq, shot.mono_ns, &shot.image) {
            // One frame the camera garbled (cut short, not a JPEG): dropped, and its seq left as a gap.
            log::debug!("seeing {name}: frame {seq} dropped: {e}");
        }
    };
    if running {
        device.stop();
    }
    // Questions left unanswered: their askers open the device themselves.
    drop(capture.take_asks());
    if let Some(end) = end {
        log::warn!(
            "seeing {name}: ended ({:?}{})",
            end.reason,
            end.message
                .as_deref()
                .map(|m| format!(": {m}"))
                .unwrap_or_default()
        );
        seeing.retire(capture, true);
        for reader in capture.readers() {
            reader.end(end.clone());
        }
    }
    log::info!("seeing {name}: capture closed");
}

fn describe(format: &Format) -> String {
    format!(
        "{}x{} {} fps {}",
        format.width,
        format.height,
        format.fps,
        match format.encoding {
            Encoding::Mjpeg => "MJPEG",
            Encoding::Raw => "raw",
        }
    )
}

/// One frame to every reader: the camera's own JPEG (its tables made whole) for all, or a JPEG encoded once per
/// quality among them. The first made is kept as the capture's newest, for a snapshot.
fn hand_out(
    capture: &Capture,
    readers: &[Arc<Reader>],
    seq: u64,
    mono_ns: u64,
    image: &Image,
) -> Result<(), String> {
    let mut made: Vec<(u8, Bytes)> = Vec::new();
    let mut make = |quality: u8| -> Result<Bytes, String> {
        let quality = if matches!(image, Image::Jpeg(_)) {
            0
        } else {
            quality
        };
        if let Some((_, jpeg)) = made.iter().find(|(q, _)| *q == quality) {
            return Ok(jpeg.clone());
        }
        let jpeg = Bytes::from(jpeg::encode(image, quality)?);
        if !wire::fits(jpeg.len()) {
            return Err(format!(
                "a frame of {} bytes is too large to send",
                jpeg.len()
            ));
        }
        made.push((quality, jpeg.clone()));
        Ok(jpeg)
    };
    let mut newest = None;
    for reader in readers {
        let jpeg = make(reader.quality)?;
        newest.get_or_insert_with(|| jpeg.clone());
        reader.offer(Picture { seq, mono_ns, jpeg });
    }
    let jpeg = match newest {
        Some(jpeg) => jpeg,
        None => make(super::QUALITY_DEFAULT)?,
    };
    *capture.newest.lock().expect("capture poisoned") = Some(Picture { seq, mono_ns, jpeg });
    Ok(())
}

/// What was asked of the device since the last frame, answered.
fn answer(device: &mut dyn Device, capture: &Capture) {
    for ask in capture.take_asks() {
        match ask {
            Ask::Describe(answer) => {
                let described = device.formats().and_then(|formats| {
                    device
                        .controls()
                        .map(|controls| Described { formats, controls })
                });
                let _ = answer.send(described);
            }
            Ask::Set(set, answer) => {
                let _ = answer.send(apply(device, &set));
            }
        }
    }
}

/// Starts a camera that failed or was paused again, a second between tries, in the format it had; another format it
/// comes back in is said to every reader as `format-changed`.
fn restart(device: &mut dyn Device, seeing: &Seeing, capture: &Arc<Capture>) -> Restarted {
    let mut last = String::new();
    let format = capture.format();
    // allow(product-polling): a retry backoff after the camera failed, five tries a second apart, before its streams
    // end `lost` (the contract's promise).
    for attempt in 0..REOPEN_TRIES {
        if attempt > 0 {
            std::thread::sleep(Duration::from_secs(1));
            answer(device, capture);
        }
        if capture.readers().is_empty() {
            return Restarted::Idle;
        }
        if seeing.paused() {
            return Restarted::Paused;
        }
        match device.start(&format) {
            Ok(now) => {
                if !now.same_picture(&format) {
                    log::info!("seeing {}: now {}", capture.camera, describe(&now));
                    *capture.format.lock().expect("capture poisoned") = now;
                    for reader in capture.readers() {
                        reader.tell(Event::FormatChanged {
                            width: now.width,
                            height: now.height,
                            fps: now.fps,
                        });
                    }
                } else {
                    *capture.format.lock().expect("capture poisoned") = now;
                }
                return Restarted::Started;
            }
            Err(refused) => last = refused.words().to_owned(),
        }
    }
    Restarted::Lost(last)
}
