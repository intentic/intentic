use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::Stop;

/// Set to `1` by a program that reads `ic`: every line `ic` would have printed comes as an [`Event`] instead. An `ic` from
/// before 2026-12-21 ignores it and prints its plain lines, which [`Line::read`] still understands; `ic features --json`
/// says `events` when it does not.
pub const EVENTS_ENV: &str = "INTENTIC_EVENTS";

/// One thing `ic` said. On the wire it is one JSON object on a line of its own, `event` naming the kind, with `text`
/// beside it: exactly what the plain output prints in its place.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "IcEvent", export_to = "ic-event-types.ts"))]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    /// A phase of the flow began.
    Step {
        phase: String,
        /// Its share of the work, in the plan's rough seconds, when this run knows it better than the plan did.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        weight: Option<u32>,
        said: String,
    },
    /// Part of an update began, told in a sentence that names no phase.
    Stage { stage: UpdateStage, said: String },
    /// Narration under the running step; `caution` for something degraded, which is not a stop.
    Note {
        said: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[cfg_attr(test, ts(optional, as = "Option<bool>"))]
        caution: bool,
    },
    /// Bytes of the running step's download that are in.
    Bytes { done: u64, total: u64, said: String },
    /// One layer of docker's pull, and how much of it is in (0 to 1).
    Layer {
        id: String,
        share: f32,
        said: String,
    },
    /// Something this computer needs first, and what fixing it takes.
    Requirement(Requirement),
    /// What is happening to one of them right now.
    RequirementState(RequirementState),
    /// The image or the engine being fetched ahead of a setup: `fetching`, `ready` and so on.
    Prefetch {
        state: String,
        done: u64,
        total: u64,
    },
    /// A step of moving sandboxes between engines or computers.
    Move(MoveStep),
    /// What preparing this computer found, in one object.
    Prepared {
        #[cfg_attr(test, ts(type = "{ [key: string]: unknown }"))]
        summary: Map<String, Value>,
    },
    /// The run goes on to succeed without `part`, which the person can finish later.
    Unfinished { part: String, said: String },
    /// The run stopped.
    Stop(Stop),
    /// The run did what it was asked.
    Result { said: String },
}

/// What an update of a sandbox is doing: bringing the new build down, checking it against the sandbox's data and making
/// the way back, then putting it in place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export_to = "ic-event-types.ts"))]
#[serde(rename_all = "camelCase")]
pub enum UpdateStage {
    Download,
    Check,
    Swap,
}

/// Something this computer needs before it can run a sandbox.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export_to = "ic-event-types.ts"))]
#[serde(rename_all = "camelCase", default)]
pub struct Requirement {
    pub id: String,
    pub title: String,
    pub problem: String,
    pub remedy: String,
    /// Who acts, and how: `fix`, `fixElevated`, `restart`, `signOut`, `unsupported` and so on.
    pub action: String,
    pub detail: Option<String>,
    /// Fixing it asks for the administrator prompt.
    pub admin: bool,
    /// The fix installs or starts our own engine.
    pub ours: bool,
}

/// A step of a move, with whatever that step has to say beside its name (`done`, `total`, `reason` and so on).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export_to = "ic-event-types.ts",
        type = "{ slug: string, step: string, [key: string]: unknown }"
    )
)]
pub struct MoveStep {
    /// The sandbox it is about; empty for the move as a whole.
    #[serde(default)]
    pub slug: String,
    pub step: String,
    #[serde(flatten)]
    pub detail: Map<String, Value>,
}

/// One requirement, as it is being worked on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export_to = "ic-event-types.ts"))]
#[serde(rename_all = "camelCase", default)]
pub struct RequirementState {
    pub id: String,
    pub state: String,
    pub detail: Option<String>,
    /// `you` while the row waits on the person (Windows' permission prompt).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub needs: Option<String>,
    /// How far through a measured job, 0 to 100.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub percent: Option<u64>,
}

const REQUIREMENT: &str = "intentic-requirement: ";
const REQUIREMENT_STATE: &str = "intentic-requirement-state: ";
const PREFETCH: &str = "intentic-prefetch: ";
const MOVE: &str = "intentic-move: ";
const PREPARED: &str = "intentic-prepare-summary: ";

fn marked(marker: &str, value: &impl Serialize) -> String {
    format!(
        "{marker}{}",
        serde_json::to_string(value).unwrap_or_default()
    )
}

