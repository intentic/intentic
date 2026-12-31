//! The board: every conversation's card (`AgentSummarySchema`), as `GET /agents` lists them and the `/events` agents
//! frame republishes them. Typed are what a card draws and what `lanes.rs` files it by; the rest of the summary (the
//! land's drafting story, delivery, prompt-cache timing, reach, review tallies) is the web's, read by nothing here.

use super::endpoint::Endpoint;
use super::lanes::Lane;
use super::lenient::{Millis, Secs, Seq, True, open_enum};
use super::seal::SealView;
use serde::{Deserialize, Serialize};

/// The live fleet, archived conversations left out: [`AgentsList`].
pub const AGENTS: Endpoint = Endpoint::get("/agents");
/// One conversation's card, `{id}`: [`AgentSummary`].
pub const AGENT: Endpoint = Endpoint::get("/agents/{id}");
/// Stamps the read marker behind one card's unread badge, `{id}`: answers the card. Reading never counts as activity.
pub const SEEN: Endpoint = Endpoint::post("/agents/{id}/seen");
/// Clears every unread badge: answers the refreshed [`AgentsList`].
pub const SEEN_ALL: Endpoint = Endpoint::post("/agents/seen");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentsList {
    pub agents: Vec<AgentSummary>,
    /// The fleet revision: drop any list older than the newest roster already applied.
    pub rev: Seq,
    /// Automation wakes waiting for a yes, drawn at the head of the Attention lane. Kept whole and unread for now.
    #[serde(default)]
    pub held: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSummary {
    pub id: String,
    /// The first prompt cut to a line, unless renamed. Absent until a turn has named it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// One word for the kind of work (fix, audit), which tints a card; never part of its name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_action: Option<String>,
    /// The title as a list draws it: its subject, and what about it. Absent for one a person wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_short: Option<TitleShort>,
    pub status: AgentStatus,
    /// The sentence the last turn died on, and its error frame's code (`rate_limit`, `sandbox-memory-low`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_resets_at: Option<Secs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_held: Option<bool>,
    /// What carries it on with nobody pressing anything, and when; absent when only a press moves it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<AgentNext>,
    /// Where its card belongs on the board; absent from a sandbox older than it, and on an archived conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board: Option<BoardPlace>,
    /// The model provider, an open string (`claude`, `codex`, an extension's own).
    pub provider: String,
    pub harness: AgentHarness,
    /// The runner it runs on; absent means this sandbox.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Whether that turn was to think before it answered, and to be served faster.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// What a person picked for its next turn, on any device, until that turn begins: over what the fields above say
    /// its last one ran on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picked: Option<AgentPick>,
    /// Its worktree branch (`agent/<id>`); absent for one working in the shared tree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Which role its last turn acted as: who it speaks as now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_acts_as: Option<String>,
    /// Set when an outside message opened it (a chat mention, a webhook) rather than a person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<AgentOrigin>,
    /// Who asked for the first turn: an email, `token:<label>`, or `agent:<id>` for a child (see `parent` in `lanes.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// Set for a session opened on another conversation's finished work; its `of` names that one, its `kind` what for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh: Option<serde_json::Value>,
    /// The conversation it was cut from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<ForkedFrom>,
    /// The member answerable for it now; absent until somebody claims it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<SessionOwner>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<f64>,
    /// It is kept for good, so its person may start a new topic in it; a home of one's own is one, and nobody else's to
    /// start over.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_lived: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home: Option<bool>,
    /// Whether its next message is cheaper in a fresh session of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh_pays: Option<FreshPays>,
    /// The clock of the cache its next message would read back; absent where nobody knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_cache: Option<PromptCache>,
    /// The last tool it reached for and the item it is on, while a turn runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<AgentActivity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checklist: Option<Checklist>,
    /// When the running turn started; absent when none runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<Millis>,
    /// The run under way, which a stop names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue: Option<ConversationQueue>,
    /// When it last did something. Reading it does not count.
    pub updated_at: Millis,
    /// When somebody last opened it; activity after this is what makes it unread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seen_at: Option<Millis>,
    /// Since when somebody's composer has held an unsent message for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsent_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<Millis>,
    // Area 1 (board & navigation): what a card's clock, ring, corner and menu read.
    /// When its model provider last answered it: what a card's "how long ago" counts from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_at: Option<Millis>,
    /// What its last turn left open; read for when that turn ended, on a sandbox older than `answered_at`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unfinished: Option<Unfinished>,
    /// What kind of failure `failure_code` is (`access`, `outage`, ...), as the sandbox's own table reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_kind: Option<String>,
    /// `failure` is the sandbox's own sentence rather than the provider's words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_own: Option<bool>,
    /// The provider session behind the last turn, which the board's filter finds a card by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Workflow runs it started that are still going; only their presence is read (a Stop all is offered).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_runs: Option<Vec<serde_json::Value>>,
    /// Its permission cards are approved without asking: marked itself, or following the conversation that started it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_approve: Option<AutoApprove>,
    pub attention: AgentAttention,
    /// The oldest permission its running turn waits on, answerable from the card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_ask: Option<PermissionAsk>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub land_failure: Option<LandFailure>,
    /// Why its work will not merge: `workspace` (the reader's own uncommitted edits), `diverged`, `binary`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_causes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_uses: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagents: Option<SubagentCount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<DiffCount>,
    #[serde(default, rename = "loop", skip_serializing_if = "Option::is_none")]
    pub loop_: Option<AgentLoop>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<WorkflowStep>,
    /// Outside conditions it is waiting on, each of which wakes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watches: Option<Vec<AgentWatch>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub awaiting_wake: Option<bool>,
    /// Commands it left running past their own call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jobs: Option<Vec<AgentJob>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs: Option<Vec<NeedSummary>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reactions: Option<Vec<Reaction>>,
    // Area 4 (conversation chrome): what the session sheet and the strips over the composer read.
    /// Its own answer to whether finished work lands by itself; absent follows the sandbox's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_land: Option<bool>,
    /// Set where somebody who may not land it asked for it to be; only its presence is read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub land_requested: Option<serde_json::Value>,
    /// Its own answer to whether its turns go ahead without asking; absent follows its starter or the guardrails.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proceed_without_asking: Option<bool>,
    /// The reader's own answer to how much of it reaches them; nobody else's is sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notify: Option<Vec<NotifyChoice>>,
    /// The reader's own address where they asked to be told when it is next done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tell_when_done: Option<Vec<String>>,
    /// Who took part besides its starter and owner: they hear its news by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub participants: Option<Vec<Participant>>,
    /// The daemon's reading of what a person's Continue does now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub press: Option<AgentPress>,
    /// The presses its chat takes now, each under the id a press names; absent from a sandbox older than it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<ChatState>,
    /// How many turns in a row ended on the same failure before the model answered; absent below two.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_repeats: Option<u32>,
    /// What its last reply asked of a person and what it offered to do besides, each answered where it is read
    /// (`client/left.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_open: Option<LeftOpen>,
    /// The extension whose backend opened it, and the job it named: every run of one job rides one card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension: Option<OpeningExtension>,
    /// Set while the workspace no longer holds all it landed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landed_presence: Option<LandedPresence>,
    /// What of it reaches the reader, in a sandbox several people share.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hears: Option<CardHears>,
    /// Set on a private conversation, as this reader is shown it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seal: Option<SealView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TitleShort {
    pub subject: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// The daemon's word on what of a card is the reader's (`CardHearsSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardHears {
    /// What it asks waits on them.
    pub asks: bool,
}

/// Who opened a conversation where no person did (`OpeningExtensionSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpeningExtension {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job: Option<String>,
}

