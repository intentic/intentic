//! Linux's sound: the PulseAudio server of the person's session, or PipeWire's pulse server, which answers the same.
//! What the computer plays is the default sink's monitor (`@DEFAULT_MONITOR@`), the microphone the default source
//! (`@DEFAULT_SOURCE@`), both through cast-core's libpulse-simple source, opened at run time. One program's sound is its
//! sink input's monitor, recorded by `parec --monitor-stream` as a child process; without `parec` no program is listed.
//! The labels and the programs come from `pactl -f json` (PulseAudio 16, or pipewire-pulse's); an older pactl, or
//! none, leaves plain labels and no programs. Leaving a program out of what the computer plays has no Pulse
//! equivalent: 501.

use std::collections::VecDeque;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use cast_core::audio::{AudioSource, CHANNELS, FRAME, RATE};
use cast_core::pulse::Pulse;
use serde_json::Value;

use super::SourceId;
use super::platform::{Listed, Opened, Refused, Sounds};

/// The client name the sound server shows (pavucontrol, GNOME's microphone indicator).
const CLIENT: &str = "Intentic";

/// How long one `pactl` may take before it is given up on.
const PACTL_PATIENCE: Duration = Duration::from_secs(2);

/// How long a program's stream may deliver nothing (paused, corked) before a read hands out silence.
const QUIET_AFTER: Duration = Duration::from_millis(50);

pub struct Linux;

/// The defaults as the sound server names them, with their descriptions.
#[derive(Debug, Default, PartialEq, Eq)]
struct Defaults {
    output: Option<String>,
    mic: Option<String>,
    /// The default source is a sink's monitor: no microphone.
    mic_is_monitor: bool,
}

/// One program playing sound: its first sink input.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Program {
    pid: u32,
    index: u32,
    name: String,
    binary: Option<String>,
}

/// `pactl -f json <args>`'s answer, or None (no pactl, no server, too old to speak JSON, too slow).
fn pactl(args: &[&str]) -> Option<Value> {
    let out = run_bounded(Command::new("pactl").args(["-f", "json"]).args(args))?;
    serde_json::from_slice(&out).ok()
}

/// A command's stdout when it exits 0 within [`PACTL_PATIENCE`].
fn run_bounded(command: &mut Command) -> Option<Vec<u8>> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reading = std::thread::spawn(move || {
        let mut out = Vec::new();
        stdout.read_to_end(&mut out).map(|_| out).ok()
    });
    let deadline = Instant::now() + PACTL_PATIENCE;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let out = reading.join().ok().flatten();
    status.filter(|status| status.success()).and(out)
}

/// The description of the device called `name` in a `pactl list sinks|sources` answer.
fn description(list: Option<&Value>, name: &str) -> Option<String> {
    list?
        .as_array()?
        .iter()
        .find(|device| device["name"] == name)
        .and_then(|device| device["description"].as_str())
        .filter(|words| !words.is_empty())
        .map(str::to_owned)
}

/// Reads `pactl info`, `list sinks` and `list sources` answers into the defaults' descriptions.
fn defaults_of(info: Option<&Value>, sinks: Option<&Value>, sources: Option<&Value>) -> Defaults {
    let sink = info.and_then(|info| info["default_sink_name"].as_str());
    let source = info.and_then(|info| info["default_source_name"].as_str());
    Defaults {
        output: sink.and_then(|sink| description(sinks, sink)),
        mic: source.and_then(|source| description(sources, source)),
        mic_is_monitor: source.is_some_and(|source| source.ends_with(".monitor")),
    }
}

fn defaults() -> Defaults {
    defaults_of(
        pactl(&["info"]).as_ref(),
        pactl(&["list", "sinks"]).as_ref(),
        pactl(&["list", "sources"]).as_ref(),
    )
}

/// The programs in a `pactl list sink-inputs` answer, one per process (its first stream), by pid.
fn programs_of(inputs: &Value) -> Vec<Program> {
    let mut programs: Vec<Program> = Vec::new();
    for input in inputs.as_array().into_iter().flatten() {
        let properties = &input["properties"];
        let pid = properties["application.process.id"]
            .as_str()
            .and_then(|pid| pid.parse::<u32>().ok())
            .filter(|&pid| pid > 0);
        let (Some(pid), Some(index)) = (pid, input["index"].as_u64()) else {
            continue;
        };
        if programs.iter().any(|program| program.pid == pid) {
            continue;
        }
        let binary = properties["application.process.binary"]
            .as_str()
            .map(str::to_owned);
        let name = properties["application.name"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| binary.clone())
            .unwrap_or_else(|| format!("process {pid}"));
        programs.push(Program {
            pid,
            index: index as u32,
            name,
            binary,
        });
    }
    programs.sort_by_key(|program| program.pid);
    programs
}

fn programs() -> Vec<Program> {
    pactl(&["list", "sink-inputs"])
        .map(|inputs| programs_of(&inputs))
        .unwrap_or_default()
}

