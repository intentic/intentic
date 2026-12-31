//! What the reader themself may do on a sandbox (`members.self`), and the conversation with their assistant there
//! (`agents.home`). Somebody given their assistant and nothing else is a guest whose `agents` answer is `home`: the
//! web's `useTier.ts` reads the same two fields.

use super::agents::AgentSummary;
use super::endpoint::Endpoint;
use super::lenient::open_enum;
use super::session::MemberTier;
use serde::{Deserialize, Serialize};

/// [`MemberSelf`]: the caller's own access, which any of them may ask, guests included.
pub const SELF: Endpoint = Endpoint::get("/members/self");
/// [`HomeConversation`]: the caller's own conversation with their assistant.
pub const HOME: Endpoint = Endpoint::get("/agents/home");

open_enum! {
    /// Whether a person's conversations run agents (`AgentAccessSchema`).
    pub enum AgentAccess {
        Off = "off",
        Chat = "chat",
        Run = "run",
        /// Their own assistant's conversation, and no other.
        Home = "home",
    }
}

/// `MemberSelfSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemberSelf {
    pub tier: MemberTier,
    pub agents: AgentAccess,
    /// Where they may change files by hand: the schema's own, which nothing here reads.
    pub edit: serde_json::Value,
}

impl MemberSelf {
    /// Their assistant is all they have here.
    pub fn assistant_only(&self) -> bool {
        self.tier == MemberTier::Guest && self.agents == AgentAccess::Home
    }
}

/// `HomeConversationSchema`. A message to the id opens it, when it says `isolated`; the daemon refuses any other opening.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeConversation {
    pub conversation_id: String,
    /// Its card, once a first message opened it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentSummary>,
    /// What becomes of the work it accepts: `itself`, it lands as its turn ends; `asks`, it waits for a maintainer.
    pub lands: String,
}