/// How much of what it landed the workspace still holds, in paths.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LandedPresence {
    pub landed: f64,
    pub present: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_by: Option<RemovedBy>,
    /// They went by the conversation's own Undo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undone: Option<True>,
}

/// Who took the rest out: `agent`, or a person throwing it away.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemovedBy {
    pub kind: String,
}

/// What a turn said it left undone (`LeftOpenSchema`), read by the daemon off its closing words.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftOpen {
    /// When the turn that said it ended.
    pub at: Millis,
    pub run: String,
    pub items: Vec<LeftOpenItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftOpenItem {
    /// Names it within its conversation, for setting it aside.
    pub id: String,
    pub text: String,
    /// Absent where no model sorted it: work it could do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<LeftOpenKind>,
    /// Set on an owner's item that is a question; absent on something only a person can do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asks: Option<LeftOpenAsks>,
    /// It takes a password, a key or a code: what an owner's item asks for, or what the agent needs to do a work one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<True>,
    /// Nothing follows from it for the agent: Done, or No to a question, is the end of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends: Option<True>,
    /// The card it only asks to have answered: that card stands in its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<LeftOpenCard>,
}

/// A card waiting in another conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftOpenCard {
    pub conversation_id: String,
    /// The need it is; absent on a card only that conversation draws.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub need: Option<String>,
}

open_enum! {
    pub enum LeftOpenKind {
        /// Something it did not do, or found and left.
        Work = "work",
        /// A decision or an act only a person can take.
        Owner = "owner",
        /// Finished work that waited for a deploy: shown to nobody since 2026-12-22.
        Rollout = "rollout",
    }
}

open_enum! {
    pub enum LeftOpenAsks {
        YesNo = "yes-no",
        /// It takes the person's own choice or words.
        Open = "open",
    }
}

