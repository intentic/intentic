//! What agents raised for a person to answer in time (the contract's `schemas/alerts.ts`), of which the app reads what its
//! banner says; the web's own card draws and answers one.

use super::endpoint::Endpoint;
use super::lenient::{Millis, open_enum};
use serde::{Deserialize, Serialize};

/// The open alerts, soonest to run out first, and those that ended lately: [`Alerts`]. A maintainer's.
pub const ALERTS: Endpoint = Endpoint::get("/alerts");

/// `AlertsListSchema`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Alerts {
    pub alerts: Vec<Alert>,
    /// The sandbox's clock as it answered, which the alerts' times are told on.
    pub now: Millis,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub id: String,
    pub state: AlertState,
    pub title: String,
    pub raised_at: Millis,
    pub expires_at: Millis,
    /// The conversation that raised it, when one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AlertSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<AlertOutcome>,
    /// Its time ran out and this reader has not been shown that yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missed: Option<bool>,
    // What only the web's card reads.
    pub choices: Vec<serde_json::Value>,
    pub action: String,
    pub otherwise: String,
}

open_enum! {
    pub enum AlertState {
        Open = "open",
        Answered = "answered",
        Skipped = "skipped",
        Lapsed = "lapsed",
        Withdrawn = "withdrawn",
    }
}

/// What the alert is about: the words somebody wrote, and who.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlertSource {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<AlertAuthor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlertAuthor {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlertOutcome {
    pub ok: bool,
    /// What came of it, in the past tense.
    pub words: String,
    pub at: Millis,
}
