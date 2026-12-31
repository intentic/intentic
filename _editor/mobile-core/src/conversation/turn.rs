//! What the run under way is at, for the line under the rows (the web's `ChatTurnStatus`): the rows alone say nothing
//! before the first of them, between steps, or while a provider refuses.

use super::{Conversation, stretch};
use crate::bridge::{TurnNow, TurnPhase};
use crate::wire::agents::{AgentStatus, AgentSummary};
use crate::wire::attach::{AttachFrame, TranscriptPatch, TurnFact};
use crate::wire::lenient::Millis;
use crate::wire::transcript::Role;

/// What was heard of the run besides its rows.
#[derive(Default)]
pub struct Turn {
    started_at: Option<Millis>,
    /// Nothing of it has left for its provider.
    unsent: bool,
    /// The refusal it waits out: the provider's HTTP status, which try is next and when.
    refused: Option<(Option<f64>, f64, Option<Millis>)>,
    /// Off its agent's card: the subagents it waits on, and whether a person ended it.
    children: u32,
    ending: bool,
    /// What the app was last told ([`Conversation::turn_moved`]).
    said: Option<TurnNow>,
}

impl Conversation {
    /// Takes in what a frame of the run says besides its rows. Any frame ends a wait on the provider but the one that says it.
    pub fn hears(&mut self, frame: &AttachFrame) {
        self.turn.refused = None;
        match frame {
            AttachFrame::Attached {
                started_at, unsent, ..
            } => {
                self.turn.started_at = Some(*started_at);
                self.turn.unsent = unsent == &Some(true);
            }
            // An answer is proof its request left.
            AttachFrame::Patch {
                patch: TranscriptPatch::Append { row },
                ..
            } if row.role == Role::Assistant => self.turn.unsent = false,
            AttachFrame::Fact { fact, .. } => match fact.as_ref() {
                TurnFact::Sent => self.turn.unsent = false,
                TurnFact::ProviderRetry {
                    attempt,
                    next_attempt_at,
                    status,
                    ..
                } => self.turn.refused = Some((*status, *attempt, *next_attempt_at)),
                _ => {}
            },
            _ => {}
        }
    }

    pub(super) fn turn_of_card(&mut self, card: &AgentSummary) {
        self.turn.children = card.subagents.as_ref().map_or(0, |of| of.running as u32);
        self.turn.ending = matches!(card.status, AgentStatus::Stopping | AgentStatus::Dismissing);
    }

    /// What the run is at; none where none goes on, or where it waits on a person, whose card says so.
    pub fn turn_now(&self) -> Option<TurnNow> {
        let (_, start) = self.run.as_ref().filter(|_| self.live)?;
        let rows = self.rows.get(*start..start + self.run_rows)?;
        let asks = rows
            .iter()
            .any(|row| row.card().is_some_and(|(_, card)| card.status.is_pending()));
        let turn = &self.turn;
        let phase = match () {
            () if turn.ending => TurnPhase::Stopping,
            () if asks => return None,
            () if turn.refused.is_some() => TurnPhase::Retrying,
            () if turn.unsent => TurnPhase::Preparing,
            () if turn.children > 0 => TurnPhase::Children,
            () if rows.last().is_some_and(stretch::only_steps) => TurnPhase::Working,
            () => TurnPhase::Thinking,
        };
        let refused = turn.refused.filter(|_| phase == TurnPhase::Retrying);
        Some(TurnNow {
            phase,
            started_at: turn.started_at.map(|at| at.0 as f64),
            children: turn.children,
            refused: refused
                .and_then(|(status, ..)| status)
                .map(|status| status as u32),
            attempt: refused.map_or(0, |(_, attempt, _)| attempt as u32),
            retry_at: refused.and_then(|(.., next)| next).map(|at| at.0 as f64),
        })
    }

    /// What the run is at, where that is news to the app; `again` tells it whatever it was told before.
    pub fn turn_moved(&mut self, again: bool) -> Option<Option<TurnNow>> {
        let now = self.turn_now();
        if now == self.turn.said && !(again && now.is_some()) {
            return None;
        }
        self.turn.said = now.clone();
        Some(now)
    }
}
