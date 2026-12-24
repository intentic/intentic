//! A person's unsent words, held by the sandbox: `schemas/composer-drafts.ts`. The rules they are kept by are
//! `client/drafts.rs`.

use super::{Endpoint, Millis, True};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The person's drafts: [`ComposerDrafts`].
pub const DRAFTS: Endpoint = Endpoint::get("/agents/drafts");
/// [`DraftWrite`] in, [`DraftWritten`] out.
pub const WRITE_DRAFT: Endpoint = Endpoint::post("/agents/{id}/draft");
/// [`DraftClear`] in, [`DraftWritten`] out.
pub const CLEAR_DRAFT: Endpoint = Endpoint::post("/agents/{id}/draft/clear");

/// What a composer holds: the words, the files staged with them, and who they go to when they open a conversation, which
/// the app keeps as another composer picked it and never reads.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Words {
    pub text: String,
    /// Workspace paths already uploaded.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serves: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fork_of: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh_of: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerDraft {
    pub conversation_id: String,
    #[serde(flatten)]
    pub words: Words,
    /// When a composer first held them unsent.
    pub since: Millis,
    /// Moves with every write of any of the person's drafts.
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerDrafts {
    pub drafts: Vec<ComposerDraft>,
    /// The newest revision handed out when this was read: a draft held at a later one was written after the read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
    /// How many times the drafts had moved in the daemon's run when this was read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<u64>,
    /// The person's marks on conversations not started yet, unread here.
    pub reactions: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DraftWrite {
    pub id: String,
    #[serde(flatten)]
    pub words: Words,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<Millis>,
    /// The revision these words were edited from. Without one they go over whatever the sandbox holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DraftWritten {
    /// The draft as it now stands; absent when there is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<ComposerDraft>,
    /// Nothing was written: the draft had moved past the revision named.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict: Option<True>,
    /// The count of moves this one made; absent when it moved nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DraftClear {
    pub id: String,
    /// Clears it only while it is still this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
}
