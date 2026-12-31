//! What a message can go to: the providers a sandbox runs (`GET /providers`), each one's models, and the accounts that
//! pay for a native provider, with how full their plans are. Read for the composer's model picker (client/pickers.rs).

use super::endpoint::Endpoint;
use super::lenient::{Millis, Secs, open_enum};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Which providers can run here: [`RunnableProviders`]. Every reader may ask, guests included.
pub const PROVIDERS: Endpoint = Endpoint::get("/providers");
/// A native provider's catalog, `{provider}` one of [`NATIVE_PROVIDERS`]: [`Models`].
pub const PROVIDER_MODELS: Endpoint = Endpoint::get("/providers/{provider}/models");
/// An endpoint's catalog, `{id}` its id without the `endpoint/` prefix: [`Models`]. A gone endpoint is a 404.
pub const ENDPOINT_MODELS: Endpoint = Endpoint::get("/endpoints/{id}/models");
/// A native provider's own connected accounts, `{provider}`: [`AccountList`]. A provider whose credential the
/// translator holds instead (Codex, Google) answers 404, and a reader below the right answers 403.
pub const ACCOUNTS: Endpoint = Endpoint::get("/accounts/{provider}");

/// The native providers in the contract's order (`NativeProviderParamSchema`), with the name the web gives each
/// (`provider-specs.ts` `label`).
pub const NATIVE_PROVIDERS: [(&str, &str); 9] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("grok", "Grok"),
    ("kimi", "Kimi Code"),
    ("gemini", "Google"),
    ("cursor", "Cursor"),
    ("devin", "Devin"),
    ("meta", "Meta"),
    ("zai", "Z.ai"),
];

/// What an endpoint provider's id starts with: `endpoint/<id>`.
pub const ENDPOINT_PREFIX: &str = "endpoint/";

/// `RunnableProvidersSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RunnableProviders {
    /// Native providers with a working credential here, by id; an open string, since the enum grows.
    pub native: Vec<String>,
    /// ACP agents installed here; the id is the provider id itself.
    pub agents: Vec<AcpAgent>,
    /// Model endpoints, ids already prefixed `endpoint/`.
    pub endpoints: Vec<EndpointProvider>,
    /// The loops each provider can run on, by provider id, its default first. A daemon older than the field leaves it out.
    #[serde(default)]
    pub loops: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcpAgent {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EndpointProvider {
    pub id: String,
    pub label: String,
    pub kind: EndpointKind,
    /// The native sign-in this endpoint is a vendor's API key beside (an Anthropic key beside `claude`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beside: Option<String>,
    /// What it gives back, where that is known before its server answers (`text`, `decisions`, `image`…); absent is text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub produces: Option<Vec<String>>,
}

open_enum! {
    /// Weights the sandbox runs itself, or a server it was pointed at.
    pub enum EndpointKind {
        Endpoint = "endpoint",
        LocalModel = "localmodel",
    }
}

/// A provider's catalog (`ModelsSchema`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Models {
    /// In the provider's own order.
    pub models: Vec<Model>,
    /// Which model a fresh conversation starts on.
    pub default: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badges: Option<Vec<ModelBadge>>,
    /// The effort levels the provider publishes for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<String>>,
    /// Set where it may only write one-shot jobs (a commit message, a title), never run a chat turn, and why.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub helper_only: Option<String>,
    /// What an endpoint's Reasoning field declares for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<Reasoning>,
    /// Set where it is one thinking level of another model under an id of its own: the row that offers that level as an
    /// effort, which a picker lists in its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folded_into: Option<String>,
    /// It thinks before it answers whatever a turn says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub always_thinks: Option<bool>,
}

open_enum! {
    pub enum ModelBadge {
        Reasoning = "reasoning",
        Fast = "fast",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reasoning {
    pub mode: ReasoningMode,
    /// The effort tiers its template takes, in any order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_efforts: Option<Vec<String>>,
}

open_enum! {
    /// `inherit` sends an effort as any route does; `omit` never sends one.
    pub enum ReasoningMode {
        Inherit = "inherit",
        Omit = "omit",
    }
}

/// A provider's connected accounts (`OauthAccountListSchema`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AccountList {
    pub accounts: Vec<Account>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// What a message's `account` names.
    pub id: String,
    pub label: String,
    pub connected_at: Millis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    /// Its credential can no longer be renewed: somebody has to sign in again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_reauth: Option<bool>,
    /// Which of the provider's sign-ins it was made with, where it has several: one made for a loop of its own runs only that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    /// The last reading of its plan limits; absent where the provider publishes none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AccountUsage>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum AccountUsage {
    Grouped {
        groups: Vec<AllowanceGroup>,
        measured_at: Millis,
    },
    /// Sandboxes released before allowance groups send one flat list.
    Legacy {
        windows: Vec<LegacyUsageWindow>,
        measured_at: Millis,
    },
}

impl AccountUsage {
    pub fn windows(&self) -> impl Iterator<Item = &WindowReading> {
        let (groups, legacy) = match self {
            Self::Grouped { groups, .. } => (groups.as_slice(), &[][..]),
            Self::Legacy { windows, .. } => (&[][..], windows.as_slice()),
        };
        groups
            .iter()
            .flat_map(|group| &group.windows)
            .map(|window| &window.reading)
            .chain(legacy.iter().map(|window| &window.reading))
    }
}

/// The models a provider meters together, and the windows it meters them in, longest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AllowanceGroup {
    /// `plan` for what every model spends, `gemini` and `3p` for Google's families.
    pub id: String,
    /// The provider's name for those models; absent for a plan's whole allowance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub gates: WindowGates,
    pub windows: Vec<UsageWindow>,
}

/// One plan limit (`UsageWindowSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub id: String,
    /// How long it runs, where the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub period_seconds: Option<u32>,
    /// When it would run dry at the pace it is being spent, in epoch seconds; absent where it lasts to its reset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_out_at: Option<Secs>,
    /// The window of the same group it spends into: a five-hour session is within its week.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub within: Option<String>,
    /// The provider rounds the figure to a whole percent, so one read at 100 may still serve.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rounded: Option<bool>,
    #[serde(flatten)]
    pub reading: WindowReading,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LegacyUsageWindow {
    /// The provider's own key for the pool.
    pub kind: String,
    #[serde(flatten)]
    pub reading: WindowReading,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowReading {
    /// How full it is, 0 to 100.
    pub utilization: f64,
    /// When it opens again, in epoch seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<Secs>,
    pub gates: WindowGates,
}

/// Which models spend a pool: `all`, `none` (shown, never binding), or those its names match.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WindowGates {
    Word(String),
    Models { models: Vec<String> },
}

impl WindowGates {
    /// A pool nothing spends, which never binds a turn.
    pub fn gates_nothing(&self) -> bool {
        matches!(self, WindowGates::Word(word) if word == "none")
    }
}
