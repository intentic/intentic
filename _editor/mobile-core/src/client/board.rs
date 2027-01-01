//! The board's cards from the daemon's agent roster: the web board's lanes, unread rule and family fold
//! (`wire::lanes`), each lane in the web's order, archived agents left off; and each card's face as the web's phone card
//! draws it: the word in its corner (the daemon's `board.why`, or `agentStatus-chips.ts`'s for news), its ring (`agentStatus-lanes.ts` `tileRim`), its failure,
//! and what its long press may offer (`cardMenu.ts`, `cardSwipe.ts`).

use crate::bridge::{
    AutoApproveMark, BoardCard, BoardLane, CardGroup, CardPick, CardReaction, CardTitle,
    FailureKind, LandFailed, Ring, RingSeal, Standing, TitleMark,
};
use crate::wire::agents::{
    AgentNext, AgentPress, AgentStatus, AgentSummary, AutoApprove, BoardWhy, LeftOpenKind,
};
use crate::wire::lanes::{Fold, Lane, Reading, fold, urgency};

/// The live board: archived agents left off, children folded into their host's tray, the lanes one after another, each in
/// its own order: Active by [`Reading`], the others newest activity first (a card its children lifted into Attention by
/// their newest call). The order holds still while turns run, so a card moves only when something became of it. `me` is the signed-in address, for the reactions it wears;
/// `plain` says their sandbox runs hands-off.
pub(super) fn cards(agents: &[AgentSummary], me: Option<&str>, plain: bool) -> Vec<BoardCard> {
    let live: Vec<AgentSummary> = agents
        .iter()
        .filter(|agent| agent.archived_at.is_none())
        .cloned()
        .collect();
    let folded = fold(&live);
    let mut ordered: Vec<&AgentSummary> = live.iter().collect();
    ordered.sort_by_cached_key(|agent| (order(agent, &folded), agent.id.clone()));
    ordered
        .into_iter()
        .map(|agent| card(agent, &live, &folded, me, plain))
        .collect()
}

/// Where a card comes among the rest, the smallest first: its lane, Active's turns under way before what goes by itself,
/// then the clock each is read by, and its last move where two share one.
fn order(agent: &AgentSummary, folded: &Fold) -> (u8, bool, i64, i64) {
    let lane = lane_of(agent, folded);
    let moved = agent.updated_at.0;
    if lane != Lane::Active {
        let called = folded.called_at.get(&agent.id).copied();
        return (urgency(lane), false, -called.unwrap_or(moved).max(moved), 0);
    }
    let read = reading_of(agent, folded);
    if !read.waits {
        return (urgency(lane), false, -read.started_at, 0);
    }
    // What goes any moment goes in the order it was held; anything else that shares an instant reads newest first.
    let tie = if read.goes_at == 0 { moved } else { -moved };
    (urgency(lane), true, read.goes_at, tie)
}

fn lane_of(agent: &AgentSummary, folded: &Fold) -> Lane {
    folded
        .lane
        .get(&agent.id)
        .copied()
        .unwrap_or_else(|| agent.lane())
}

fn reading_of(agent: &AgentSummary, folded: &Fold) -> Reading {
    folded
        .reading
        .get(&agent.id)
        .copied()
        .unwrap_or_else(|| Reading::of(agent))
}

/// What its lane sets it apart in (`laneGroups.ts`); nothing in the archive, which is one pile.
fn group(agent: &AgentSummary, lane: Lane, folded: &Fold) -> Option<CardGroup> {
    match lane {
        _ if agent.archived_at.is_some() => None,
        Lane::Active if reading_of(agent, folded).waits => Some(CardGroup::Next),
        Lane::Finished if routine(agent) => Some(CardGroup::Routines),
        _ => None,
    }
}

/// The last run of an automation or of an extension's job, once it asks nothing of anyone (the web's `isRoutine`): no press
/// owed, no words at risk, nothing that failed.
fn routine(agent: &AgentSummary) -> bool {
    agent.parent().is_none()
        && (agent.extension.is_some() || of_automation(agent))
        && !agent.attention.conflict
        && !matches!(agent.status, AgentStatus::Ready | AgentStatus::Landing)
        && agent.unsent_at.is_none()
        && agent.unfinished.is_none()
        && !needs_reland(agent)
        && land_failure(agent).is_none()
        && (agent.failure.is_none() || agent.limited() || agent.memory_held())
}

/// An automation's run: it says so, or it is one a schedule opened before the sandbox recorded that, whose id is `a-`, the
/// automation's own and a stamp.
fn of_automation(agent: &AgentSummary) -> bool {
    if agent.origin.is_some() {
        return true;
    }
    let minted = agent
        .id
        .strip_prefix("a-")
        .and_then(|id| id.rsplit_once('-'));
    minted.is_some_and(|(automation, stamp)| {
        !automation.is_empty()
            && !stamp.is_empty()
            && stamp
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    })
}

/// Landed work the workspace no longer holds, which the card offers to land again; not what an agent took out on purpose,
/// nor what somebody undid, whose card owes no press and whose new work lands by itself.
pub(super) fn needs_reland(agent: &AgentSummary) -> bool {
    agent.landed_presence.as_ref().is_some_and(|held| {
        held.present < held.landed
            && held.undone.is_none()
            && held.removed_by.as_ref().is_none_or(|by| by.kind != "agent")
    })
}

/// The archive's cards, each under the one it was filed with: no family lifts, nothing calls, every press but Restore
/// withheld.
pub(super) fn archived(agents: &[AgentSummary], me: Option<&str>, plain: bool) -> Vec<BoardCard> {
    let filed = Fold {
        host: fold(agents).host,
        ..Fold::default()
    };
    let mut cards: Vec<BoardCard> = agents
        .iter()
        .map(|agent| card(agent, agents, &filed, me, plain))
        .collect();
    cards.sort_by(|a, b| {
        let at = |card: &BoardCard| card.archived_at.unwrap_or(card.updated_at);
        at(b).total_cmp(&at(a))
    });
    cards
}

