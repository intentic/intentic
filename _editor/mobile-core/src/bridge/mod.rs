//! How the app talks to the core. Kotlin (and later Swift) sends a [`Request`] as JSON through one function and gets
//! [`Event`]s back as JSON through one callback; `messages.rs` is the only place their shapes are written, and
//! typeshare generates the app's types from it (`scripts/messages.sh`). Rows a list draws every frame cross by
//! hand-written functions instead, as a string and an `int[]` of spans, so a scroll never parses JSON.

mod jni;
mod messages;

pub use messages::{
    BoardCard, BoardLane, CardAnswer, CardOption, CardQuestion, CardRow, CardRowKind, Config,
    Event, LinkState, OfferKind, Outcome, PermissionDecision, Request, RowChange, SandboxAccess,
    SandboxLogo, SandboxRow, SessionState, WebDaemonSession,
};
// Area 4 (conversation chrome).
pub use messages::{
    AskCard, Booked, EndingKind, ForkFiles, ForkOf, MessageActions, NotifyLevel, ReportReason,
    SessionFacts, SessionJob, SessionPress, WayOut,
};
// Area 3, the composer.
pub use messages::{
    AccountChoice, AgentMode, BranchChoice, CommandChoice, DraftWords, ModelChoice, ModelProvider,
    RoleChoice, RunnerChoice, SendOptions, StartBranch,
};
// What accounts have left, and the drafts on their own.
pub use messages::{AccountStanding, AccountUsage, DraftCard, PlanLimit, ProviderUsage};
// Area 1 (board & navigation).
pub use messages::{
    AgentHit, AutoApproveMark, CardReaction, FailureKind, LandFailed, Placement, Ring, RingSeal,
    Standing,
};
// Redesign area 2 (core): asks on the board, the bar's counts, other sandboxes' waiting counts.
pub use messages::{BarCounts, BoardAsk, CardPick, SandboxWaiting};
// Redesign area 3 (shell): More's "Needs you" rows.
pub use messages::{NeedsKind, NeedsRow};
// Redesign area 3b (shell): the board's moon.
pub use messages::WhenAway;
// What a reply left for the person, the answers to it, what waits elsewhere, and secrets given in an answer.
pub use messages::{
    AskElsewhere, GivenSecrets, LeftAnswer, LeftItem, LeftKind, LeftOver, LeftPick,
};
