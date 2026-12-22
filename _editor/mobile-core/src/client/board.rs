//! The board's cards from the daemon's agent roster: the web board's lanes, unread rule and family fold
//! (`wire::lanes`), newest activity first, archived agents left off; and each card's face as the web's phone card
//! draws it: the word in its corner (`agentStatus-chips.ts`), its ring (`agentStatus-lanes.ts` `tileRim`), its failure,
//! and what its long press may offer (`cardMenu.ts`, `cardSwipe.ts`).

use crate::bridge::{
    AutoApproveMark, BoardCard, BoardLane, CardReaction, FailureKind, Ring, RingSeal, Standing,
};
use crate::wire::agents::{AgentNext, AgentStatus, AgentSummary, AutoApprove};
use crate::wire::lanes::{Fold, Lane, fold};

/// The live board: archived agents left off, children folded into their host's tray, newest activity first (a card
/// its children lifted into Attention by their newest call). `me` is the signed-in address, for the reactions it wears.
pub(super) fn cards(agents: &[AgentSummary], me: Option<&str>) -> Vec<BoardCard> {
    let live: Vec<AgentSummary> = agents
        .iter()
        .filter(|agent| agent.archived_at.is_none())
        .cloned()
        .collect();
    let folded = fold(&live);
    let mut cards: Vec<(i64, BoardCard)> = live
        .iter()
        .map(|agent| {
            let order = folded
                .called_at
                .get(&agent.id)
                .copied()
                .unwrap_or(agent.updated_at.0)
                .max(agent.updated_at.0);
            (order, card(agent, &live, &folded, me))
        })
        .collect();
    cards.sort_by_key(|card| std::cmp::Reverse(card.0));
    cards.into_iter().map(|(_, card)| card).collect()
}

/// The archive's cards: no family lifts, nothing calls, every press but Restore withheld.
pub(super) fn archived(agents: &[AgentSummary], me: Option<&str>) -> Vec<BoardCard> {
    let none = Fold::default();
    let mut cards: Vec<BoardCard> = agents
        .iter()
        .map(|agent| card(agent, agents, &none, me))
        .collect();
    cards.sort_by(|a, b| {
        let at = |card: &BoardCard| card.archived_at.unwrap_or(card.updated_at);
        at(b).total_cmp(&at(a))
    });
    cards
}

fn card(agent: &AgentSummary, all: &[AgentSummary], folded: &Fold, me: Option<&str>) -> BoardCard {
    let activity = agent.activity.as_ref().and_then(|activity| {
        activity.todo.clone().or_else(|| {
            let tool = activity.tool.as_deref()?;
            Some(match activity.target.as_deref() {
                Some(target) => format!("{tool} {target}"),
                None => tool.to_owned(),
            })
        })
    });
    let own_lane = agent.lane();
    let lane = folded.lane.get(&agent.id).copied().unwrap_or(own_lane);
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
    let failure = (!agent.limited() && !agent.memory_held())
        .then(|| agent.failure.as_deref().map(first_line))
        .flatten()
        .filter(|line| !line.is_empty());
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
        land_failure: land_failure(agent),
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
        tool: agent
            .activity
            .as_ref()
            .and_then(|activity| activity.tool.clone()),
        // Filled in by the client from what it keeps beside the roster (asks.rs, the board's optimistic cards).
        ask: None,
        diff_files: agent.diff.as_ref().map(|diff| diff.files as u32),
        diff_insertions: agent.diff.as_ref().map(|diff| diff.insertions as u32),
        diff_deletions: agent.diff.as_ref().map(|diff| diff.deletions as u32),
        started_here: None,
        effort: agent.effort.clone(),
    }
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

/// Which attention flag a card leads with, in the web's rank (`ATTENTION_RANK`), then a land conflict's status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Park {
    Plan,
    Capability,
    Need,
    Credential,
    Question,
    Permission,
    Conflict,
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
    ]
    .into_iter()
    .find_map(|(raised, park)| raised.then_some(park))
    .or((agent.status == AgentStatus::Conflict).then_some(Park::Conflict))
}

