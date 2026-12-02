//! Windows' sound, through cast-win's WASAPI sources: what the computer plays is loopback of the default output
//! ([`wa::Loopback`]), or with a program left out, process loopback of everything but its tree; the microphone is the
//! default capture device ([`wa::Microphone`]); one program's sound is process loopback of its tree alone. Process
//! loopback is Windows 10 2004 (build 19041) and later: before it, programs are not listed and leaving one out is 501.
//! The labels are the default devices' own names, looked up again when a source reopens, so headphones plugged in
//! are said as `device-changed`.
//!
//! Each active output and microphone ([`wa::endpoints`]) is a source of its own, `output:<endpoint>` (loopback of that
//! output) and `mic:<endpoint>` (capture of that microphone), opened by its Windows id whatever the default. One that
//! is unplugged or disabled fails its read and every open after, so its streams end `lost`.
//!
//! Every source keeps [`HEARING_BACKLOG_MS`] of sound for a capture thread the computer stops scheduling a while, where
//! the screen's sound keeps cast-win's 100 ms; what runs over that is lost and the capture's timeline says so.

use cast_core::audio::AudioSource;

use cast_win::audio as wa;

use super::platform::{Listed, Opened, Refused, Sounds};
use super::{EndpointId, HEARING_BACKLOG_MS, SourceId};

pub struct Windows;

const OUTPUT_LABEL: &str = "Speakers";
const MIC_LABEL: &str = "Microphone";

fn boxed(source: impl AudioSource) -> Box<dyn AudioSource> {
    Box::new(source)
}

/// The source id of each active device of `flow`, with the device.
fn endpoints(flow: wa::Flow) -> Vec<(SourceId, wa::AudioEndpoint)> {
    wa::endpoints(flow)
        .into_iter()
        .map(|device| {
            let endpoint = EndpointId::of(&device.label, &device.id);
            let id = match flow {
                wa::Flow::Render => SourceId::OutputAt(endpoint),
                wa::Flow::Capture => SourceId::MicAt(endpoint),
            };
            (id, device)
        })
        .collect()
}

/// The device `id` names, if it is connected now.
fn endpoint(flow: wa::Flow, id: &SourceId) -> Result<wa::AudioEndpoint, Refused> {
    endpoints(flow)
        .into_iter()
        .find(|(found, _)| found == id)
        .map(|(_, device)| device)
        .ok_or_else(|| {
            Refused::NoSuch(format!(
                "no {} called {} is connected to this computer",
                match flow {
                    wa::Flow::Render => "output",
                    wa::Flow::Capture => "microphone",
                },
                id.endpoint().map(|e| e.to_string()).unwrap_or_default()
            ))
        })
}

impl Sounds for Windows {
    fn backend(&self) -> bool {
        true
    }

    fn list(&self, apps: bool) -> Vec<Listed> {
        let mut listed = vec![
            match wa::default_device_label(wa::Flow::Render) {
                Some(label) => Listed::available(SourceId::Output, label),
                None => Listed::unavailable(
                    SourceId::Output,
                    OUTPUT_LABEL.into(),
                    "this computer has no sound output".into(),
                ),
            },
            match wa::default_device_label(wa::Flow::Capture) {
                Some(label) => Listed::available(SourceId::Mic, label),
                None => Listed::unavailable(
                    SourceId::Mic,
                    MIC_LABEL.into(),
                    "this computer has no microphone".into(),
                ),
            },
        ];
        for flow in [wa::Flow::Render, wa::Flow::Capture] {
            listed.extend(
                endpoints(flow)
                    .into_iter()
                    .map(|(id, device)| Listed::endpoint(id, device.label, device.is_default)),
            );
        }
        if apps && wa::process_loopback_supported() {
            let own = std::process::id();
            listed.extend(
                wa::sessions()
                    .into_iter()
                    .filter(|session| session.pid != 0 && session.pid != own)
                    .map(|session| Listed {
                        id: SourceId::App(session.pid),
                        label: if session.display_name.is_empty() {
                            session.process.clone()
                        } else {
                            session.display_name.clone()
                        },
                        process: (!session.process.is_empty()).then_some(session.process),
                        is_default: false,
                        available: true,
                        reason: None,
                    }),
            );
        }
        listed
    }

    fn open(&self, id: &SourceId, exclude: Option<u32>) -> Result<Opened, Refused> {
        let needs_process_loopback = || {
            if wa::process_loopback_supported() {
                Ok(())
            } else {
                Err(Refused::NotHere(
                    "hearing one program alone, or all but one, needs Windows 10 version 2004 or later".into(),
                ))
            }
        };
        match *id {
            SourceId::Output => {
                let label = wa::default_device_label(wa::Flow::Render).ok_or_else(|| {
                    Refused::Unavailable("this computer has no sound output".into())
                })?;
                let source = match exclude {
                    None => boxed(wa::Loopback::new().with_backlog_ms(HEARING_BACKLOG_MS)),
                    Some(pid) => {
                        needs_process_loopback()?;
                        boxed(
                            wa::ProcessLoopback::new(pid, wa::LoopbackMode::ExcludeTree)
                                .with_backlog_ms(HEARING_BACKLOG_MS),
                        )
                    }
                };
                Ok(Opened {
                    source,
                    label,
                    relabel: Some(Box::new(|| wa::default_device_label(wa::Flow::Render))),
                })
            }
            SourceId::Mic => {
                let label = wa::default_device_label(wa::Flow::Capture).ok_or_else(|| {
                    Refused::Unavailable("this computer has no microphone".into())
                })?;
                Ok(Opened {
                    source: boxed(wa::Microphone::new().with_backlog_ms(HEARING_BACKLOG_MS)),
                    label,
                    relabel: Some(Box::new(|| wa::default_device_label(wa::Flow::Capture))),
                })
            }
            SourceId::OutputAt(_) => {
                let device = endpoint(wa::Flow::Render, id)?;
                Ok(Opened {
                    source: boxed(wa::Loopback::of(device.id).with_backlog_ms(HEARING_BACKLOG_MS)),
                    label: device.label,
                    relabel: None,
                })
            }
            SourceId::MicAt(_) => {
                let device = endpoint(wa::Flow::Capture, id)?;
                Ok(Opened {
                    source: boxed(
                        wa::Microphone::of(device.id).with_backlog_ms(HEARING_BACKLOG_MS),
                    ),
                    label: device.label,
                    relabel: None,
                })
            }
            SourceId::App(pid) => {
                needs_process_loopback()?;
                let Some(session) = wa::sessions()
                    .into_iter()
                    .find(|session| session.pid == pid)
                else {
                    return Err(Refused::NoSuch(format!(
                        "no program with process id {pid} has sound on this computer"
                    )));
                };
                Ok(Opened {
                    source: boxed(
                        wa::ProcessLoopback::new(pid, wa::LoopbackMode::IncludeTree)
                            .with_backlog_ms(HEARING_BACKLOG_MS),
                    ),
                    label: if session.display_name.is_empty() {
                        session.process
                    } else {
                        session.display_name
                    },
                    relabel: None,
                })
            }
        }
    }
}
