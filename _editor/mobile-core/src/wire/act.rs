//! Acting in a conversation: sending a message, answering a card, stopping a turn.
//!
//! A message carries the sender's own `message_id`. Sending again under an id the daemon already took is answered
//! with what became of it the first time (`duplicate`), never a second delivery, which is what lets an offline outbox
//! resend blindly.

use super::agents::{AgentHarness, AgentPick, AgentSummary};
use super::endpoint::Endpoint;
use super::lenient::{Seq, True};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Starts a turn, says the message into the running one between its tool calls, or queues it behind that one: [`SendMessage`] in, [`MessageReceipt`] out.
pub const SEND: Endpoint = Endpoint::post("/agent");
/// Answers the card a turn is parked on: [`Reply`] in, [`Accepted`] out.
pub const REPLY: Endpoint = Endpoint::post("/agent/reply");
/// Cancels a running turn on the daemon: [`StopTurn`] in, [`StopResult`] out.
pub const STOP: Endpoint = Endpoint::post("/agent/stop");
/// Lets messages that wait in a conversation's queue go now: [`QueueResume`] in, [`QueueResumed`] out.
pub const QUEUE_RESUME: Endpoint = Endpoint::post("/agent/queue/resume");
/// Takes one waiting message out of the queue: [`QueueRemove`] in, [`QueueTakenBack`] out. 412 when it was changed since it
/// was read, 404 when it waits no more.
pub const QUEUE_REMOVE: Endpoint = Endpoint::post("/agent/queue/remove");
/// Books waiting messages for another moment: [`QueueSchedule`] in, the queue out.
pub const QUEUE_SCHEDULE: Endpoint = Endpoint::post("/agent/queue/schedule");
/// Books a Continue: [`QueueContinue`] in, the queue out.
pub const QUEUE_CONTINUE: Endpoint = Endpoint::post("/agent/queue/continue");
/// What a person picked for a conversation's next turn, a waiting message's included: [`PickServing`] in, [`ServingPicked`]
/// out. Taken while a turn runs, which finishes on what it started with.
pub const PICK: Endpoint = Endpoint::post("/agent/pick");
/// What a conversation's next message starts from, `?conversationId=`: [`NextMessage`].
pub const NEXT_MESSAGE: Endpoint = Endpoint::get("/agent/next-message");
/// Reads a new conversation's first message and picks its model (Auto): [`RouteChat`] in, [`ChatRoute`] out.
pub const ROUTE_CHAT: Endpoint = Endpoint::post("/agent/route-chat");

/// The composer's message (`AgentRunSchema`, of which this is the part a phone sends). Every choice left out keeps
/// what the conversation already runs with.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessage {
    /// The words; may be empty when only attaching files.
    pub prompt: String,
    /// Which conversation. The sender chooses it: naming one that does not exist opens it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    /// The sender's id for this message, 1 to 128 characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// Uploaded files, as workspace paths (at most 20).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<String>>,
    /// Paths the prompt `@`-mentions; one that names no file is ignored rather than refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mentions: Option<Vec<String>>,
    /// The model provider (`claude` when left out). The contract calls it `agent`.
    #[serde(default, rename = "agent", skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<AgentHarness>,
    /// Which connected account pays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// Which role the turn speaks as.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acts_as: Option<String>,
    /// Work in the conversation's own copy of the repos rather than the shared tree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolated: Option<bool>,
    /// Where this conversation was cut from, on its first turn only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fork_of: Option<ForkOf>,
    /// Carry on from where the last turn stopped instead of saying anything; `prompt` is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continues: Option<True>,
    // The composer's choices beyond the model (area 3).
    /// `account` was picked by hand: the turn runs there even where the sandbox's records call it spent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_picked: Option<bool>,
    /// This turn's model came from Auto's reading of the message, not a hand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_picked: Option<bool>,
    /// First message: this sandbox (left out) or one of its runners.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<Placement>,
    /// First message: start it private (true) or shared (false).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private: Option<bool>,
    /// First message: whether its finished work lands by itself from now on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_auto_land: Option<bool>,
    /// First message: start from a branch of one repository rather than the main line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_branch: Option<FromBranch>,
    /// First message: start on another conversation's work as it stands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh_of: Option<FreshOf>,
    /// Hold the message until then, epoch milliseconds, instead of starting a turn now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_at: Option<u64>,
    /// Hold the message until that conversation has finished and its work has landed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_after: Option<String>,
    /// With `send_after`: wait only for that conversation's turn to end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_after_turn: Option<True>,
    /// `send_at` is a spent allowance's reopen rather than a time somebody chose.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_at_reopen: Option<True>,
    /// With `continues`: the press on the card this one is (`ChatOffer::id`), refused with 409 once the conversation moved
    /// past it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offer: Option<String>,
    /// How the turn goes on from the conversation ([`NextMessage`]): in a fresh session opened with a summary, or in the
    /// session whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_fresh: Option<True>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carry_whole: Option<True>,
}

