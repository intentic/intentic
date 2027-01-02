//! The board put together from where the daemon says each card belongs (`AgentSummary.board`): its lane, whose card it
//! rides under, and what it asks of that card. The rules behind it are the daemon's (sandbox-contract's
//! `models/board/places.ts`); the ones here answer only for a sandbox that sends none, and follow no change of theirs.

use super::agents::{AgentNext, AgentStatus, AgentSummary};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", from = "String")]
pub enum Lane {
    Attention,
    Active,
    Finished,
}

/// A lane this build does not know is drawn with the settled cards, rather than refusing the roster it came in.
impl From<String> for Lane {
    fn from(wire: String) -> Self {
        match wire.as_str() {
            "attention" => Self::Attention,
            "active" => Self::Active,
            _ => Self::Finished,
        }
    }
}

impl AgentSummary {
    /// The lane its own standing files it in.
    pub fn lane(&self) -> Lane {
        self.board
            .as_ref()
            .map_or_else(|| self.lane_by_rule(), |place| place.lane)
    }

    /// compat(daemon<1.468.0): AgentSummary.board. A port of the rules such a sandbox runs, as they stood when the phone
    /// got them: an automation's earlier runs keep cards of their own, and a session an orchestrator opened on its
    /// child's work calls the reader as that child's own would.
    fn lane_by_rule(&self) -> Lane {
        if self.blocked() || matches!(self.status, AgentStatus::Awaiting | AgentStatus::Conflict) {
            return Lane::Attention;
        }
        // Settled from the press: a waved-away question and a land end in the lane they were pressed in.
        if matches!(self.status, AgentStatus::Dismissing | AgentStatus::Landing) {
            return Lane::Finished;
        }
        // Each of these restarts by itself later, or is woken by the agents it started, so filing it Finished would
        // announce as over work that resumes.
        if self.turn_in_flight()
            || self.awaiting_wake == Some(true)
            || self.next.is_some()
            || self.family_going()
        {
            return Lane::Active;
        }
        Lane::Finished
    }

    /// Activity since it was last opened, while no turn is running (a running one is news already).
    pub fn unread(&self) -> bool {
        !self.turn_in_flight() && self.updated_at > self.seen_at.unwrap_or_default()
    }

    /// The conversation that spawned this one, when one did.
    pub fn parent(&self) -> Option<&str> {
        self.started_by.as_deref()?.strip_prefix("agent:")
    }

    pub fn turn_in_flight(&self) -> bool {
        matches!(
            self.status,
            AgentStatus::Running
                | AgentStatus::Stopping
                | AgentStatus::Dismissing
                | AgentStatus::Resuming
                | AgentStatus::Landing
        )
    }

    /// Producing something right now: in flight, and neither merging nor being ended by a press.
    pub fn turn_working(&self) -> bool {
        self.turn_in_flight()
            && !matches!(
                self.status,
                AgentStatus::Landing | AgentStatus::Stopping | AgentStatus::Dismissing
            )
    }

    /// Something below it is at work or will start by itself: a workflow run, or a subagent working.
    pub(crate) fn family_going(&self) -> bool {
        self.script_runs
            .as_ref()
            .is_some_and(|runs| !runs.is_empty())
            || self
                .subagents
                .as_ref()
                .is_some_and(|count| count.running > 0.0)
    }

    pub(crate) fn land_broken(&self) -> bool {
        self.land_failure.is_some() && !self.turn_in_flight()
    }

    /// Every armed watch is held by a job sitting at a prompt: nothing will wake it but a person.
    pub(crate) fn held_by_prompt(&self) -> bool {
        let watches = self.watches.as_deref().unwrap_or_default();
        if watches.is_empty() || self.turn_in_flight() {
            return false;
        }
        let prompts: HashSet<&str> = (self.jobs.as_deref().unwrap_or_default().iter())
            .filter(|job| job.ended_at.is_none() && job.input_wait.is_some())
            .filter_map(|job| job.watch.as_deref())
            .collect();
        watches
            .iter()
            .all(|watch| prompts.contains(watch.id.as_str()))
    }

