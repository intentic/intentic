//! What a provider's accounts have left (`schemas/providers/capacity.ts`), as the daemon judged it: each account's plan
//! limits, whether it can serve a turn now, and which one a turn naming none would run on. Pushed on `/events`
//! ([`super::events::SystemEvent::Capacity`]); only where a turn on one model would run is asked for ([`PLACEMENT`]).

use super::endpoint::{Endpoint, query};
use super::lenient::{Millis, Secs, Seq, True, open_enum};
use super::providers::AccountUsage;
use serde::{Deserialize, Serialize};

/// With [`placement_query`]: [`Placed`].
pub const PLACEMENT: Endpoint = Endpoint::get("/usage/placement");

/// `?provider=<provider>&model=<model>`; without a model, for a turn that names none.
pub fn placement_query(provider: &str, model: Option<&str>) -> String {
    query(&[
        ("provider", Some(provider.to_owned())),
        ("model", model.map(str::to_owned)),
    ])
}

/// Where a turn naming no account would run (`PlacementSchema`), among the accounts the reader may spend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placed {
    /// Absent where the provider has no account to choose, or its requests are balanced over all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    pub judged_at: Millis,
    pub narrowed: True,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapacity {
    pub provider: String,
    /// Rises with every one sent since the daemon started.
    pub seq: Seq,
    pub judged_at: Millis,
    /// In the provider's own order; none once the last is disconnected.
    pub accounts: Vec<CapacityAccount>,
    /// Every refusal on file, which the states already account for: kept as it came, unread here.
    #[serde(default)]
    pub refusals: Vec<serde_json::Value>,
    /// The account a turn naming none runs on now, where there is a choice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CapacityAccount {
    /// What a message's `account` names.
    pub account: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Absent until it was measured, and for good where the provider publishes no limits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AccountUsage>,
    pub state: AccountState,
}

/// Whether an account can serve a turn (`AccountStateSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AccountState {
    Ready {
        /// How much of its fullest pool is left, in percent.
        room: f64,
    },
    Spent {
        /// When every full pool has reopened, where the plan says.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reopens_at: Option<Secs>,
    },
    Blocked {
        fix: AccountFix,
        /// Why, in words a person can act on.
        reason: String,
        /// When waiting lifts it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        until: Option<Secs>,
    },
    /// Nothing blocks it and nothing was measured, or a state from a newer daemon.
    #[serde(other)]
    Unknown,
}

open_enum! {
    /// Who can make a blocked account serve again.
    pub enum AccountFix {
        /// Somebody signs in to it again on this sandbox.
        Reconnect = "reconnect",
        /// An organisation's admin hands its seat back.
        Admin = "admin",
        /// Its owner confirms it on the provider's page.
        Verify = "verify",
        /// It lifts by itself.
        Wait = "wait",
        /// Its plan lacks what was asked of it.
        Plan = "plan",
    }
}