/// Its work stays in a copy of its own on purpose, so nobody is asked to land it. Only a hands-off sandbox says so, where
/// work lands by itself otherwise (the web's `keptSeparate`).
pub(super) fn kept_separate(agent: &AgentSummary, plain: bool) -> bool {
    plain
        && agent.status == AgentStatus::Ready
        && agent.auto_land == Some(false)
        && agent.land_requested.is_none()
}

fn card(
    agent: &AgentSummary,
    all: &[AgentSummary],
    folded: &Fold,
    me: Option<&str>,
    plain: bool,
) -> BoardCard {
    let activity = agent.activity.as_ref().and_then(|activity| {
        activity.todo.clone().or_else(|| {
            let tool = activity.tool.as_deref()?;
            Some(match activity.target.as_deref() {
                target if plain => crate::conversation::plain_words(tool, target, None, true),
                Some(target) => format!("{tool} {target}"),
                None => tool.to_owned(),
            })
        })
    });
    let own_lane = agent.lane();
    let lane = lane_of(agent, folded);
    // The children calling the reader through this card, oldest call last.
    let mut calling: Vec<&AgentSummary> = all
        .iter()
        .filter(|child| {
            folded.host.get(&child.id) == Some(&agent.id) && folded.calls.contains(&child.id)
        })
        .collect();
    calling.sort_by_key(|child| std::cmp::Reverse(child.updated_at));
    let own = reason(agent);
    let (standing, family) = match (own, calling.first()) {
        (Some(word), _) => (Some(word), false),
        (None, Some(child)) => (Some(reason(child).unwrap_or(Standing::NeedsYou)), true),
        (None, None) => (scheduled_or_news(agent), false),
    };
    // What is booked in it carries it on: how its last turn ended calls nobody.
    let failure = (!agent.limited() && !agent.memory_held() && !super::chrome::goes_booked(agent))
        .then(|| {
            let words = agent.failure.as_deref();
            words.map(|words| first_line(crate::conversation::without_stderr(words)))
        })
        .flatten()
        // A command of the sandbox's own that failed under the turn: its corner says the turn failed, and the chat's
        // notice holds the words.
        .filter(|line| !line.is_empty() && !line.starts_with("Command failed: "));
    let (land_failure, land_said) = land_failure(agent).unzip();
    BoardCard {
        id: agent.id.clone(),
        title: agent.title.clone(),
        lane: board_lane(lane),
        status: agent.status.as_str().to_owned(),
        working: agent.turn_working(),
        unread: agent.unread(),
        model: agent.model.clone(),
        activity,
        failure,
        updated_at: agent.updated_at.0 as f64,
        parent: agent.parent().map(str::to_owned),
        checklist_done: agent.checklist.as_ref().map(|list| list.done as u32),
        checklist_total: agent.checklist.as_ref().map(|list| list.total as u32),
        standing,
        family_calls: if family { calling.len() as u32 } else { 0 },
        failure_kind: agent.failure_kind(),
        failure_own: agent.failure_own == Some(true),
        land_failure,
        land_said: land_said.flatten(),
        asked: (standing == Some(Standing::LeftOpen))
            .then(|| asked(agent))
            .flatten(),
        ring: ring(agent, own_lane),
        started_at: agent
            .turn_working()
            .then(|| agent.started_at.map(|at| at.0 as f64))
            .flatten(),
        answered_at: agent
            .answered_at
            .or_else(|| agent.unfinished.as_ref().and_then(|left| left.at))
            .unwrap_or(agent.updated_at)
            .0 as f64,
        archived_at: agent.archived_at.map(|at| at.0 as f64),
        branch: agent.branch.clone(),
        session_id: agent.session_id.clone(),
        owner: agent.owner.as_ref().map(|owner| owner.email.clone()),
        auto_approve: agent.auto_approve.as_ref().and_then(|mark| match mark {
            AutoApprove::Own => Some(AutoApproveMark::Own),
            AutoApprove::Inherited => Some(AutoApproveMark::Inherited),
            AutoApprove::Other(_) => None,
        }),
        host: folded.host.get(&agent.id).cloned(),
        calls: folded.calls.contains(&agent.id),
        archived: agent.archived_at.is_some(),
        can_archive: agent.can_archive(),
        clearable: agent.can_archive() && !agent.turn_in_flight() && agent.next.is_none(),
        family_going: agent.family_going(),
        watching: agent.awaiting_wake == Some(true),
        reactions: reactions(agent, me),
        // Filled in by the client from what it keeps beside the roster (asks.rs, the board's optimistic cards).
        ask: None,
        diff_files: agent.diff.as_ref().map(|diff| diff.files as u32),
        diff_insertions: agent.diff.as_ref().map(|diff| diff.insertions as u32),
        diff_deletions: agent.diff.as_ref().map(|diff| diff.deletions as u32),
        started_here: None,
        effort: agent.effort.clone(),
        provider: Some(agent.provider.clone()),
        account: agent.account.clone(),
        picked: agent.picked.as_ref().map(|picked| CardPick {
            provider: picked.provider.clone(),
            model: picked.model.clone(),
            effort: picked.effort.clone(),
            account: picked.account.clone(),
        }),
        continues: super::chrome::continues(agent).then_some(true),
        booked: super::chrome::booked(agent, all),
        kept_separate: kept_separate(agent, plain).then_some(true),
        group: group(agent, lane, folded),
        short: short_title(agent),
        relands: (agent.archived_at.is_none() && needs_reland(agent)).then_some(true),
        cancels: super::chrome::booked_messages(agent),
        others: (lane == Lane::Attention && !asks_reader(agent, &calling)).then_some(true),
    }
}