/// What a conversation's next message starts from (`NextMessageStartSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NextMessage {
    /// Absent where there is no choice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offer: Option<HandoffOffer>,
}

/// The ways it can go on, each with the tokens it reads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffOffer {
    /// `carry`, `trim` or `summary`: what happens unless the message says otherwise.
    pub suggested: String,
    pub basis: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carry: Option<HandoffCarry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim: Option<HandoffTrim>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<HandoffSummary>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffCarry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffTrim {
    pub tokens: f64,
    pub cleared: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffSummary {
    pub tokens: f64,
    /// What a model reads once to write the summary; absent where none does, and it opens on the latest messages alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reads: Option<f64>,
}

/// Where a new conversation runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Placement {
    Local,
    Runner { id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FromBranch {
    /// `root` for the workspace itself.
    pub repo: String,
    pub branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreshOf {
    pub conversation_id: String,
    pub kind: FreshKind,
}

/// What a conversation opened on another's work is for: a review, a test pass, or the person's own ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FreshKind {
    Review,
    Test,
    Ask,
}

/// What Auto asks of the sandbox about a new conversation's first message (`ChatRouteAskSchema`): only the model.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteChat {
    pub prompt: String,
    /// Workspace paths the message names: its attachments and mentions.
    pub paths: Vec<String>,
    pub model: bool,
}

/// The sandbox's reading (`ChatRouteSchema`), of which the app reads the model half.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ChatRoute {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<RoutedModel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RoutedModel {
    /// Absent when nothing could be chosen and the usual pick stands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pick: Option<ModelPick>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ModelPick {
    pub provider: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

/// `ForkOfSchema`: the conversation cut from, how many of its messages to copy in, and which files to open on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkOf {
    pub conversation_id: String,
    pub keep: u64,
    pub files: ForkFiles,
}

/// `now` is the workspace as it stands; `then` the files as they were at the cut, in a private copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ForkFiles {
    Then,
    Now,
}

/// What became of a message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageReceipt {
    pub delivered: Delivered,
    /// The run it started or was said into: hand it to `attach::AttachTurn`. Absent while it waits in the queue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// The daemon had this id already: this is what became of it then, and nothing new happened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duplicate: Option<True>,
}

/// The messages to let go, as they were queued; every other booking keeps its time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueResume {
    pub conversation_id: String,
    /// Left out, everything waiting goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ids: Option<Vec<String>>,
    /// Who serves the turn they start, when it is not who they were sent to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routing: Option<ResumeRouting>,
}

/// Who serves a turn sent again. A model, effort or account left out keeps what the turn had.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeRouting {
    /// The provider.
    pub agent: String,
    pub harness: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// A person picked `account`: it goes there whatever the sandbox's records say of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_picked: Option<bool>,
}

/// A model, effort or account left out stays the conversation's own on the provider it already runs on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickServing {
    pub conversation_id: String,
    /// The provider.
    pub agent: String,
    pub harness: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

/// The pick as the sandbox now holds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServingPicked {
    pub picked: AgentPick,
}

/// What became of them: the turn they started, or why they wait all the same.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueueResumed {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// One waiting message as it was read (`QueuedMessageRefSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueRemove {
    pub conversation_id: String,
    pub id: String,
    pub revision: u64,
}

/// What taking it back left, of which this is the part a phone reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueueTakenBack {
    pub items: Vec<serde_json::Value>,
    pub revision: u64,
    /// The conversation had nothing but that message, and went with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unopened: Option<bool>,
}

/// Exactly one of `send_at` and `send_after`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSchedule {
    pub conversation_id: String,
    /// Epoch milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_at: Option<u64>,
    /// The conversation whose work, or with `send_after_turn` whose turn, they wait for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_after: Option<String>,
    /// `send_at` is a spent allowance's reopen rather than a time somebody chose.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_at_reopen: Option<True>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_after_turn: Option<True>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ids: Option<Vec<String>>,
}

