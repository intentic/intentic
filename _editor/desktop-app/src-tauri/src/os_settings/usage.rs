//! WHAT USES THIS COMPUTER, PART BY PART: `ic os telemetry`, shaped as the contract's intentic-os-usage.ts. The base keeps
//! the figures; this asks for them with the sandboxes' names, which no figure that is kept or sent has, and only System
//! settings may ask (capabilities/system-settings.json).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{
    answer, call, change, intentic_os, off_thread, owned, said_as, Answer, CHANGE_LIMIT, READ_LIMIT,
};
use crate::os;

/// An ic from before the command (its answer to any it does not know), and one whose base does not count yet.
const EXIT_NO_COMMAND: i32 = 2;
const EXIT_NO_FIGURES: i32 = 1;

/// The most steps one answer has (`INTENTIC_OS_USAGE_MOST_STEPS`).
const MOST_STEPS: u16 = 120;

/// Where the figures may go: only on this computer, to the sandbox it is connected to as well, or nowhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Telemetry {
    Local,
    Send,
    Off,
}

impl Telemetry {
    fn word(self) -> &'static str {
        match self {
            Telemetry::Local => "local",
            Telemetry::Send => "send",
            Telemetry::Off => "off",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waited {
    pub cpu_ms: f64,
    pub memory_ms: f64,
    pub disk_ms: f64,
}

/// One part, named by where it is counted (`session/browser`, `engine`, `kernel/disk`, `work/<id>`, `unexplained`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub part: String,
    /// Below zero only for `unexplained`.
    pub cpu_ms: f64,
    pub memory: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_peak: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub written: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waited: Option<Waited>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub graphics_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wakes: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub card: String,
    pub on_seconds: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub joules: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub celsius: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub processors: u32,
    pub cpu_ms: f64,
    pub memory: f64,
    pub memory_total: f64,
    pub read: f64,
    pub written: f64,
    pub received: f64,
    pub sent: f64,
    pub waited: Waited,
    pub wakes: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_joules: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_joules: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub celsius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub throttled_ms: Option<f64>,
    pub cards: Vec<Card>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub at: u64,
    pub until: u64,
    pub seconds: f64,
    pub asleep_seconds: f64,
    /// The system it was measured on, which is another than the one that answers once an update came between.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub machine: Machine,
    pub parts: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    pub part: String,
    pub program: String,
    pub cpu_ms: f64,
    pub memory: f64,
    pub memory_peak: f64,
    pub count: u32,
    pub ended: u32,
}

/// A page of the browser: a number that tells it apart while it runs, never its title or address.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub tab: i64,
    pub kind: String,
    pub cpu_ms: f64,
    pub memory: f64,
}

/// What Docker and the rest of the disk hold, in bytes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stores {
    pub at: u64,
    pub total: f64,
    pub free: f64,
    pub images: f64,
    pub build_cache: f64,
    pub containers: f64,
    pub logs: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    Memory,
    Processor,
    Heat,
    Unexplained,
    Asked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub at: u64,
    pub why: Why,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
}

/// `ic os telemetry show --json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub telemetry: Telemetry,
    pub version: String,
    pub now: u64,
    pub steps: Vec<Step>,
    pub programs: Vec<Program>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tabs: Option<Vec<Tab>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stores: Option<Stores>,
    pub captures: Vec<Capture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub names: Option<BTreeMap<String, String>>,
}

impl Answer for Usage {
    /// A share is of something: of processors, of memory, of a battery that is at most full.
    fn valid(&self) -> bool {
        self.steps.len() <= usize::from(MOST_STEPS)
            && self.steps.iter().all(|step| {
                step.at <= step.until
                    && step.machine.processors > 0
                    && step
                        .machine
                        .battery_percent
                        .is_none_or(|percent| (0.0..=100.0).contains(&percent))
            })
    }
}