    fn blocking_ending(&self) -> bool {
        matches!(
            self.status,
            AgentStatus::Error
                | AgentStatus::Interrupted
                | AgentStatus::Stopping
                | AgentStatus::Stopped
        )
    }

    /// An ending nothing carries on (`next`): a dead end the reader owes a press. A Stop still unwinding rests here
    /// whatever waits behind it.
    fn dead_end(&self) -> bool {
        self.status == AgentStatus::Stopping || (self.blocking_ending() && self.next.is_none())
    }

    fn blocked(&self) -> bool {
        let ask = &self.attention;
        ask.plan
            || ask.question
            || ask.permission
            || ask.capability
            || ask.conflict
            || (ask.need == Some(true) && self.status != AgentStatus::Running)
            || (ask.left_open == Some(true) && self.status != AgentStatus::Running)
            || self.land_broken()
            || self.held_by_prompt()
            || self.dead_end()
    }

    pub(crate) fn conflict_is_yours(&self) -> bool {
        let causes = self.conflict_causes.as_deref().unwrap_or_default();
        !causes.is_empty() && causes.iter().all(|cause| cause == "workspace")
    }

    /// Asks for what the conversation that started it cannot give it.
    pub(crate) fn only_owner_can_answer(&self) -> bool {
        let ask = &self.attention;
        ask.plan
            || ask.permission
            || ask.capability
            || ask.credential
            || ask.need == Some(true)
            || (self.status == AgentStatus::Awaiting && !ask.question)
            || ((ask.conflict || self.status == AgentStatus::Conflict) && self.conflict_is_yours())
    }

    /// A child's stop its parent has moved past since: the family's history, no longer the reader's to answer.
    fn heard_by_parent(&self, parent_at: i64) -> bool {
        self.blocking_ending()
            && self.status != AgentStatus::Stopping
            && self.next.is_none()
            && !self.attention.question
            && !self.attention.conflict
            && !self.land_broken()
            && self.updated_at.0 < parent_at
    }

    /// compat(daemon<1.468.0): AgentSummary.board. What a child asks of its parent's card: Attention for what is the
    /// reader's to answer rather than its parent's; nothing where it keeps a card of its own, for a land owed or under way.
    fn asks_by_rule(&self, parent: &AgentSummary) -> Option<Lane> {
        if matches!(self.status, AgentStatus::Ready | AgentStatus::Landing) {
            return None;
        }
        let lane = self.lane();
        let heard = self.heard_by_parent(parent.updated_at.0);
        let stopped_unheard = lane == Lane::Attention && parent.lane() != Lane::Active && !heard;
        Some(if self.only_owner_can_answer() || stopped_unheard {
            Lane::Attention
        } else if lane == Lane::Finished || heard {
            Lane::Finished
        } else {
            Lane::Active
        })
    }
}

/// How the board draws a family (the web's `childFold.ts`): a child rides in the tray of the card at the top of what it
/// rides under, and that card stands in the most urgent lane any of its riders ask for.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Fold {
    /// The card each riding child is drawn under, by the child's id.
    pub host: HashMap<String, String>,
    /// The riding children that call the reader through their host's card.
    pub calls: HashSet<String>,
    /// The callers under each conversation, however deep, its own chat's to list (the web's `callersUnder`).
    pub callers: HashMap<String, Vec<String>>,
    /// The lane each host's family asks for, where its children lifted it from its own.
    pub lane: HashMap<String, Lane>,
    /// For a card lifted into Attention: its children's newest call, which orders it there.
    pub called_at: HashMap<String, i64>,
    /// How each host's family reads in Active: the most urgent work in it.
    pub reading: HashMap<String, Reading>,
}