/// Whether what a card asks, its own or that of a child calling through it, is the reader's: it is, unless their sandbox says
/// it is somebody else's.
fn asks_reader(agent: &AgentSummary, calling: &[&AgentSummary]) -> bool {
    let theirs = |one: &AgentSummary| one.hears.as_ref().is_none_or(|hears| hears.asks);
    (agent.lane() == Lane::Attention && theirs(agent)) || calling.iter().any(|child| theirs(child))
}

fn short_title(agent: &AgentSummary) -> Option<CardTitle> {
    let short = agent.title_short.as_ref()?;
    let mark = match agent.title_action.as_deref() {
        Some("fix") => Some(TitleMark::Broken),
        Some("remove") => Some(TitleMark::Gone),
        _ => None,
    };
    Some(CardTitle {
        subject: short.subject.clone(),
        detail: short.detail.clone(),
        mark: mark.filter(|_| short.detail.is_some()),
    })
}

/// The first of what its last reply left that only the person can answer or do.
fn asked(agent: &AgentSummary) -> Option<String> {
    let left = agent.left_open.as_ref()?;
    left.items
        .iter()
        .find(|item| item.kind == Some(LeftOpenKind::Owner))
        .map(|item| item.text.clone())
}

fn board_lane(lane: Lane) -> BoardLane {
    match lane {
        Lane::Attention => BoardLane::Attention,
        Lane::Active => BoardLane::Active,
        Lane::Finished => BoardLane::Finished,
    }
}

fn first_line(words: &str) -> String {
    let line = words.trim().lines().next().unwrap_or_default().trim();
    line.strip_suffix('.').unwrap_or(line).to_owned()
}

fn reactions(agent: &AgentSummary, me: Option<&str>) -> Vec<CardReaction> {
    agent
        .reactions
        .iter()
        .flatten()
        .filter(|reaction| !reaction.by.is_empty())
        .map(|reaction| CardReaction {
            emoji: reaction.emoji.clone(),
            count: reaction.by.len() as u32,
            mine: me.is_some_and(|me| {
                reaction
                    .by
                    .iter()
                    .any(|by| by.email.eq_ignore_ascii_case(me))
            }),
        })
        .collect()
}

/// Why the card needs the reader, as its corner says it: the daemon's word for it; absent when nothing calls them.
fn reason(agent: &AgentSummary) -> Option<Standing> {
    let Some(why) = agent.board.as_ref().and_then(|place| place.why.as_ref()) else {
        return reason_by_rule(agent);
    };
    Some(match why {
        BoardWhy::Limit => Standing::Limit,
        BoardWhy::Held => Standing::Held,
        BoardWhy::Plan => Standing::ApprovalNeeded,
        BoardWhy::Capability => Standing::SetupNeeded,
        BoardWhy::Credential => Standing::ReleaseNeeded,
        BoardWhy::Question => Standing::Question,
        BoardWhy::Permission => Standing::Permission,
        BoardWhy::Conflict => Standing::LandConflict,
        BoardWhy::Edits => Standing::Edits,
        BoardWhy::LeftOpen => Standing::LeftOpen,
        BoardWhy::CouldntLand => Standing::CouldntLand,
        BoardWhy::NeedsInput => Standing::NeedsInput,
        BoardWhy::Failure => Standing::Failure,
        BoardWhy::Error => Standing::Error,
        BoardWhy::Interrupted => Standing::Interrupted,
        BoardWhy::Stopping => Standing::Stopping,
        BoardWhy::Stopped => Standing::Stopped,
        BoardWhy::WaitingOn => Standing::WaitingOn,
        // A later sandbox's reason has no word here, but it calls the reader all the same.
        BoardWhy::Need | BoardWhy::Other(_) => Standing::NeedsYou,
        BoardWhy::Nothing => return None,
    })
}

/// Which attention flag a card leads with, in the contract's rank, then a land conflict's status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Park {
    Plan,
    Capability,
    Need,
    Credential,
    Question,
    Permission,
    Conflict,
    LeftOpen,
}

fn leading_park(agent: &AgentSummary) -> Option<Park> {
    let ask = &agent.attention;
    [
        (ask.plan, Park::Plan),
        (ask.capability, Park::Capability),
        (ask.need == Some(true), Park::Need),
        (ask.credential, Park::Credential),
        (ask.question, Park::Question),
        (ask.permission, Park::Permission),
        (ask.conflict, Park::Conflict),
        (ask.left_open == Some(true), Park::LeftOpen),
    ]
    .into_iter()
    .find_map(|(raised, park)| raised.then_some(park))
    .or((agent.status == AgentStatus::Conflict).then_some(Park::Conflict))
}