/// Why the card needs the reader, as its corner says it (`attentionReason`); absent when nothing calls them.
fn reason(agent: &AgentSummary) -> Option<Standing> {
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
        });
    }
    if land_failure(agent).is_some() {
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
        // Filed there by the daemon for a reason this build has no word of its own for: work left undone, or a later rule.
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

/// The line a land that broke reads as: the sandbox's own word for it, else git's last verdict line, else its
/// sentence (`landFailure`). Absent while nothing broke, or once a turn runs again.
fn land_failure(agent: &AgentSummary) -> Option<String> {
    if let Some(broke) = &agent.land_failure {
        if agent.turn_in_flight() {
            return None;
        }
        return Some(if broke.reason.starts_with("Command failed: git") {
            git_verdict(&broke.reason)
        } else {
            broke.reason.clone()
        });
    }
    let failure = agent.failure.as_deref()?;
    (agent.status == AgentStatus::Error
        && !agent.limited()
        && failure.starts_with("Command failed: git"))
    .then(|| git_verdict(failure))
}

/// Git's verdict: the last `fatal:` or `error:` line of what it said, else its whole first line.
fn git_verdict(said: &str) -> String {
    said.lines()
        .rev()
        .find_map(|line| {
            line.strip_prefix("fatal: ")
                .or_else(|| line.strip_prefix("error: "))
        })
        .map(str::trim)
        .filter(|verdict| !verdict.is_empty())
        .unwrap_or_else(|| said.lines().next().unwrap_or_default())
        .to_owned()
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

    fn awaiting_user(&self) -> bool {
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

    /// The kind a coded `error` failed with (sandbox-contract `policy/failure-codes.ts`); none for any other status, or
    /// a code this build does not know.
    fn failure_kind(&self) -> Option<FailureKind> {
        if self.status != AgentStatus::Error {
            return None;
        }
        failure_kind_of(self.failure_code.as_deref()?)
    }
}

fn failure_kind_of(code: &str) -> Option<FailureKind> {
    use FailureKind::*;
    Some(match code {
        "session-not-found" | "turn-cap" | "harness-incomplete" => CutShort,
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
        | "sandbox-disk-low" => Held,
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
        cards(std::slice::from_ref(agent), Some("ada@example.com")).remove(0)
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
        // Filed in Attention for a reason this build has no word for: work its last turn left undone.
        let mut left = agent("g", "landed");
        left.board =
            Some(serde_json::from_value(serde_json::json!({ "lane": "attention" })).unwrap());
        let card = one(&left);
        assert_eq!(
            (card.lane, card.standing),
            (BoardLane::Attention, Some(Standing::NeedsYou))
        );
    }

    #[test]
    fn a_land_that_broke_says_gits_verdict() {
        let mut broke = agent("a", "error");
        broke.failure = Some(
            "Command failed: git merge agent/a\nhint: x\nfatal: refusing to merge unrelated histories".into(),
        );
        let card = one(&broke);
        assert_eq!(card.standing, Some(Standing::CouldntLand));
        assert_eq!(
            card.land_failure.as_deref(),
            Some("refusing to merge unrelated histories")
        );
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
    fn the_clock_names_the_tool_beside_the_step() {
        let mut working = agent("a", "running");
        working.activity = serde_json::from_value(serde_json::json!({
            "tool": "Edit", "target": "src/row.rs", "todo": "Wire the rows"
        }))
        .unwrap();
        let card = one(&working);
        assert_eq!(card.activity.as_deref(), Some("Wire the rows"));
        assert_eq!(card.tool.as_deref(), Some("Edit"));
        working.activity =
            serde_json::from_value(serde_json::json!({ "todo": "Wire the rows" })).unwrap();
        assert_eq!(one(&working).tool, None);
    }

    #[test]
    fn children_ride_their_parents_tray_and_lift_it_when_they_call() {
        let parent = agent("p", "idle");
        let mut child = agent("c", "running");
        child.started_by = Some("agent:p".into());
        child.attention.plan = true;
        let mut ready = agent("r", "ready");
        ready.started_by = Some("agent:p".into());
        let board = cards(&[parent, child, ready], None);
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