impl Event {
    /// The line the plain output prints for it: the one definition of that output's lines.
    pub fn plain(&self) -> String {
        match self {
            Event::Step { phase, said, .. } => format!("intentic: [{phase}] {said}"),
            // A caution's later lines sit under its first.
            Event::Note {
                said,
                caution: true,
            } => format!("intentic: {}", said.replace('\n', "\n          ")),
            Event::Bytes { said, .. } => format!("      {said}"),
            Event::Layer { said, .. } => said.clone(),
            Event::Requirement(requirement) => marked(REQUIREMENT, requirement),
            Event::RequirementState(state) => marked(REQUIREMENT_STATE, state),
            Event::Prefetch { state, done, total } => marked(
                PREFETCH,
                &serde_json::json!({ "state": state, "done": done, "total": total }),
            ),
            Event::Move(step) => marked(MOVE, step),
            Event::Prepared { summary } => marked(PREPARED, summary),
            Event::Note { said, .. }
            | Event::Stage { said, .. }
            | Event::Unfinished { said, .. }
            | Event::Result { said } => format!("intentic: {said}"),
            Event::Stop(stop) => format!("error: {}", stop.message),
        }
    }

    /// The line a program that asked for events gets.
    pub fn wire(&self) -> String {
        #[derive(Serialize)]
        struct Wire<'a> {
            #[serde(flatten)]
            event: &'a Event,
            text: String,
        }
        let text = self.plain();
        serde_json::to_string(&Wire { event: self, text }).unwrap_or_else(|_| self.plain())
    }
}

/// One line a run printed, read.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    /// What a person reads for it, in a transcript or a log. A stop's has several lines.
    pub text: String,
    /// None for a line no event stands for: docker's build output, a script's own words, an event of a newer `ic`.
    pub event: Option<Event>,
}

impl Line {
    pub fn read(line: &str) -> Line {
        #[derive(Deserialize)]
        struct Wire {
            text: String,
            #[serde(flatten)]
            event: Option<Event>,
        }
        if line.starts_with("{\"event\":") {
            if let Ok(wire) = serde_json::from_str::<Wire>(line) {
                return Line {
                    text: wire.text,
                    event: wire.event,
                };
            }
        }
        Line {
            text: line.to_string(),
            event: from_plain(line),
        }
    }
}

/// A plain line's event. The install scripts and `intentic-machine` write only plain lines into the same stream, and so
/// does an `ic` from before the events (Intentic OS's own updates with the system). A stop is not read here: it spans
/// lines, and [`crate::StopReader`] takes it.
fn from_plain(line: &str) -> Option<Event> {
    if let Some(rest) = line.strip_prefix("intentic: [") {
        let (phase, said) = rest.split_once("] ")?;
        let named = !phase.is_empty()
            && phase
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'-');
        return named.then(|| Event::Step {
            phase: phase.to_string(),
            weight: None,
            said: said.trim().to_string(),
        });
    }
    if let Some(json) = line.strip_prefix(REQUIREMENT) {
        let requirement: Requirement = serde_json::from_str(json).ok()?;
        return (!requirement.id.is_empty()).then_some(Event::Requirement(requirement));
    }
    if let Some(json) = line.strip_prefix(REQUIREMENT_STATE) {
        let state: RequirementState = serde_json::from_str(json).ok()?;
        return (!state.id.is_empty()).then_some(Event::RequirementState(state));
    }
    if let Some(json) = line.strip_prefix(PREFETCH) {
        let mut said: Map<String, Value> = serde_json::from_str(json).ok()?;
        said.insert("event".to_string(), Value::from("prefetch"));
        return serde_json::from_value(Value::Object(said)).ok();
    }
    if let Some(json) = line.strip_prefix(MOVE) {
        return serde_json::from_str(json).ok().map(Event::Move);
    }
    if let Some(json) = line.strip_prefix(PREPARED) {
        let summary = serde_json::from_str(json).ok()?;
        return Some(Event::Prepared { summary });
    }
    layer(line)
}

/// One line of docker's pull, or None for any other line. Docker prints a line per layer per state change when it has no
/// terminal; only `Downloading` and `Extracting` take time.
fn layer(line: &str) -> Option<Event> {
    let (id, rest) = line.trim_end().split_once(": ")?;
    if id.len() < 6 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    // A state may be followed by docker's own detail ("Downloading [===>  ] 12MB/45MB").
    let state = rest.split_once(" [").map_or(rest, |(state, _)| state);
    let share = match state.trim() {
        "Pulling fs layer" | "Waiting" => 0.0,
        "Downloading" => 0.15,
        "Verifying Checksum" | "Download complete" => 0.6,
        "Extracting" => 0.8,
        "Pull complete" | "Already exists" => 1.0,
        _ => return None,
    };
    Some(Event::Layer {
        id: id.to_string(),
        share,
        said: line.to_string(),
    })
}

impl Event {
    /// [`Event::Layer`] for a line of docker's pull.
    pub fn layer(line: &str) -> Option<Event> {
        layer(line)
    }
}
