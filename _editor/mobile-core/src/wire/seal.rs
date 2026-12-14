//! Who reads whose conversations in a sandbox (its house rule), of which the composer reads whether a new
//! conversation can start private and whether it does.

use super::endpoint::Endpoint;
use super::lenient::open_enum;
use serde::{Deserialize, Serialize};

/// The house rule as it applies to the caller: [`SealHouse`] out.
pub const HOUSE: Endpoint = Endpoint::get("/seal");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealHouse {
    pub mode: SealMode,
    /// Whether a conversation the caller starts now begins private.
    pub starts_private: bool,
    // Required by the schema, so written back; the app does not read them.
    pub locked: bool,
    pub two_person: bool,
    pub hosted: bool,
    pub sealed: u64,
}

open_enum! {
    /// Everyone reads every conversation; each person chooses; or every conversation is private.
    pub enum SealMode {
        Everyone = "everyone",
        Chooses = "chooses",
        Private = "private",
    }
}