/// Whether `parec` is on the PATH.
fn parec_exists() -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join("parec").is_file()))
}

const OUTPUT_LABEL: &str = "This computer's sound";
const MIC_LABEL: &str = "Microphone";

impl Sounds for Linux {
    fn backend(&self) -> bool {
        true
    }

    fn list(&self, apps: bool) -> Vec<Listed> {
        let pulse = cast_core::pulse::available();
        let found = defaults();
        let output_label = found.output.clone().unwrap_or_else(|| OUTPUT_LABEL.into());
        let mut listed = match &pulse {
            Ok(()) => vec![Listed::available(SourceId::Output, output_label)],
            Err(why) => vec![Listed::unavailable(
                SourceId::Output,
                output_label,
                why.clone(),
            )],
        };
        let mic_label = found.mic.clone().unwrap_or_else(|| MIC_LABEL.into());
        listed.push(match (&pulse, found.mic_is_monitor) {
            (Err(why), _) => Listed::unavailable(SourceId::Mic, mic_label, why.clone()),
            (Ok(()), true) => Listed::unavailable(
                SourceId::Mic,
                MIC_LABEL.into(),
                "this computer has no microphone".into(),
            ),
            (Ok(()), false) => Listed::available(SourceId::Mic, mic_label),
        });
        if apps && pulse.is_ok() && parec_exists() {
            listed.extend(programs().into_iter().map(|program| Listed {
                id: SourceId::App(program.pid),
                label: program.name,
                process: program.binary,
                available: true,
                reason: None,
            }));
        }
        listed
    }

    fn open(&self, id: &SourceId, exclude: Option<u32>) -> Result<Opened, Refused> {
        if exclude.is_some() {
            return Err(Refused::NotHere(
                "leaving a program out of what this computer plays needs Windows".into(),
            ));
        }
        cast_core::pulse::available().map_err(Refused::Unavailable)?;
        match *id {
            SourceId::Output => Ok(Opened {
                source: Box::new(pulse("@DEFAULT_MONITOR@")?),
                label: defaults().output.unwrap_or_else(|| OUTPUT_LABEL.into()),
                relabel: Some(Box::new(|| defaults().output)),
            }),
            SourceId::Mic => {
                let found = defaults();
                if found.mic_is_monitor {
                    return Err(Refused::Unavailable(
                        "this computer has no microphone".into(),
                    ));
                }
                Ok(Opened {
                    source: Box::new(pulse("@DEFAULT_SOURCE@")?),
                    label: found.mic.unwrap_or_else(|| MIC_LABEL.into()),
                    relabel: Some(Box::new(|| {
                        let found = defaults();
                        if found.mic_is_monitor {
                            None
                        } else {
                            found.mic
                        }
                    })),
                })
            }
            SourceId::App(pid) => {
                if !parec_exists() {
                    return Err(Refused::NotHere(
                        "hearing one program needs parec (pulseaudio-utils) on this computer"
                            .into(),
                    ));
                }
                let Some(program) = programs().into_iter().find(|program| program.pid == pid)
                else {
                    return Err(Refused::NoSuch(format!(
                        "no program with process id {pid} is playing sound"
                    )));
                };
                Ok(Opened {
                    source: Box::new(Parec::new(pid)),
                    label: program.name,
                    relabel: None,
                })
            }
        }
    }
}

fn pulse(source: &str) -> Result<Pulse, Refused> {
    Pulse::new(source.into())
        .map(|pulse| pulse.named(CLIENT))
        .map_err(Refused::Unavailable)
}

/// One program's sound: `parec` recording its sink input's monitor, raw 48 kHz stereo s16 on stdout, read by a thread
/// of its own so a stream that goes quiet (a paused video) never holds the capture's thread.
struct Parec {
    pid: u32,
    child: Option<Child>,
    chunks: Option<mpsc::Receiver<Vec<u8>>>,
    pending: VecDeque<i16>,
    /// A byte of a sample split across two chunks.
    odd: Option<u8>,
    heard: Instant,
}

impl Parec {
    fn new(pid: u32) -> Parec {
        Parec {
            pid,
            child: None,
            chunks: None,
            pending: VecDeque::new(),
            odd: None,
            heard: Instant::now(),
        }
    }

    fn take(&mut self, chunk: Vec<u8>) {
        let mut bytes = chunk.into_iter();
        if let Some(low) = self.odd.take() {
            match bytes.next() {
                Some(high) => self.pending.push_back(i16::from_le_bytes([low, high])),
                None => self.odd = Some(low),
            }
        }
        let rest: Vec<u8> = bytes.collect();
        let (pairs, odd) = rest.as_chunks::<2>();
        self.pending
            .extend(pairs.iter().map(|pair| i16::from_le_bytes(*pair)));
        self.odd = odd.first().copied();
    }
}