/// The daemon's one reading of where a card belongs (`BoardPlaceSchema`), which `lanes.rs` draws the board from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardPlace {
    /// The lane its own standing files it in.
    pub lane: Lane,
    /// What holds it there; absent from a sandbox older than 1.470.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<BoardWhy>,
    /// Set when it is drawn in another card's tray.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rides: Option<BoardRide>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardRide {
    /// The conversation it rides under, which may ride under another.
    pub under: String,
    /// The lane it asks that card to stand in: Attention calls the reader through it.
    pub asks: Lane,
}

open_enum! {
    /// What holds a card where it is, as its corner says it (`models/board/why.ts`).
    pub enum BoardWhy {
        Limit = "limit",
        Held = "held",
        Plan = "plan",
        Capability = "capability",
        Need = "need",
        Credential = "credential",
        Question = "question",
        Permission = "permission",
        Conflict = "conflict",
        Edits = "edits",
        LeftOpen = "leftOpen",
        CouldntLand = "couldntLand",
        NeedsInput = "needsInput",
        Failure = "failure",
        Error = "error",
        Interrupted = "interrupted",
        Stopping = "stopping",
        Stopped = "stopped",
        WaitingOn = "waitingOn",
        Nothing = "none",
    }
}

open_enum! {
    /// What a person asked to hear of a conversation.
    pub enum NotifyLevel {
        All = "all",
        Asks = "asks",
        Nothing = "none",
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotifyChoice {
    /// Lowercased.
    pub email: String,
    pub level: NotifyLevel,
    pub at: Millis,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Participant {
    /// Lowercased.
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub since: Millis,
    /// prompt, answer, land or mention.
    pub via: String,
}

/// What Continue does now: nothing, or carry on from how the last turn ended.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AgentPress {
    None,
    Continue {
        ending: PressEnding,
    },
    /// A kind this build does not know: nothing to offer.
    #[serde(other)]
    Other,
}

/// What its chat shows and takes (`ChatStateSchema`), the part a phone's presses name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatState {
    pub situation: String,
    pub offers: Vec<ChatOffer>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatOffer {
    /// `stop`, `answer` or `continue`.
    pub kind: String,
    pub id: String,
}

/// How the last turn ended (`TurnEndingSchema`), the part a phone says.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PressEnding {
    pub reason: EndingReason,
    /// The daemon holds the refused turn whole; kept as it came.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<serde_json::Value>,
    /// When a spent allowance reopens, epoch seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<Secs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_at: Option<Secs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retries: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled: Option<bool>,
    /// An outage that was the sandbox's own internet connection rather than its provider.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offline: Option<bool>,
}

open_enum! {
    /// A Stop or a daemon killed under the turn, a spent allowance, a provider that refused it, its safety classifier.
    pub enum EndingReason {
        Limit = "limit",
        Outage = "outage",
        Stopped = "stopped",
        Flagged = "flagged",
    }
}

open_enum! {
    /// `stopping`/`stopped` are the two halves of a Stop; `dismissing` the same for a waved-away question; `resuming`
    /// a turn the sandbox is already putting right; `landing` work being merged right now; `ready` clean work held on
    /// its branch because auto-land is off; `interrupted` a turn the daemon died under.
    pub enum AgentStatus {
        Idle = "idle",
        Running = "running",
        Awaiting = "awaiting",
        Stopping = "stopping",
        Dismissing = "dismissing",
        Stopped = "stopped",
        Resuming = "resuming",
        Landing = "landing",
        Ready = "ready",
        Landed = "landed",
        Conflict = "conflict",
        Error = "error",
        Interrupted = "interrupted",
    }
}

open_enum! {
    /// Which agentic loop runs it.
    pub enum AgentHarness {
        Native = "native",
        ClaudeCode = "claude-code",
        Codex = "codex",
        Opencode = "opencode",
        Pi = "pi",
        Muse = "muse",
        Vendor = "vendor",
    }
}

/// Which kinds of waiting-for-you it is doing.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AgentAttention {
    pub plan: bool,
    pub question: bool,
    pub permission: bool,
    pub capability: bool,
    /// Waiting on a named person to release a credential: the one pause the reader may not be able to clear.
    pub credential: bool,
    pub conflict: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub need: Option<bool>,
    /// Its last turn said it left work undone.
    #[serde(default, rename = "leftOpen", skip_serializing_if = "Option::is_none")]
    pub left_open: Option<bool>,
}

/// `ForkedFromSchema`: what it was cut from, after how many messages; `files` is `then` (as they were there) or `now`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkedFrom {
    pub conversation_id: String,
    pub index: f64,
    pub files: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOrigin {
    pub automation_id: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
}