/// Exactly one of `send_at` and `send_after`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueContinue {
    pub conversation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_at_reopen: Option<True>,
    /// Names the booking, so a press sent twice books it once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Delivered {
    Started,
    Steered,
    Queued,
}

/// An answer to a card, by its `request_id` (`AgentReplySchema`): no conversation id, since request ids are unique.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Reply {
    /// Approving lets the plan run without a prompt per tool. `feedback` goes back to the model as the reason.
    #[serde(rename_all = "camelCase")]
    Plan {
        request_id: String,
        approve: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        feedback: Option<String>,
    },
    /// The chosen labels or the person's own words, keyed by each question's text; `cancelled` dismisses it so the
    /// agent carries on with sensible defaults.
    #[serde(rename_all = "camelCase")]
    Question {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        answers: Option<BTreeMap<String, Vec<String>>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<BTreeMap<String, Vec<String>>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cancelled: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Permission {
        request_id: String,
        decision: Decision,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        feedback: Option<String>,
        /// With `always`: the card's keep-label answer rather than its always-label one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        keep: Option<True>,
        /// For a request to start a subagent: the whole run to start it on instead.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        child: Option<serde_json::Value>,
    },
    #[serde(rename_all = "camelCase")]
    BrowserHelp {
        request_id: String,
        helped: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TerminalHelp {
        request_id: String,
        helped: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    /// Yes keeps the agent waiting while the person sets it up; the reply itself connects nothing.
    #[serde(rename_all = "camelCase")]
    CapabilityOffer { request_id: String, connect: bool },
    /// Yes releases exactly one payment. `approval_id` is the owner's yes on exactly this payment, made on the platform
    /// (`platform::WALLET_APPROVE`), which the wallet's signer asks for above its "pay without asking" ceiling or for a
    /// host off its allow list. A yes without one still releases a payment the signer makes unasked.
    #[serde(rename_all = "camelCase")]
    PaymentOffer {
        request_id: String,
        approve: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        approval_id: Option<String>,
    },
    /// Yes makes a card for exactly one purchase, against the owner's approval of it on the platform (`approval_id`),
    /// without which none is made. The app sends the no; the yes is the web card's, which takes the approval.
    #[serde(rename_all = "camelCase")]
    CardOffer {
        request_id: String,
        approve: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        approval_id: Option<String>,
    },
    /// What the page sent back, as JSON text.
    #[serde(rename_all = "camelCase")]
    PageAsk {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cancelled: Option<bool>,
    },
    /// Only the people the card names may answer, yes or no.
    #[serde(rename_all = "camelCase")]
    CredentialOffer { request_id: String, approve: bool },
}

/// `once` allows this call; `always` what the card's always-label names, for the conversation; `everything` this call
/// and every later one an allow-once could settle; `deny` blocks it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Once,
    Always,
    Everything,
    Deny,
}

/// The daemon's acknowledgement, `{ ok: true }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Accepted {
    pub ok: True,
}

/// Which turn a stop means, so one arriving after that turn settled cannot cancel the next.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum StopTurn {
    /// The run, as sending or attaching named it.
    #[serde(rename_all = "camelCase")]
    Run {
        conversation_id: String,
        run: String,
    },
    /// A send not answered yet has only its message id: cancels the turn that message is in.
    #[serde(rename_all = "camelCase")]
    Message {
        conversation_id: String,
        message_id: String,
    },
    /// Whatever runs now: only for a turn nobody can name (a scheduled automation's).
    #[serde(rename_all = "camelCase")]
    Live { conversation_id: String, live: True },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StopResult {
    pub stopped: bool,
    /// The run live instead of the one named, left running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<String>,
}

// Area 1 (board & navigation): acting on agents by id, from a card's menu and a conversation's alike.