/// compat(daemon<1.470.0): BoardPlace.why. A port of the rule such a sandbox leaves to its clients (`models/board/why.ts`),
/// as it stood when the daemon took it over; it follows no later change of it.
fn reason_by_rule(agent: &AgentSummary) -> Option<Standing> {
    if agent.limited() {
        return Some(Standing::Limit);
    }
    if agent.memory_held() && agent.next.is_none() {
        return Some(Standing::Held);
    }
    if let Some(park) = leading_park(agent) {
        return Some(match park {
            Park::Conflict if agent.conflict_is_yours() => Standing::Edits,
            Park::Plan => Standing::ApprovalNeeded,
            Park::Capability => Standing::SetupNeeded,
            Park::Need => Standing::NeedsYou,
            Park::Credential => Standing::ReleaseNeeded,
            Park::Question => Standing::Question,
            Park::Permission => Standing::Permission,
            Park::Conflict => Standing::LandConflict,
            Park::LeftOpen => Standing::LeftOpen,
        });
    }
    if agent.land_broken() {
        return Some(Standing::CouldntLand);
    }
    if agent.held_by_prompt() {
        return Some(Standing::NeedsInput);
    }
    // An ending something carries on names no reason: the card is Active, and its corner says when it goes.
    if agent.next.is_some() && agent.lane() != Lane::Attention {
        return None;
    }
    if agent.failure_kind().is_some() {
        return Some(Standing::Failure);
    }
    match agent.status {
        AgentStatus::Error => Some(Standing::Error),
        AgentStatus::Interrupted => Some(Standing::Interrupted),
        AgentStatus::Stopping => Some(Standing::Stopping),
        AgentStatus::Stopped => Some(Standing::Stopped),
        AgentStatus::Awaiting => Some(Standing::WaitingOn),
        _ => (agent.lane() == Lane::Attention).then_some(Standing::NeedsYou),
    }
}

/// With no reason: that it goes by itself later outranks news (`standingChip`).
fn scheduled_or_news(agent: &AgentSummary) -> Option<Standing> {
    if matches!(
        agent.next,
        Some(AgentNext::Send { .. } | AgentNext::Land { .. })
    ) {
        return Some(Standing::Scheduled);
    }
    if !agent.unread() {
        return None;
    }
    Some(if agent.seen_at.is_none() {
        Standing::New
    } else {
        Standing::Updated
    })
}

/// Which kind of failure a land that broke was, and the sandbox's own sentence for one no kind names. Git's words are in
/// neither: they are the web's report details. Absent while nothing broke, or once a turn runs again.
fn land_failure(agent: &AgentSummary) -> Option<(LandFailed, Option<String>)> {
    let broke = agent
        .land_failure
        .as_ref()
        .filter(|_| agent.land_broken())?;
    let kind = match broke.code.as_deref() {
        Some("unlinked") => LandFailed::LostLink,
        Some("forker_exited") => LandFailed::ProcessStopped,
        Some("too_many_paths") => LandFailed::TooManyPaths,
        Some("output_limit") => LandFailed::OutputLimit,
        Some("repo_corrupt") => LandFailed::RepoCorrupt,
        Some("git_refused") => LandFailed::GitRefused,
        // compat(daemon<1.470.0): such a sandbox sends git's own words with no code.
        None if broke.reason.starts_with("Command failed: git") => LandFailed::GitRefused,
        _ => return Some((LandFailed::Said, Some(broke.reason.clone()))),
    };
    Some((kind, None))
}

/// The tile's ring (`tileRim`): how far the session got, and nothing else.
fn ring(agent: &AgentSummary, lane: Lane) -> Ring {
    let total = agent.checklist.as_ref().map_or(0, |list| list.total as u32);
    let done = agent
        .checklist
        .as_ref()
        .map_or(0, |list| list.done as u32)
        .min(total);
    if lane == Lane::Finished {
        return Ring {
            segments: total.max(1),
            filled: if total == 0 { 1 } else { done },
            active: 0,
            asking: false,
            seal: RingSeal::Closed,
        };
    }
    let asking = agent.awaiting_user();
    let holding = asking || agent.turn_in_flight();
    if total == 0 {
        return Ring {
            segments: 1,
            filled: 0,
            active: u32::from(holding),
            asking,
            seal: RingSeal::Open,
        };
    }
    if done == total {
        return Ring {
            segments: total,
            filled: done,
            active: 0,
            asking,
            seal: if holding {
                RingSeal::Active
            } else {
                RingSeal::Open
            },
        };
    }
    let doing = if holding {
        agent
            .checklist
            .as_ref()
            .and_then(|list| list.doing)
            .map_or(0, |doing| doing as u32)
            .min(total - done)
    } else {
        0
    };
    Ring {
        segments: total,
        filled: done,
        active: if doing > 0 { doing } else { u32::from(asking) },
        asking,
        seal: RingSeal::Open,
    }
}

impl AgentSummary {
    /// A spent usage limit: needs a person, but nothing is wrong.
    fn limited(&self) -> bool {
        self.status == AgentStatus::Error && self.failure_code.as_deref() == Some("rate_limit")
    }

    /// A message held at the door for memory: nothing ran and nothing failed.
    fn memory_held(&self) -> bool {
        self.status == AgentStatus::Error
            && self.failure_code.as_deref() == Some("sandbox-memory-low")
    }

    /// Literally waiting on an answer; a dead end wants looking at, and owes nobody one.
    pub(super) fn awaiting_user(&self) -> bool {
        let ask = &self.attention;
        ask.plan
            || ask.question
            || ask.permission
            || ask.capability
            || self.status == AgentStatus::Awaiting
    }

    /// What the board may file away (`canArchive`): not a turn in flight (unless a person is ending it), not one
    /// waiting on the reader.
    fn can_archive(&self) -> bool {
        self.archived_at.is_none()
            && (!self.turn_in_flight()
                || matches!(self.status, AgentStatus::Stopping | AgentStatus::Dismissing))
            && !self.awaiting_user()
    }

    /// The kind a coded `error` failed with, as the daemon names it; none for any other status, or a kind this build does
    /// not know.
    fn failure_kind(&self) -> Option<FailureKind> {
        if self.status != AgentStatus::Error {
            return None;
        }
        // Coded as its provider's outage, it was the sandbox's own connection (the web's `endedOffline`).
        if matches!(&self.press, Some(AgentPress::Continue { ending }) if ending.offline == Some(true))
        {
            return Some(FailureKind::Offline);
        }
        match self.failure_kind.as_deref() {
            // The wire's `signedOut` is the variant's name but for its first letter.
            Some(kind) => {
                let (first, rest) = kind.split_at_checked(1)?;
                let name = first.to_uppercase() + rest;
                serde_json::from_value(serde_json::Value::String(name)).ok()
            }
            None => failure_kind_of(self.failure_code.as_deref()?),
        }
    }
}

