//! The `/` commands an agent publishes (`GET /agent/commands`), as its provider last listed them.

use super::endpoint::{Endpoint, query};
use serde::{Deserialize, Serialize};

/// With [`commands_query`]: [`AgentCommands`]. Every reader may ask, guests included.
pub const COMMANDS: Endpoint = Endpoint::get("/agent/commands");

/// `?agent=<provider>`, or nothing for Claude's.
pub fn commands_query(provider: Option<&str>) -> String {
    query(&[("agent", provider.map(str::to_owned))])
}

/// `AgentCommandsSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AgentCommands {
    pub commands: Vec<AgentCommand>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCommand {
    /// Without its slash.
    pub name: String,
    pub description: String,
    /// What its argument looks like.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// The agent's own (true) or one somebody wrote (false); absent when the runtime does not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub builtin: Option<bool>,
}