/// How a card reads in Active (the web's `activePhase.ts`), which orders it there: the turns under way first, the newest
/// started on top, then what goes by itself, the soonest on top.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Reading {
    /// No turn runs, and it goes by itself later.
    pub waits: bool,
    /// The earliest turn under way it stands for; the latest instant there is where none is.
    pub started_at: i64,
    /// The soonest instant it goes by itself: 0 for any moment now, the latest there is where no clock says.
    pub goes_at: i64,
}

impl Reading {
    /// A card by its own facts alone.
    pub fn of(agent: &AgentSummary) -> Self {
        let waits =
            !agent.turn_in_flight() && (agent.next.is_some() || agent.awaiting_wake == Some(true));
        if !waits {
            let started = agent.started_at.unwrap_or(agent.updated_at);
            return Self {
                waits,
                started_at: started.0,
                goes_at: i64::MAX,
            };
        }
        let own = match &agent.next {
            Some(AgentNext::Room) => 0,
            Some(AgentNext::Rerun { at, offline, .. }) if *offline != Some(true) => at.0,
            Some(AgentNext::Send { at, .. }) => at.0,
            _ => i64::MAX,
        };
        let watches = agent.watches.iter().flatten();
        Self {
            waits,
            started_at: i64::MAX,
            goes_at: watches.map(|watch| watch.deadline_at.0).fold(own, i64::min),
        }
    }

    /// A family's, once one more of it is read in: a turn under way anywhere in it leads.
    fn with(self, member: Self) -> Self {
        Self {
            waits: self.waits && member.waits,
            started_at: self.started_at.min(member.started_at),
            goes_at: self.goes_at.min(member.goes_at),
        }
    }
}

pub fn urgency(lane: Lane) -> u8 {
    match lane {
        Lane::Attention => 0,
        Lane::Active => 1,
        Lane::Finished => 2,
    }
}

