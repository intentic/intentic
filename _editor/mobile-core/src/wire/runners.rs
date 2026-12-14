//! This sandbox's runners: the other computers a new conversation can run on (`GET /system/runners`, a raw route).

use super::endpoint::Endpoint;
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
