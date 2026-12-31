//! This sandbox's runners: the other computers a new conversation can run on (`GET /system/runners`).

use super::endpoint::{Endpoint, query};
use super::lenient::open_enum;
use serde::{Deserialize, Serialize};

/// [`RunnersList`]. Every reader may ask.
pub const RUNNERS: Endpoint = Endpoint::get("/system/runners");

/// `RunnersListSchema`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct RunnersList {
    pub runners: Vec<Runner>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Runner {
    /// What a message's placement names.
    pub id: String,
    /// The name a person gave it; absent reads as its id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub online: bool,
    /// Whether it runs this sandbox's own build.
    pub parity: RunnerParity,
    /// What its hello said of the machine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub facts: Option<RunnerFacts>,
}

open_enum! {
    pub enum RunnerParity {
        Current = "current",
        Outdated = "outdated",
        Unknown = "unknown",
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerFacts {
    pub cpus: u32,
    pub memory_mb: u64,
    pub free_disk_mb: u64,
    /// The load average.
    pub load: f64,
}

/// With [`fleet_query`]: [`FleetAdvice`]. It measures every runner over its link, so it is asked only for an agent about to be
/// started.
pub const FLEET: Endpoint = Endpoint::get("/offload/placement");

/// `?agent=<provider>&harness=<loop>`: a runner that could not use its sign-in is never suggested.
pub fn fleet_query(provider: &str, harness: Option<&str>) -> String {
    query(&[
        ("agent", Some(provider.to_owned())),
        ("harness", harness.map(str::to_owned)),
    ])
}

/// Which machine a new conversation should start on (`FleetAdviceSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FleetAdvice {
    pub mode: SessionsPlacement,
    /// How full this machine and each runner is, which the advice already weighs.
    pub here: serde_json::Value,
    pub machines: Vec<serde_json::Value>,
    /// Where to start instead of here: absent while here is calm, or no machine is better off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<FleetPlace>,
}

open_enum! {
    /// What is done with it: offered, started there by itself, or neither.
    pub enum SessionsPlacement {
        Suggest = "suggest",
        Auto = "auto",
        Off = "off",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FleetPlace {
    /// What a message's placement names.
    pub runner: String,
    /// The machine it sits on.
    pub name: String,
}