/// `icOsTelemetryArgs`, until now and with the sandboxes' names. Pure.
fn show_args(since: u64, steps: u16) -> Result<Vec<String>, String> {
    if !(1..=MOST_STEPS).contains(&steps) {
        return Err(format!(
            "{steps} is not a number of steps from 1 to {MOST_STEPS}"
        ));
    }
    Ok(owned(&[
        "os",
        "telemetry",
        "show",
        "--since",
        &since.to_string(),
        "--steps",
        &steps.to_string(),
        "--names",
        "--json",
    ]))
}

fn set_args(telemetry: Telemetry) -> [&'static str; 4] {
    ["os", "telemetry", "set", telemetry.word()]
}

fn capture_args(at: u64) -> Vec<String> {
    owned(&["os", "telemetry", "capture", &at.to_string()])
}

/// ic says this computer keeps no figures it could show: not Intentic OS, or a system from before them. Pure.
fn none_here(code: Option<i32>) -> bool {
    super::not_here(code, false) || matches!(code, Some(EXIT_NO_COMMAND | EXIT_NO_FIGURES))
}

/// `ic os telemetry show`, from `since` until now in `steps` equal steps. Null where this computer keeps no figures.
#[tauri::command]
pub async fn os_telemetry_show(since: u64, steps: u16) -> Result<Option<Usage>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    let args = show_args(since, steps)?;
    off_thread(move |image| {
        let ran = call(image, &args, None, READ_LIMIT)?;
        let what = said_as(&args);
        if none_here(ran.code) {
            eprintln!(
                "intentic: no figures of what uses this computer: {}",
                ran.why(&what)
            );
            return Ok(None);
        }
        if !ran.success() {
            return Err(ran.why(&what));
        }
        answer(&ran.answer)
            .map(Some)
            .ok_or_else(|| format!("{what} said nothing this app can read"))
    })
    .await
}

/// `ic os telemetry set <local|send|off>`. `off` deletes what was kept.
#[tauri::command]
pub async fn os_telemetry_set(telemetry: Telemetry) -> Result<(), String> {
    intentic_os()?;
    off_thread(move |image| change(image, &set_args(telemetry), CHANGE_LIMIT).map(drop)).await
}

/// `ic os telemetry capture <at>`: the closer look the system took then, as the text it wrote.
#[tauri::command]
pub async fn os_telemetry_capture(at: u64) -> Result<String, String> {
    intentic_os()?;
    off_thread(move |image| change(image, &capture_args(at), READ_LIMIT).map(|ran| ran.answer))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_is_asked_as_the_contract_spells_it() {
        assert_eq!(
            show_args(1_798_466_400_000, 30).unwrap().join(" "),
            "os telemetry show --since 1798466400000 --steps 30 --names --json"
        );
        assert!(show_args(0, 0).is_err() && show_args(0, MOST_STEPS + 1).is_err());
        assert_eq!(set_args(Telemetry::Off), ["os", "telemetry", "set", "off"]);
        assert_eq!(
            set_args(Telemetry::Send),
            ["os", "telemetry", "set", "send"]
        );
        assert_eq!(
            set_args(Telemetry::Local),
            ["os", "telemetry", "set", "local"]
        );
        assert_eq!(
            capture_args(1_798_468_920_000).join(" "),
            "os telemetry capture 1798468920000"
        );
    }

    /// A system from before the figures hides their section rather than showing a failure in it.
    #[test]
    fn a_system_from_before_the_figures_has_none() {
        assert!(none_here(Some(1)) && none_here(Some(2)) && none_here(Some(3)));
        assert!(!none_here(Some(0)) && !none_here(None) && !none_here(Some(101)));
    }

    #[test]
    fn figures_that_cannot_be_are_no_answer() {
        let nothing =
            r#"{"telemetry":"local","version":"1","now":1,"steps":[],"programs":[],"captures":[]}"#;
        assert!(answer::<Usage>(nothing).is_some());
        assert_eq!(answer::<Usage>(&nothing.replace("local", "everyone")), None);
    }
}
