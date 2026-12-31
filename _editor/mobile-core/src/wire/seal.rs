//! Who reads whose conversations in a sandbox (its house rule), of which the composer reads whether a new
//! conversation can start private and whether it does.

use super::endpoint::Endpoint;
use super::lenient::{Millis, True, open_enum};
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

/// A private conversation as this reader is shown it (`SealViewSchema`), of which the app reads whether they may read it
/// and who asked to. How to let somebody read it, and how to ask, is the web's page.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SealView {
    /// The reader cannot read it: its card says only whose it is, where it stands and its diff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sealed: Option<True>,
    /// How they read it (`reader`, `grant`, `open`); only a reader answers who else may.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    /// Who asked to read it and has no answer yet, the first to ask first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asks: Option<Vec<SealAsk>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SealAsk {
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub at: Millis,
}

open_enum! {
    /// Everyone reads every conversation; each person chooses; or every conversation is private.
    pub enum SealMode {
        Everyone = "everyone",
        Chooses = "chooses",
        Private = "private",
    }
}
