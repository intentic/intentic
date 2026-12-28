//! A conversation's session, as the web's session menu and the strips over its composer change it: whether its work
//! lands by itself, whether it asks before going ahead, what of it reaches the reader, throwing it away, a background
//! job it left running, and going back to an earlier message. Also the two sandbox-wide answers those toggles fall back
//! to: the settings' land rule and the guardrails' `agents.questions`.
//!
//! Each `/agents/{id}/…` input carries its `id` as well: the path is filled from it, and the body is the whole input,
//! which oRPC's OpenAPI handler reads either way.

use super::endpoint::Endpoint;
use super::lenient::open_enum;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// [`AgentAutoLand`] in, the conversation's card (`AgentSummary`) out.
pub const AUTO_LAND: Endpoint = Endpoint::post("/agents/{id}/auto-land");
/// [`AgentProceed`] in, the card out.
pub const PROCEED: Endpoint = Endpoint::post("/agents/{id}/proceed");
/// [`AgentNotify`] in, the card out.
pub const NOTIFY: Endpoint = Endpoint::post("/agents/{id}/notify");
/// [`TellWhenDone`] in, the card out. Absent from a sandbox older than 2026-12-28.
pub const TELL_WHEN_DONE: Endpoint = Endpoint::post("/agents/{id}/tell-when-done");
/// [`AgentId`] in, `{ ok: true }` out. Refused while a turn runs, and for a conversation in the shared tree.
pub const DISCARD: Endpoint = Endpoint::post("/agents/{id}/discard");
/// [`AgentStopJob`] in; the answer (whether anything stopped, and why not) is not read.
pub const STOP_JOB: Endpoint = Endpoint::post("/agents/{id}/stop-job");
/// [`AgentSetAsideLeftOpen`] in, the card out: what its last reply left open, less the items named.
pub const SET_ASIDE_LEFT_OPEN: Endpoint = Endpoint::post("/agents/{id}/left-open/set-aside");
/// [`SecretAnswer`] in, [`SecretKept`] out: a value given as an answer, kept in the sandbox's store. Maintainers only, and
/// absent from a sandbox older than 2026-12-28.
pub const KEEP_SECRET: Endpoint = Endpoint::post("/needs/secrets");
/// [`RewindTurn`] in, [`RewindResult`] out. CONFLICT while a turn runs, NOT_FOUND without a saved state,
/// PRECONDITION_FAILED when the position holds another message by now.
pub const REWIND: Endpoint = Endpoint::post("/agent/rewind");
/// The sandbox's settings, of which [`SettingsRules`] is the land rule's part.
pub const SETTINGS: Endpoint = Endpoint::get("/settings");
/// [`GuardrailsView`]: what every use case answers now. Maintainers only; anyone else reads as no answer.
pub const GUARDRAILS: Endpoint = Endpoint::get("/guardrails");
/// [`AgentId`] in, the conversation's card out: an archived one's too, which the roster does not hold.
pub const CARD: Endpoint = Endpoint::get("/agents/{id}");

/// `AgentAutoLandSchema`. `None` clears its own answer, so it follows the sandbox again; sent as `null`, never left out.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAutoLand {
    pub id: String,
    pub auto_land: Option<bool>,
}

/// `AgentProceedSchema`, the same grammar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentProceed {
    pub id: String,
    pub proceed: Option<bool>,
}

/// `AgentNotifySchema`: `None` goes back to the default (everything for a conversation the reader took part in).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentNotify {
    pub id: String,
    pub level: Option<super::agents::NotifyLevel>,
}

/// `TellWhenDoneSchema`: whether the reader is told of its next ending.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TellWhenDone {
    pub id: String,
    pub on: bool,
}

/// `AgentIdSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentId {
    pub id: String,
}

/// `AgentStopJobSchema`: one of its background jobs, by the id its card carries.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStopJob {
    pub id: String,
    pub job_id: String,
}