/// When a fresh session pays (`FreshPaysSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FreshPays {
    Now,
    /// Only once its cache is gone.
    Cold,
    /// A value this build does not know, kept as it was sent.
    #[serde(untagged)]
    Other(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptCache {
    /// When its last request touched it, and how long it lives from then, in milliseconds.
    pub at: Millis,
    pub ttl_ms: i64,
    /// The next message goes to another account or model than the last, which has a cache of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<True>,
}

/// What a person picked for a conversation's next turn (`AgentPickSchema`). What it leaves out stays the conversation's
/// own on the provider it already runs on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentPick {
    /// The model provider. The contract calls it `agent`.
    #[serde(rename = "agent")]
    pub provider: String,
    pub harness: AgentHarness,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionOwner {
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub since: Millis,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AgentActivity {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub todo: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Checklist {
    pub done: f64,
    /// Never zero: a conversation that kept no list carries no checklist at all.
    pub total: f64,
    /// Items marked in progress and not yet done; absent when none is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doing: Option<f64>,
}

/// What a turn left open; only when it ended is read here.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Unfinished {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<Millis>,
}

open_enum! {
    /// `own` when marked itself, `inherited` from the conversation that started it.
    pub enum AutoApprove {
        Own = "own",
        Inherited = "inherited",
    }
}

/// What carries a conversation on by itself (`AgentNextSchema`): the one reading its lane and its corner take.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AgentNext {
    /// A held turn goes again at `at`, or moves `onto` another account.
    Rerun {
        at: Millis,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        onto: Option<String>,
        /// It goes as the internet connection is back, which no clock answers.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offline: Option<bool>,
    },
    /// Held for memory: it goes once memory has stayed free a while.
    Room,
    /// Messages booked for a time: the soonest at `at`.
    Send { at: Millis, count: u32 },
    /// Messages booked for after another conversation's work lands, or, with `turn`, for its turn to end.
    Land {
        after: String,
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn: Option<bool>,
    },
    /// A kind this build does not know: still something that carries it on.
    #[serde(other)]
    Other,
}

/// Messages waiting for its next turn, and whether they are held.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationQueue {
    pub items: Vec<QueuedMessage>,
    pub revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<QueuePause>,
    /// For a `scheduled` pause: the instant the queue goes, or the conversation it waits to see landed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
}

open_enum! {
    pub enum QueuePause {
        Stopped = "stopped",
        Refused = "refused",
        Scheduled = "scheduled",
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessage {
    pub id: String,
    pub text: String,
    /// Who it is from: `person`, `sandbox` or `agent`.
    pub voice: String,
    pub queued_at: Millis,
    pub revision: u64,
    /// Files that go with it, as workspace paths.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    /// `after` waits for that conversation's turn to end, not for its work to land.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_turn: Option<True>,
    /// The spent allowance `until` waits out, where that is what it was booked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reopen_of: Option<QueuedReopen>,
    /// A Continue booked for later rather than words: `text` is empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continues: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QueuedReopen {
    /// The provider.
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionAsk {
    /// What a reply names (`act::Reply::Permission`).
    pub request_id: String,
    /// What it asks to do, on one line.
    pub ask: String,
    /// The program it holds, with highlight spans; drawn by the web, kept whole here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LandFailure {
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub at: Millis,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubagentCount {
    pub running: f64,
    pub total: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiffCount {
    pub files: f64,
    pub insertions: f64,
    pub deletions: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLoop {
    /// running, done, exhausted, stalled, overspent, stopped, error, unpriced.
    pub state: String,
    pub iteration: u64,
    pub max_iterations: u64,
    pub goal: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowStep {
    pub run_id: String,
    pub name: String,
    pub step: String,
    pub index: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentWatch {
    pub id: String,
    pub note: String,
    pub interval_seconds: u64,
    pub deadline_at: Millis,
    /// A time it set itself, which checks nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentJob {
    pub id: String,
    pub label: String,
    pub session: String,
    pub started_at: Millis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    /// Sitting at a prompt for input since then: with an armed `watch`, the job holds the conversation's wait.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_wait: Option<JobInputWait>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watch: Option<String>,
    /// Left running for the person: it wakes nothing and is theirs to stop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handed: Option<bool>,
    /// The ports it listens on, as far as the sandbox has seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ports: Option<Vec<u32>>,
    /// Who stopped it (`turn`, `person`, `agent`), from the moment the stop is asked; absent for one that exited by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JobInputWait {
    pub since: Millis,
    pub program: String,
}

/// A need the conversation raised, as its card lists it; its live state is the needs store's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NeedSummary {
    pub id: String,
    /// capability, secret, grant, release, environment, automation.
    pub kind: String,
    pub title: String,
    /// open, working, met, declined, cancelled.
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reaction {
    pub emoji: String,
    /// Everyone wearing it, oldest first; never empty.
    pub by: Vec<Reactor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reactor {
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub at: Millis,
}