impl AudioSource for Parec {
    fn open(&mut self) -> Result<(), String> {
        self.close();
        // The sink input is looked up at every open: a program's stream comes back under a new index after a pause.
        let program = programs()
            .into_iter()
            .find(|program| program.pid == self.pid)
            .ok_or_else(|| format!("process {} is not playing sound any more", self.pid))?;
        let mut child = Command::new("parec")
            .arg(format!("--monitor-stream={}", program.index))
            .args([
                "--format=s16le",
                &format!("--rate={RATE}"),
                &format!("--channels={CHANNELS}"),
                "--raw",
                "--latency-msec=10",
                &format!("--client-name={CLIENT}"),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("parec did not start: {e}"))?;
        let mut stdout = child.stdout.take().ok_or("parec has no stdout")?;
        let (sender, chunks) = mpsc::sync_channel(64);
        std::thread::Builder::new()
            .name("parec".into())
            .spawn(move || {
                let mut buffer = vec![0_u8; FRAME * CHANNELS as usize * 2];
                while let Ok(n) = stdout.read(&mut buffer) {
                    if n == 0 || sender.send(buffer[..n].to_vec()).is_err() {
                        return;
                    }
                }
            })
            .map_err(|e| format!("parec's reader did not start: {e}"))?;
        self.child = Some(child);
        self.chunks = Some(chunks);
        self.heard = Instant::now();
        Ok(())
    }

    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        while self.pending.len() < pcm.len() {
            let chunks = self.chunks.as_ref().ok_or("parec is not running")?;
            let wait = QUIET_AFTER.saturating_sub(self.heard.elapsed());
            match chunks.recv_timeout(wait.max(Duration::from_millis(1))) {
                Ok(chunk) => {
                    self.heard = Instant::now();
                    self.take(chunk);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Quiet: silence for this read, what was half-read kept for the next.
                    pcm.fill(0);
                    self.heard = Instant::now();
                    return Ok(());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(format!("the sound of process {} ended", self.pid));
                }
            }
        }
        let wanted = pcm.len();
        for (out, sample) in pcm.iter_mut().zip(self.pending.drain(..wanted)) {
            *out = sample;
        }
        Ok(())
    }

    fn close(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.chunks = None;
        self.pending.clear();
        self.odd = None;
    }
}

impl Drop for Parec {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_defaults_are_named_by_their_descriptions_and_a_monitor_as_default_source_is_no_microphone()
     {
        let info = json!({"default_sink_name": "alsa_output.pci.analog-stereo", "default_source_name": "alsa_input.usb-mic"});
        let sinks = json!([{"name": "alsa_output.pci.analog-stereo", "description": "Built-in Audio Analog Stereo"}]);
        let sources = json!([
            {"name": "alsa_output.pci.analog-stereo.monitor", "description": "Monitor of Built-in Audio"},
            {"name": "alsa_input.usb-mic", "description": "Blue Yeti"}
        ]);
        assert_eq!(
            defaults_of(Some(&info), Some(&sinks), Some(&sources)),
            Defaults {
                output: Some("Built-in Audio Analog Stereo".into()),
                mic: Some("Blue Yeti".into()),
                mic_is_monitor: false,
            }
        );
        let no_mic = json!({"default_sink_name": "x", "default_source_name": "alsa_output.pci.analog-stereo.monitor"});
        let found = defaults_of(Some(&no_mic), Some(&sinks), Some(&sources));
        assert!(found.mic_is_monitor);
        assert_eq!(found.output, None);
        assert_eq!(defaults_of(None, None, None), Defaults::default());
    }

    #[test]
    fn a_program_is_its_first_sink_input_by_pid_named_as_it_names_itself() {
        let inputs = json!([
            {"index": 41, "properties": {"application.name": "Firefox", "application.process.id": "3120", "application.process.binary": "firefox"}},
            {"index": 42, "properties": {"application.name": "Firefox", "application.process.id": "3120"}},
            {"index": 7, "properties": {"application.process.id": "88", "application.process.binary": "mpv"}},
            {"index": 9, "properties": {"application.name": "no pid"}}
        ]);
        assert_eq!(
            programs_of(&inputs),
            vec![
                Program {
                    pid: 88,
                    index: 7,
                    name: "mpv".into(),
                    binary: Some("mpv".into())
                },
                Program {
                    pid: 3120,
                    index: 41,
                    name: "Firefox".into(),
                    binary: Some("firefox".into())
                },
            ]
        );
    }

    #[test]
    fn parecs_bytes_become_samples_even_split_across_chunks() {
        let mut parec = Parec::new(1);
        parec.take(vec![0x01, 0x00, 0xff]);
        parec.take(vec![0xff, 0x00, 0x80]);
        assert_eq!(parec.pending, VecDeque::from([1, -1, i16::MIN]));
        assert_eq!(parec.odd, None);
    }

    #[test]
    fn leaving_a_program_out_is_not_on_linux() {
        assert!(matches!(
            Linux.open(&SourceId::Output, Some(4)),
            Err(Refused::NotHere(_))
        ));
    }
}