/// Puts conversations away: [`AgentIds`] in, [`AgentsArchived`] out.
pub const ARCHIVE: Endpoint = Endpoint::post("/agents/archive");
/// Brings them back: [`AgentIds`] in, [`AgentsMoved`] out.
pub const UNARCHIVE: Endpoint = Endpoint::post("/agents/unarchive");
/// Deletes the archive for good: nothing in, [`AgentsRemoved`] out.
pub const PURGE: Endpoint = Endpoint::post("/agents/purge");
/// [`AgentRename`] in, the card out.
pub const RENAME: Endpoint = Endpoint::post("/agents/{id}/rename");
/// Has a long-lived conversation's next message open a new topic: [`AgentId`] in.
pub const NEW_TOPIC: Endpoint = Endpoint::post("/agents/{id}/topic");
/// Merges a conversation's work into the workspace: [`AgentLand`] in, [`LandResult`] out.
pub const LAND: Endpoint = Endpoint::post("/agents/{id}/land");
/// [`AgentReact`] in, the card out.
pub const REACT: Endpoint = Endpoint::post("/agents/{id}/react");
/// [`AgentAutoApprove`] in, [`AutoApproved`] out. A maintainer's, never a program's.
pub const AUTO_APPROVE: Endpoint = Endpoint::post("/agents/auto-approve");
/// Its turn, its workflow runs and every agent below it: [`AgentStopFamily`] in, [`FamilyStopped`] out.
pub const STOP_FAMILY: Endpoint = Endpoint::post("/agents/{id}/stop-family");
/// Disarms its watches: [`AgentStopWatching`] in, the card (with `stopped`) out.
pub const STOP_WATCHING: Endpoint = Endpoint::post("/agents/{id}/stop-watching");
/// What was said, in the live fleet and the archive: [`AgentSearchQuery`] as the query string, [`AgentSearchResult`]
/// out.
pub const SEARCH: Endpoint = Endpoint::get("/agents/search");
/// The archive, in the live fleet's shape: `agents::AgentsList`.
pub const ARCHIVED: Endpoint = Endpoint::get("/agents/archived");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentIds {
    /// 1 to 500 of them.
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentsArchived {
    /// What actually moved, whole.
    pub moved: Vec<AgentSummary>,
    /// What stayed on the board, each with the daemon's reason.
    pub failed: Vec<ArchiveRefusal>,
    pub rev: Seq,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchiveRefusal {
    pub id: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentsMoved {
    pub moved: Vec<AgentSummary>,
    pub rev: Seq,
}

/// The ids of what a purge deleted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentsRemoved {
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentRename {
    pub id: String,
    /// 1 to 80 characters.
    pub title: String,
}

/// Every repository or none, everything not merged yet: the press a card's Land makes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentLand {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LandResult {
    /// The whole composed change was applied.
    pub landed: bool,
    /// Anything actually moved.
    pub changed: bool,
    /// What stopped it, per repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflicts: Option<Vec<LandConflict>>,
    /// Nothing applied and nothing failed: work waits on the branch for a deliberate merge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolving: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LandConflict {
    pub repo: String,
    pub paths: Vec<ConflictPath>,
    pub clean: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictPath {
    pub path: String,
    /// workspace (the reader's own edits), diverged, binary.
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentReact {
    pub id: String,
    /// One emoji character.
    pub emoji: String,
    pub on: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentAutoApprove {
    pub ids: Vec<String>,
    pub on: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoApproved {
    /// Each conversation named, as its card reads with the mark on or off.
    pub agents: Vec<AgentSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentStopFamily {
    pub id: String,
    /// One of its workflow runs; absent stops everything.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FamilyStopped {
    pub turn: bool,
    pub runs: u32,
    pub agents: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStopWatching {
    pub id: String,
    /// One watch; absent disarms them all, which is what a card's press means.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watch_id: Option<String>,
}

/// The query string of [`SEARCH`]: the words as typed (spaces kept), and whether capitals matter.
pub fn search_query(query: &str, case_sensitive: bool) -> String {
    super::endpoint::query(&[
        ("query", Some(query.to_owned())),
        ("caseSensitive", case_sensitive.then(|| "true".to_owned())),
    ])
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentSearchResult {
    pub matches: Vec<SearchMatch>,
    /// How many conversations were read.
    pub scanned: f64,
    /// Still reading in the background: the answer can grow.
    pub indexing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchMatch {
    pub id: String,
    /// Absent when the title was the match.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippet: Option<SearchSnippet>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchSnippet {
    pub text: String,
    /// `user` or `agent`.
    pub speaker: String,
    /// How many messages hold the words, this one among them; absent where nothing counted them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<u32>,
}

/// A stop's answer: the card, and whether anything was disarmed (and why not).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopAnswer {
    #[serde(flatten)]
    pub card: AgentSummary,
    pub stopped: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
}
