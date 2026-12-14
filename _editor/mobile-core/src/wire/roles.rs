//! The roles a turn can act as (`roles.list`, served at `/personas`), and the access profiles that bound them, which
//! say whether a role is read-only.
//!
//! Two roles are built in rather than listed: All accounts (`full-access`, what a message naming no role wears with a
//! person watching) and No accounts (`no-accounts`). The composer draws those itself.

use super::endpoint::Endpoint;
use super::lenient::open_enum;
use serde::{Deserialize, Serialize};

/// [`RolesList`]. Every reader may ask, guests included.
pub const ROLES: Endpoint = Endpoint::get("/personas");
/// [`AccessProfiles`]. A maintainer's read, or whoever holds the people right: anyone else is answered 403.
pub const ACCESS_PROFILES: Endpoint = Endpoint::get("/access/profiles");

/// What a message's `actsAs` names for All accounts; sending no role means the same with a person watching.
pub const ALL_ACCOUNTS: &str = "full-access";
/// What a message's `actsAs` names for No accounts.
pub const NO_ACCOUNTS: &str = "no-accounts";

/// `RolesListSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RolesList {
    pub roles: Vec<Role>,
    /// The accounts connected now, by id.
    pub connected: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Role {
    pub id: String,
    /// Absent falls back to the id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The signed-in accounts it speaks through, by id.
    pub capabilities: Vec<String>,
}

/// `AccessProfilesListSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AccessProfiles {
    pub profiles: Vec<AccessProfile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccessProfile {
    pub id: String,
    pub origin: String,
    /// The roles it holds, by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roles: Option<Vec<String>>,
    /// The most a turn under it may do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<ToolCeiling>,
}

/// `ToolCeilingSchema`, the two shelves that make a role read-only.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ToolCeiling {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<FilesCeiling>,
    /// False takes commands away.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<bool>,
}

open_enum! {
    /// The most a turn may do with files, ranked in this order.
    pub enum FilesCeiling {
        Nothing = "none",
        Read = "read",
        Write = "write",
    }
}

impl FilesCeiling {
    /// Its rank, lowest first; a value this build does not know ranks as `write`, which limits nothing.
    pub fn rank(&self) -> u8 {
        match self {
            FilesCeiling::Nothing => 0,
            FilesCeiling::Read => 1,
            FilesCeiling::Write | FilesCeiling::Other(_) => 2,
        }
    }
}