pub fn fold(agents: &[AgentSummary]) -> Fold {
    let by_id: HashMap<&str, &AgentSummary> = agents
        .iter()
        .map(|agent| (agent.id.as_str(), agent))
        .collect();
    let rides = |agent: &AgentSummary| -> Option<(&AgentSummary, Lane)> {
        // Words in its composer keep a card of its own, but for a fresh session's, which rides the work it was opened on.
        if agent.unsent_at.is_some() && agent.fresh.is_none() {
            return None;
        }
        let Some(place) = &agent.board else {
            let parent = by_id.get(agent.parent()?).copied()?;
            return Some((parent, agent.asks_by_rule(parent)?));
        };
        let ride = place.rides.as_ref()?;
        Some((by_id.get(ride.under.as_str()).copied()?, ride.asks))
    };
    let mut fold = Fold::default();
    for agent in agents {
        let Some((above, asks)) = rides(agent) else {
            continue;
        };
        // The card it is drawn on, walked with the path it came by so a loop in the records ends the walk.
        let mut path = HashSet::from([agent.id.as_str(), above.id.as_str()]);
        let mut card = above;
        while let Some((next, _)) = rides(card) {
            if !path.insert(next.id.as_str()) {
                break;
            }
            card = next;
        }
        if asks == Lane::Attention {
            fold.calls.insert(agent.id.clone());
            for id in path.iter().filter(|id| **id != agent.id) {
                let under = fold.callers.entry((*id).to_owned()).or_default();
                under.push(agent.id.clone());
            }
            let at = fold.called_at.entry(card.id.clone()).or_default();
            *at = (*at).max(agent.updated_at.0);
        }
        // A stopped child can ask for Active because its parent will hear the report. Only its own activity
        // counts toward the family's phase and start time (web childFold.ts).
        if asks == Lane::Active && (agent.lane() == Lane::Active || agent.turn_in_flight()) {
            let member = Reading::of(agent);
            // A card lifted into Active stands for its riders' work alone; one there by its own standing counts its own in.
            let family = match fold.reading.get(&card.id) {
                Some(family) => family.with(member),
                None if card.lane() == Lane::Active => Reading::of(card).with(member),
                None => member,
            };
            fold.reading.insert(card.id.clone(), family);
        }
        let lifted = fold.lane.entry(card.id.clone()).or_insert(card.lane());
        if urgency(asks) < urgency(*lifted) {
            *lifted = asks;
        }
        fold.host.insert(agent.id.clone(), card.id.clone());
    }
    // A lane no child moved says nothing, and only a card lifted INTO Attention orders there by its children's call.
    fold.lane.retain(|id, lane| {
        by_id
            .get(id.as_str())
            .is_some_and(|card| card.lane() != *lane)
    });
    fold.called_at
        .retain(|id, _| fold.lane.get(id) == Some(&Lane::Attention));
    fold
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::agents::{AgentAttention, AgentHarness};
    use crate::wire::lenient::Millis;

    fn agent(id: &str, status: AgentStatus) -> AgentSummary {
        serde_json::from_value(serde_json::json!({
            "id": id, "status": status.as_str(), "provider": "claude", "harness": AgentHarness::Native.as_str(),
            "updatedAt": 1000, "attention": AgentAttention::default(),
        }))
        .unwrap()
    }

    #[test]
    fn files_each_status_in_the_board_lane() {
        assert_eq!(agent("a", AgentStatus::Running).lane(), Lane::Active);
        assert_eq!(agent("a", AgentStatus::Awaiting).lane(), Lane::Attention);
        assert_eq!(agent("a", AgentStatus::Error).lane(), Lane::Attention);
        assert_eq!(agent("a", AgentStatus::Landing).lane(), Lane::Finished);
        assert_eq!(agent("a", AgentStatus::Landed).lane(), Lane::Finished);
        let mut asking = agent("a", AgentStatus::Running);
        asking.attention.permission = true;
        assert_eq!(asking.lane(), Lane::Attention);
    }

    #[test]
    fn whatever_carries_it_on_answers_its_ending() {
        let mut limited = agent("a", AgentStatus::Error);
        limited.failure_code = Some("rate_limit".into());
        assert_eq!(limited.lane(), Lane::Attention);
        limited.next = Some(AgentNext::Rerun {
            at: Millis(5_000),
            onto: None,
            offline: None,
        });
        assert_eq!(limited.lane(), Lane::Active);
        let mut held = agent("b", AgentStatus::Error);
        held.failure_code = Some("sandbox-memory-low".into());
        held.next = Some(AgentNext::Room);
        assert_eq!(held.lane(), Lane::Active);
        let mut stopped = agent("c", AgentStatus::Stopped);
        stopped.next = Some(AgentNext::Send {
            at: Millis(5_000),
            count: 1,
        });
        assert_eq!(stopped.lane(), Lane::Active);
        let mut stopping = agent("d", AgentStatus::Stopping);
        stopping.next = Some(AgentNext::Send {
            at: Millis(5_000),
            count: 1,
        });
        assert_eq!(stopping.lane(), Lane::Attention);
        let mut idle = agent("e", AgentStatus::Idle);
        idle.next = Some(AgentNext::Land {
            after: "f".into(),
            count: 2,
            turn: None,
        });
        assert_eq!(idle.lane(), Lane::Active);
    }

    #[test]
    fn a_next_kind_this_build_does_not_know_still_carries_it_on() {
        let card: AgentSummary = serde_json::from_value(serde_json::json!({
            "id": "a", "status": "error", "provider": "claude", "harness": "native", "updatedAt": 1000,
            "attention": AgentAttention::default(), "next": { "kind": "someday", "when": 1 },
        }))
        .unwrap();
        assert_eq!(card.next, Some(AgentNext::Other));
        assert_eq!(card.lane(), Lane::Active);
    }

    #[test]
    fn unread_is_activity_since_it_was_opened() {
        let mut idle = agent("a", AgentStatus::Idle);
        assert!(idle.unread());
        idle.seen_at = Some(Millis(1000));
        assert!(!idle.unread());
        assert!(!agent("b", AgentStatus::Running).unread());
    }

    #[test]
    fn a_family_counts_once() {
        let parent = agent("p", AgentStatus::Error);
        let mut child = agent("c", AgentStatus::Awaiting);
        child.started_by = Some("agent:p".into());
        let mut grandchild = agent("g", AgentStatus::Running);
        grandchild.started_by = Some("agent:c".into());
        grandchild.attention.plan = true;
        let folded = fold(&[parent, child, grandchild]);
        assert_eq!(
            (folded.host["c"].as_str(), folded.host["g"].as_str()),
            ("p", "p")
        );
        assert_eq!(folded.calls.len(), 2);
        assert_eq!(folded.callers["p"], ["c", "g"]);
        assert_eq!(folded.callers["c"], ["g"]);
    }

    fn placed(mut card: AgentSummary, board: serde_json::Value) -> AgentSummary {
        card.board = Some(serde_json::from_value(board).unwrap());
        card
    }

    #[test]
    fn the_daemons_word_is_drawn_over_the_rules_here() {
        // Two runs of one automation, which no rule here stacks, and an orchestrator's review, which these would call out.
        let board = [
            placed(
                agent("late", AgentStatus::Idle),
                serde_json::json!({ "lane": "finished" }),
            ),
            placed(
                agent("early", AgentStatus::Running),
                serde_json::json!({ "lane": "active", "rides": { "under": "late", "asks": "active" } }),
            ),
            placed(
                agent("review", AgentStatus::Stopped),
                serde_json::json!({ "lane": "attention", "rides": { "under": "early", "asks": "finished" } }),
            ),
        ];
        let folded = fold(&board);
        assert_eq!(folded.host["early"], "late");
        assert_eq!(folded.host["review"], "late");
        assert_eq!(folded.lane["late"], Lane::Active);
        assert!(folded.calls.is_empty());
        // A lane from a daemon newer than this build is drawn, not refused.
        let later = placed(
            agent("a", AgentStatus::Running),
            serde_json::json!({ "lane": "someday" }),
        );
        assert_eq!(later.lane(), Lane::Finished);
    }

    #[test]
    fn a_card_under_one_this_reader_is_not_shown_stands_alone() {
        let alone = placed(
            agent("c", AgentStatus::Error),
            serde_json::json!({ "lane": "attention", "rides": { "under": "hidden", "asks": "finished" } }),
        );
        assert!(fold(std::slice::from_ref(&alone)).host.is_empty());
        assert_eq!(alone.lane(), Lane::Attention);
    }

    #[test]
    fn words_in_its_composer_keep_a_childs_card_but_not_a_fresh_sessions() {
        let rides = serde_json::json!({ "lane": "finished", "rides": { "under": "p", "asks": "finished" } });
        let mut child = placed(agent("c", AgentStatus::Idle), rides.clone());
        child.unsent_at = Some(Millis(1));
        let mut review = placed(agent("r", AgentStatus::Idle), rides);
        review.unsent_at = Some(Millis(1));
        review.fresh = Some(serde_json::json!({ "of": "p", "kind": "review", "at": 1 }));
        let folded = fold(&[agent("p", AgentStatus::Idle), child, review]);
        assert_eq!(folded.host.keys().collect::<Vec<_>>(), vec!["r"]);
    }

    #[test]
    fn a_sandbox_that_places_no_card_is_read_by_the_rules_here() {
        let mut left = agent("a", AgentStatus::Landed);
        left.attention.left_open = Some(true);
        assert_eq!(left.lane(), Lane::Attention);
        let mut orchestrator = agent("b", AgentStatus::Idle);
        orchestrator.subagents =
            serde_json::from_value(serde_json::json!({ "running": 2, "total": 3 })).unwrap();
        assert_eq!(orchestrator.lane(), Lane::Active);
    }
}