/// `AgentSetAsideLeftOpenSchema`: the items off the record, and how each was answered, which the daemon keeps so a later
/// reply that only mentions one does not ask it again.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentSetAsideLeftOpen {
    pub id: String,
    pub items: Vec<String>,
    pub answers: BTreeMap<String, LeftOpenAnswer>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftOpenAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pick: Option<LeftOpenPick>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<String>,
}

/// `LeftOpenPickSchema`: the answers one press gives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeftOpenPick {
    Yes,
    No,
    /// The question handed back: "You decide".
    Decide,
    Done,
    /// The errand handed back: "You do it".
    DoIt,
    /// An offer taken up.
    Do,
    /// Not needed.
    Skip,
}

/// `SecretAnswerInputSchema`. No `Debug`: a value printed is a value logged.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretAnswer {
    pub conversation_id: String,
    /// What was asked, which the secret is named after: its first [`ASKED_MOST`] characters.
    pub asked: String,
    pub value: String,
}

/// How many characters of a question are sent: the contract takes 2000 UTF-16 units, and some characters are two.
pub const ASKED_MOST: usize = 1000;

/// `SecretAnswerSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SecretKept {
    /// What it is stored under. The answer carries [`SecretKept::reference`] in the value's place.
    pub name: String,
}

impl SecretKept {
    /// The contract's `secretReference`: the sandbox puts the value back where the agent uses it.
    pub fn reference(&self) -> String {
        format!("{{{{secret:{}}}}}", self.name)
    }
}

/// `RewindTurnSchema`: the message's place in the record (its row's `rewindIndex`) and its id, so a transcript that moved
/// since it was read rewinds nothing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewindTurn {
    pub conversation_id: String,
    pub index: u64,
    pub message_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RewindResult {
    pub dropped: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<String>,
}

/// The part of `SandboxSettingsSchema` that says whether finished work lands by itself: its standing rules, and the mode
/// that words it. Read leniently (every other setting ignored), since a phone needs two answers out of a hundred fields.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SettingsRules {
    /// `hands-on` or `hands-off`; absent from a daemon from before the mode, which runs hands-on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default)]
    pub rules: Vec<SettingsRule>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SettingsRule {
    #[serde(default = "enabled")]
    pub enabled: bool,
    /// When it is weighed: `agent.finished` is a turn's end, where land or hold is decided.
    pub moment: String,
    /// A narrowing condition; a rule with none decides for every conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<serde_json::Value>,
    /// `{ kind: "verdict", verdict: "allow" | "hold" }` decides; a command or a builtin is a check, kept whole.
    pub action: serde_json::Value,
}

fn enabled() -> bool {
    true
}

impl SettingsRules {
    /// The web's `landsByDefault`: the first enabled rule at a turn's end with no condition, if it says allow.
    pub fn lands_by_default(&self) -> bool {
        self.rules
            .iter()
            .find(|rule| rule.enabled && rule.moment == "agent.finished" && rule.when.is_none())
            .is_some_and(|rule| {
                rule.action["kind"] == "verdict" && rule.action["verdict"] == "allow"
            })
    }

    /// The web's `audienceOfMode`: a hands-off sandbox speaks plain words to everyone on it.
    pub fn hands_off(&self) -> bool {
        self.mode.as_deref() == Some("hands-off")
    }
}

/// `GuardrailsViewSchema`: of it, what each use case answers now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GuardrailsView {
    pub effective: Vec<GuardrailEffective>,
    /// The owner's own answers, kept whole: what they are is what `effective` already says.
    pub guardrails: serde_json::Value,
    pub unreadable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardrailEffective {
    pub use_case: String,
    pub rule: GuardrailRule,
    pub source: String,
}

open_enum! {
    pub enum GuardrailRule {
        Allow = "allow",
        Queue = "queue",
        Ask = "ask",
        Never = "never",
    }
}

impl GuardrailsView {
    /// Whether a conversation with no answer of its own goes ahead without asking: `agents.questions` allows.
    pub fn proceeds_by_default(&self) -> bool {
        self.effective.iter().any(|effective| {
            effective.use_case == "agents.questions" && effective.rule == GuardrailRule::Allow
        })
    }
}