/// compat(daemon<1.470.0): AgentSummary.failureKind. The contract's table (`policy/failure-codes.ts`) as it stood then.
pub(crate) fn failure_kind_of(code: &str) -> Option<FailureKind> {
    use FailureKind::*;
    Some(match code {
        "session-not-found" | "turn-cap" | "harness-incomplete" | "agent-program-stopped" => {
            CutShort
        }
        "rate_limit" | "trial-exhausted" => Limit,
        "codex-advisory" => Advisory,
        "codex-reauth" | "acp-auth-required" | "claude-reauth" | "claude-token-refused" => {
            SignedOut
        }
        "key-refused" => Key,
        "claude-not-entitled"
        | "account-not-entitled"
        | "account-not-allowed"
        | "account-not-verified"
        | "subscription-required" => Access,
        "provider-outage" | "trial-unavailable" => Outage,
        "trial-model-unavailable"
        | "grok-model-invalid"
        | "codex-model-invalid"
        | "model-unavailable"
        | "model-helper-only"
        | "endpoint-gone" => Model,
        "unknown-command" => Command,
        "context-window-too-small" | "context-overflow" => ContextFull,
        "effort-invalid" | "request-refused" => Settings,
        "privacy-unshielded" | "privacy-instructions" => Privacy,
        "tools-unenforced"
        | "agent-domain-refused"
        | "standby"
        | "agent-busy"
        | "sandbox-memory-low"
        | "workspace-setup"
        | "workspace-broken"
        | "sandbox-disk-low"
        | "isolation-unavailable"
        | "isolation-unsupported" => Held,
        "engine-version-floor" => Update,
        "safeguard-flagged" => Flagged,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::agents::AgentAttention;

    fn agent(id: &str, status: &str) -> AgentSummary {
        serde_json::from_value(serde_json::json!({
            "id": id, "status": status, "provider": "claude", "harness": "native",
            "updatedAt": 1000, "attention": AgentAttention::default(),
        }))
        .unwrap()
    }

    fn one(agent: &AgentSummary) -> BoardCard {
        cards(std::slice::from_ref(agent), Some("ada@example.com"), false).remove(0)
    }

    /// The contract's file, which a checkout of this package alone does not have.
    #[test]
    fn draws_the_order_the_golden_file_holds_as_the_web_does() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../_shared/sandbox-contract/golden/board-order.json"
        );
        let Ok(read) = std::fs::read_to_string(file) else {
            return;
        };
        let golden: serde_json::Value = serde_json::from_str(&read).unwrap();
        let agents: Vec<AgentSummary> = serde_json::from_value(golden["agents"].clone()).unwrap();
        let drawn = cards(&agents, None, false);
        let ids = |lane: BoardLane, group: Option<CardGroup>| -> Vec<&str> {
            let own = drawn
                .iter()
                .filter(|card| card.host.is_none() && card.lane == lane && card.group == group);
            own.map(|card| card.id.as_str()).collect()
        };
        let order = |key: &str| -> Vec<&str> {
            let ids = golden["order"][key].as_array().unwrap();
            ids.iter().map(|id| id.as_str().unwrap()).collect()
        };
        assert_eq!(ids(BoardLane::Attention, None), order("attention"));
        assert_eq!(ids(BoardLane::Active, None), order("working"));
        assert_eq!(ids(BoardLane::Active, Some(CardGroup::Next)), order("next"));
        assert_eq!(ids(BoardLane::Finished, None), order("finished"));
        // In no order here: the app sorts them by the name each wears, which only the page knows of an extension's.
        let mut routines = ids(BoardLane::Finished, Some(CardGroup::Routines));
        routines.sort_unstable();
        let mut named = order("routines");
        named.sort_unstable();
        assert_eq!(routines, named);
        for card in &drawn {
            assert_eq!(
                card.host.as_deref(),
                golden["hosts"][&card.id].as_str(),
                "{}",
                card.id
            );
        }
    }

    #[test]
    fn the_archive_keeps_a_family_together() {
        let mut parent = agent("p", "landed");
        let mut child = agent("c", "landed");
        child.started_by = Some("agent:p".into());
        for filed in [&mut parent, &mut child] {
            filed.archived_at = Some(crate::wire::lenient::Millis(3_000));
        }
        let hosts = |agents: &[AgentSummary]| -> Vec<Option<String>> {
            let cards = archived(agents, None, false);
            cards.into_iter().map(|card| card.host).collect()
        };
        assert_eq!(hosts(&[parent, child.clone()]), [None, Some("p".into())]);
        // One whose parent is not filed stands on its own.
        assert_eq!(hosts(&[child]), [None]);
    }

    #[test]
    fn a_title_is_drawn_in_two_pieces_where_the_sandbox_shortened_it() {
        let mut fixed = agent("a", "landed");
        assert_eq!(one(&fixed).short, None);
        fixed.title_action = Some("fix".into());
        fixed.title_short = serde_json::from_value(
            serde_json::json!({ "subject": "Board cards", "detail": "jump while they stream" }),
        )
        .unwrap();
        let short = one(&fixed).short.unwrap();
        assert_eq!(short.subject, "Board cards");
        assert_eq!(short.detail.as_deref(), Some("jump while they stream"));
        assert_eq!(short.mark, Some(TitleMark::Broken));
        fixed.title_action = Some("remove".into());
        assert_eq!(one(&fixed).short.unwrap().mark, Some(TitleMark::Gone));
        // A mark is on the detail, and there is none.
        fixed.title_short = serde_json::from_value(serde_json::json!({ "subject": "x" })).unwrap();
        assert_eq!(one(&fixed).short.unwrap().mark, None);
    }

    #[test]
    fn says_how_many_booked_messages_filing_it_away_cancels() {
        let mut booked = agent("a", "idle");
        assert_eq!(one(&booked).cancels, None);
        let item = |id: &str, until: Option<i64>| serde_json::json!({ "id": id, "text": "go", "voice": "person", "queuedAt": 1, "revision": 1, "until": until });
        booked.queue = serde_json::from_value(serde_json::json!({
            "items": [item("1", Some(9_000)), item("2", None)], "revision": 1,
        }))
        .unwrap();
        assert_eq!(one(&booked).cancels, Some(1));
        // A sandbox that books its queue whole books every one.
        booked.queue = serde_json::from_value(serde_json::json!({
            "items": [item("1", None), item("2", None)], "revision": 1, "paused": "scheduled", "until": 9_000,
        }))
        .unwrap();
        assert_eq!(one(&booked).cancels, Some(2));
    }

    #[test]
    fn what_waits_on_somebody_else_says_so_unless_a_child_calls_the_reader() {
        let hears = |asks: bool| Some(crate::wire::agents::CardHears { asks });
        let mut theirs = agent("p", "awaiting");
        theirs.attention.question = true;
        assert_eq!(one(&theirs).others, None);
        theirs.hears = hears(false);
        assert_eq!(one(&theirs).others, Some(true));
        let mut child = agent("c", "awaiting");
        child.attention.question = true;
        child.started_by = Some("agent:p".into());
        child.hears = hears(true);
        let drawn = cards(&[theirs, child], None, false);
        assert_eq!(
            drawn.iter().find(|card| card.id == "p").unwrap().others,
            None
        );
    }

    #[test]
    fn landed_work_taken_out_again_is_offered_whole_unless_an_agent_took_it_out_or_it_was_undone() {
        let mut gone = agent("a", "ready");
        let held = |by: &str| {
            serde_json::from_value(
                serde_json::json!({ "landed": 3, "present": 1, "removedBy": { "kind": by } }),
            )
            .unwrap()
        };
        gone.landed_presence = held("user");
        assert_eq!(one(&gone).relands, Some(true));
        gone.landed_presence = held("agent");
        assert_eq!(one(&gone).relands, None);
        gone.landed_presence = serde_json::from_value(
            serde_json::json!({ "landed": 3, "present": 0, "removedBy": { "kind": "person" }, "undone": true }),
        )
        .unwrap();
        assert_eq!(one(&gone).relands, None);
    }

    // (2026-12-28) The card named neither, and the phone's picker read "Any account" over an agent running on one.
    #[test]
    fn a_card_says_whose_account_it_runs_on_and_what_was_picked_since() {
        let mut running = agent("a", "running");
        assert_eq!(one(&running).account, None);
        running.model = Some("claude-opus-5-5".into());
        running.account = Some("claude-max".into());
        let card = one(&running);
        assert_eq!(card.provider.as_deref(), Some("claude"));
        assert_eq!(card.account.as_deref(), Some("claude-max"));
        assert_eq!(card.picked, None);
        // A pick stands beside what the running turn is on, never over it.
        running.picked = Some(
            serde_json::from_value(
                serde_json::json!({ "agent": "codex", "harness": "native", "model": "gpt-6.1" }),
            )
            .unwrap(),
        );
        let card = one(&running);
        assert_eq!(
            (card.model.as_deref(), card.account.as_deref()),
            (Some("claude-opus-5-5"), Some("claude-max"))
        );
        assert_eq!(
            card.picked,
            Some(CardPick {
                provider: "codex".into(),
                model: Some("gpt-6.1".into()),
                effort: None,
                account: None,
            })
        );
    }

    #[test]
    fn the_corner_says_why_it_needs_you_before_news() {
        let mut asking = agent("a", "running");
        asking.attention.question = true;
        asking.attention.permission = true;
        assert_eq!(one(&asking).standing, Some(Standing::Question));
        let mut limited = agent("b", "error");
        limited.failure_code = Some("rate_limit".into());
        assert_eq!(one(&limited).standing, Some(Standing::Limit));
        // A spent allowance draws no failure line: the corner says all there is.
        limited.failure = Some("You hit your limit.".into());
        assert_eq!(one(&limited).failure, None);
        let mut refused = agent("c", "error");
        refused.failure_code = Some("claude-not-entitled".into());
        refused.failure = Some("Your organization disabled Claude Code.\nMore words.".into());
        let card = one(&refused);
        assert_eq!(card.standing, Some(Standing::Failure));
        assert_eq!(card.failure_kind, Some(FailureKind::Access));
        assert_eq!(
            card.failure.as_deref(),
            Some("Your organization disabled Claude Code")
        );
        assert_eq!(
            one(&agent("d", "stopped")).standing,
            Some(Standing::Stopped)
        );
        assert_eq!(
            one(&agent("e", "awaiting")).standing,
            Some(Standing::WaitingOn)
        );
        // Nothing calls: news, "New" never opened, "Updated" opened since.
        let mut idle = agent("f", "idle");
        assert_eq!(one(&idle).standing, Some(Standing::New));
        idle.seen_at = Some(crate::wire::Millis(500));
        assert_eq!(one(&idle).standing, Some(Standing::Updated));
        idle.seen_at = Some(crate::wire::Millis(1000));
        assert_eq!(one(&idle).standing, None);
        idle.next = Some(AgentNext::Send {
            at: crate::wire::Millis(5000),
            count: 1,
        });
        assert_eq!(one(&idle).standing, Some(Standing::Scheduled));
        // Work its last turn left undone, on a sandbox that says the lane alone.
        let mut left = agent("g", "landed");
        left.attention.left_open = Some(true);
        left.board =
            Some(serde_json::from_value(serde_json::json!({ "lane": "attention" })).unwrap());
        let card = one(&left);
        assert_eq!(
            (card.lane, card.standing),
            (BoardLane::Attention, Some(Standing::LeftOpen))
        );
        assert_eq!(card.asked, None);
        // The card says what it asks for, and never what it only offers to do.
        left.left_open = Some(
            serde_json::from_value(serde_json::json!({ "at": 900, "run": "r1", "items": [
                { "id": "o1", "text": "Add an index.", "kind": "work" },
                { "id": "q1", "text": "Sign in to staging.", "kind": "owner" },
            ] }))
            .unwrap(),
        );
        assert_eq!(one(&left).asked.as_deref(), Some("Sign in to staging."));
    }

    /// Work left open read "Needs you", and offered an answer to nothing: the port of the rule had no word for it.
    #[test]
    fn the_corner_says_the_daemons_reason_over_any_rule_here() {
        let said = |status: &str, why: &str| {
            let mut agent = agent("a", status);
            agent.board = Some(
                serde_json::from_value(serde_json::json!({ "lane": "attention", "why": why }))
                    .unwrap(),
            );
            one(&agent).standing
        };
        assert_eq!(said("landed", "leftOpen"), Some(Standing::LeftOpen));
        assert_eq!(said("stopped", "edits"), Some(Standing::Edits));
        assert_eq!(said("idle", "a-later-reason"), Some(Standing::NeedsYou));
        // Nothing calls: news speaks, whatever a rule here would have made of the status.
        assert_eq!(said("stopped", "none"), Some(Standing::New));
    }

    #[test]
    fn a_failure_is_the_kind_the_daemon_names() {
        let mut failed = agent("a", "error");
        failed.failure_code = Some("a-code-from-next-year".into());
        assert_eq!(one(&failed).failure_kind, None);
        failed.failure_kind = Some("signedOut".into());
        assert_eq!(one(&failed).failure_kind, Some(FailureKind::SignedOut));
        failed.failure_kind = Some("a-kind-from-next-year".into());
        assert_eq!(one(&failed).failure_kind, None);
        // The provider's outage, but for a sandbox that had no internet itself.
        failed.failure_kind = Some("outage".into());
        let ended = |offline: bool| {
            serde_json::from_value(serde_json::json!({
                "kind": "continue",
                "ending": {"reason": "outage", "offline": offline},
            }))
            .unwrap()
        };
        failed.press = Some(ended(false));
        assert_eq!(one(&failed).failure_kind, Some(FailureKind::Outage));
        failed.press = Some(ended(true));
        assert_eq!(one(&failed).failure_kind, Some(FailureKind::Offline));
        assert_eq!(one(&failed).standing, Some(Standing::Failure));
    }

    #[test]
    fn a_land_that_broke_never_says_gits_words() {
        let broke = |failure: serde_json::Value| {
            let mut broke = agent("a", "ready");
            broke.land_failure = Some(serde_json::from_value(failure).unwrap());
            let card = one(&broke);
            assert_eq!(card.standing, Some(Standing::CouldntLand));
            (card.land_failure, card.land_said)
        };
        let git = "Command failed: git apply x.patch\nerror: corrupt patch at line 7";
        assert_eq!(
            broke(serde_json::json!({ "reason": git, "code": "unlinked", "at": 1 })),
            (Some(LandFailed::LostLink), None)
        );
        assert_eq!(
            broke(serde_json::json!({ "reason": git, "at": 1 })),
            (Some(LandFailed::GitRefused), None)
        );
        let moved = "The workspace is on `side`, not `main`.";
        assert_eq!(
            broke(serde_json::json!({ "reason": moved, "code": "off_main_line", "at": 1 })),
            (Some(LandFailed::Said), Some(moved.to_owned()))
        );
        // Nor does a git the turn itself died on: the corner says it failed.
        let mut died = agent("b", "error");
        died.failure = Some(git.into());
        let card = one(&died);
        assert_eq!((card.standing, card.failure), (Some(Standing::Error), None));
    }

    #[test]
    fn the_ring_counts_the_list_and_seals_when_finished() {
        let mut working = agent("a", "running");
        working.checklist =
            serde_json::from_value(serde_json::json!({ "done": 2, "total": 5, "doing": 1 }))
                .unwrap();
        let ring = one(&working).ring;
        assert_eq!(
            (ring.segments, ring.filled, ring.active, ring.seal),
            (5, 2, 1, RingSeal::Open)
        );
        let landed = one(&agent("b", "landed")).ring;
        assert_eq!(
            (landed.segments, landed.filled, landed.seal),
            (1, 1, RingSeal::Closed)
        );
        let asking = one(&agent("c", "awaiting")).ring;
        assert!(asking.asking && asking.active == 1);
    }

    #[test]
    fn a_running_turn_names_its_step_or_else_its_tool() {
        let mut working = agent("a", "running");
        working.activity = serde_json::from_value(serde_json::json!({
            "tool": "Edit", "target": "src/row.rs", "todo": "Wire the rows"
        }))
        .unwrap();
        assert_eq!(one(&working).activity.as_deref(), Some("Wire the rows"));
        working.activity = serde_json::from_value(serde_json::json!({
            "tool": "Edit", "target": "src/row.rs"
        }))
        .unwrap();
        assert_eq!(one(&working).activity.as_deref(), Some("Edit src/row.rs"));
    }

    #[test]
    fn children_ride_their_parents_tray_and_lift_it_when_they_call() {
        let parent = agent("p", "idle");
        let mut child = agent("c", "running");
        child.started_by = Some("agent:p".into());
        child.attention.plan = true;
        let mut ready = agent("r", "ready");
        ready.started_by = Some("agent:p".into());
        let board = cards(&[parent, child, ready], None, false);
        let card = |id: &str| board.iter().find(|card| card.id == id).unwrap();
        assert_eq!(card("c").host.as_deref(), Some("p"));
        assert!(card("c").calls);
        // A land owed keeps a card of its own.
        assert_eq!(card("r").host, None);
        // The child's plan lifts the family into Attention, and its word is the parent's corner.
        assert_eq!(card("p").lane, BoardLane::Attention);
        assert_eq!(card("p").standing, Some(Standing::ApprovalNeeded));
        assert_eq!(card("p").family_calls, 1);
    }

    #[test]
    fn a_card_offers_continue_only_where_a_press_would_get_anywhere() {
        let press = |reason: &str| {
            serde_json::from_value(
                serde_json::json!({ "kind": "continue", "ending": { "reason": reason } }),
            )
            .unwrap()
        };
        let mut died = agent("a", "error");
        assert_eq!(one(&died).continues, None);
        died.press = press("stopped");
        assert_eq!(one(&died).continues, Some(true));
        // The same turn fails the same way each time: the conversation offers a way out instead.
        died.failure_repeats = Some(2);
        assert_eq!(one(&died).continues, None);
        let mut spent = agent("b", "error");
        spent.press = press("limit");
        assert_eq!(one(&spent).continues, None);
    }

    fn plainly(agent: &AgentSummary) -> BoardCard {
        cards(std::slice::from_ref(agent), None, true).remove(0)
    }

    #[test]
    fn a_hands_off_sandbox_says_what_an_agent_does_in_plain_words() {
        let mut running = agent("a", "running");
        let mut doing = |activity: serde_json::Value| {
            running.activity = Some(serde_json::from_value(activity).unwrap());
            plainly(&running).activity.unwrap()
        };
        assert_eq!(
            doing(serde_json::json!({ "tool": "Bash", "target": "cd /work && pnpm test src" })),
            "Running checks"
        );
        assert_eq!(
            doing(serde_json::json!({ "tool": "Edit", "target": "src/app.ts" })),
            "Editing app.ts"
        );
        // The step it is on is the agent's own words either way.
        assert_eq!(
            doing(serde_json::json!({ "tool": "Edit", "todo": "Fix the parser" })),
            "Fix the parser"
        );
    }

    // (2026-12-28) A card held on purpose asked for a landing nobody was waiting for.
    #[test]
    fn work_held_on_purpose_is_kept_separate_in_a_hands_off_sandbox_alone() {
        let mut held = agent("a", "ready");
        // Ready with no answer of its own: it is on its way in.
        assert_eq!(plainly(&held).kept_separate, None);
        held.auto_land = Some(false);
        assert_eq!(plainly(&held).kept_separate, Some(true));
        assert_eq!(one(&held).kept_separate, None);
        // Somebody asked for it to go in: it waits on a yes again.
        held.land_requested = Some(serde_json::json!({ "email": "bo@example.com" }));
        assert_eq!(plainly(&held).kept_separate, None);
        held.land_requested = None;
        held.status = AgentStatus::Landed;
        assert_eq!(plainly(&held).kept_separate, None);
    }

    #[test]
    fn a_card_says_what_is_booked_in_it_not_how_its_last_turn_failed() {
        let mut died = agent("a", "error");
        died.press = serde_json::from_value(
            serde_json::json!({ "kind": "continue", "ending": { "reason": "stopped" } }),
        )
        .unwrap();
        died.failure =
            Some("Internal error. stderr: 08:03:47 ERROR error=Internal error: {".into());
        // What its process printed is no word of the failure's.
        assert_eq!(one(&died).failure.as_deref(), Some("Internal error"));
        died.board = Some(
            serde_json::from_value(serde_json::json!({ "lane": "active", "why": "none" })).unwrap(),
        );
        died.next = Some(AgentNext::Send {
            at: crate::wire::Millis(5000),
            count: 1,
        });
        let card = one(&died);
        assert_eq!(card.standing, Some(Standing::Scheduled));
        assert_eq!((card.failure, card.continues), (None, None));
        assert_eq!(
            card.booked,
            Some(crate::bridge::Booked {
                at: Some(5000.0),
                after: None,
                turn: false
            })
        );
    }

    #[test]
    fn the_menu_offers_what_the_web_offers() {
        let idle = one(&agent("a", "idle"));
        assert!(idle.can_archive && idle.clearable);
        let running = one(&agent("b", "running"));
        assert!(!running.can_archive);
        assert!(one(&agent("c", "stopping")).can_archive);
        let mut asking = agent("d", "idle");
        asking.attention.question = true;
        assert!(!one(&asking).can_archive);
        let mut parent = agent("e", "idle");
        parent.subagents =
            serde_json::from_value(serde_json::json!({ "running": 1, "total": 2 })).unwrap();
        assert!(one(&parent).family_going);
        let mut marked = agent("f", "idle");
        marked.reactions = serde_json::from_value(serde_json::json!([
            { "emoji": "👍", "by": [{ "email": "Ada@example.com", "at": 1 }, { "email": "bo@example.com", "at": 2 }] }
        ]))
        .unwrap();
        assert_eq!(
            one(&marked).reactions,
            vec![CardReaction {
                emoji: "👍".into(),
                count: 2,
                mine: true
            }]
        );
    }
}
