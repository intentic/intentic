//! What waits at a conversation's foot: the messages no turn has taken, why, and in the order they go, as the web's chat
//! draws them (`session/waiting/chatFoot.ts` and `drafts/bookings.ts`). Two keep them: the daemon's queue, which every
//! device shows, and this phone's outbox. And the presses on them, each through the daemon's call for it.

use super::act::Outgoing;
use super::{Client, failed};
use crate::bridge::{
    Booking, DraftWords, Outcome, SendOptions, WaitLands, WaitTarget, WaitingFrom, WaitingMessage,
    WaitingWhy, WaitingWords,
};
use crate::session::SessionError;
use crate::wire::act::{
    PICK, PickServing, QUEUE_CONTINUE, QUEUE_REMOVE, QUEUE_RESUME, QUEUE_SCHEDULE, QueueContinue,
    QueueRemove, QueueResume, QueueResumed, QueueSchedule, QueueTakenBack, ResumeRouting,
    ServingPicked,
};
use crate::wire::agents::{
    AgentPress, AgentStatus, AgentSummary, ConversationQueue, EndingReason, QueuePause,
    QueuedMessage, QueuedReopen,
};
use crate::wire::lenient::True;

/// What a message waits for by itself.
#[derive(Debug, Clone, PartialEq)]
enum Until {
    At(i64),
    After { agent: String, turn: bool },
}

impl Until {
    /// For the order they go in: the end of another agent's work, which nobody knows, after every time.
    fn goes(&self) -> i64 {
        match self {
            Until::At(at) => *at,
            Until::After { .. } => i64::MAX,
        }
    }
}

/// Whether the sandbox books each message by itself. One from before 2026-10 books its queue whole: no message says when,
/// and what the queue says is every message's.
fn books_each(queue: &ConversationQueue) -> bool {
    (queue.items.iter()).any(|item| item.until.is_some() || item.after.is_some())
}

fn until_of(queue: &ConversationQueue, item: &QueuedMessage) -> Option<Until> {
    let (at, after, turn) = match (&item.until, &item.after) {
        (None, None) if queue.paused == Some(QueuePause::Scheduled) && !books_each(queue) => {
            (queue.until, queue.after.as_ref(), false)
        }
        _ => (item.until, item.after.as_ref(), item.after_turn.is_some()),
    };
    after
        .map(|agent| Until::After {
            agent: agent.clone(),
            turn,
        })
        .or(at.map(|at| Until::At(at.0)))
}

/// What stands at the foot of `agent`'s conversation: what its queue holds, and `unsent`, what this phone has of it still.
/// `all` names the agent something waits on. The order is the order they go: what goes next moves up past nothing.
fn waiting(
    agent: Option<&AgentSummary>,
    all: &[AgentSummary],
    unsent: &[Outgoing],
) -> Vec<WaitingWords> {
    let queue = agent.and_then(|agent| agent.queue.as_ref());
    let items = queue.map_or(&[][..], |queue| &queue.items);
    let mut unbooked = Vec::new();
    let mut booked: Vec<(Until, WaitingWords)> = Vec::new();
    // Neighbours in the queue that wait for the same go together. A Continue never goes with words.
    let mut open = false;
    for item in items {
        let continues = item.continues == Some(true);
        let Some(until) = queue.and_then(|queue| until_of(queue, item)) else {
            unbooked.push(item);
            open = false;
            continue;
        };
        if open
            && !continues
            && let Some((last, group)) = booked.last_mut()
            && *last == until
        {
            group.messages.push(message(item));
            continue;
        }
        open = !continues;
        booked.push((
            until.clone(),
            words(
                WaitingWhy::Booked,
                vec![message(item)],
                Some(&until),
                item.reopen_of.as_ref(),
                all,
            ),
        ));
    }
    let mine = |item: &&QueuedMessage| item.voice == "person";
    let limited = agent.and_then(held_by_limit);
    // The one thing booked for a turn a spent allowance holds, a Continue, is when that turn goes again, unless words of a
    // person's wait too: then all are said by the time they go.
    if let [(_, only)] = &mut booked[..]
        && only.messages[0].continues
        && limited.is_some()
        && !unbooked.iter().any(mine)
    {
        only.appointed = true;
    }
    let mut shown = Vec::new();
    if let Some(agent) = agent
        && !unbooked.is_empty()
    {
        let mut why = held(agent).unwrap_or_else(|| goes(agent));
        let mut at = None;
        // The sandbox's own words, and an agent's, go with the turn the allowance holds: nothing can take them sooner.
        if let Some(resets) = limited
            && why == WaitingWhy::Free
            && !unbooked.iter().any(mine)
        {
            let appointed = booked.iter().find(|(_, group)| group.appointed);
            at = appointed.map_or(resets, |(until, _)| Some(until.clone()));
            why = if at.is_some() { WaitingWhy::Held } else { why };
        }
        let messages = unbooked.into_iter().map(message).collect();
        shown.push(words(why, messages, at.as_ref(), None, all));
    }
    let mut since = Vec::new();
    for outgoing in unsent {
        let until = match &outgoing.options.send_after {
            Some(agent) => Some(Until::After {
                agent: agent.clone(),
                turn: outgoing.options.send_after_turn,
            }),
            None => Some(outgoing.goes() as i64)
                .filter(|at| *at > 0)
                .map(Until::At),
        };
        match until {
            Some(until) => {
                let group = words(
                    WaitingWhy::Unsent,
                    vec![kept(outgoing)],
                    Some(&until),
                    None,
                    all,
                );
                booked.push((until, group));
            }
            None => since.push(kept(outgoing)),
        }
    }
    if !since.is_empty() {
        shown.push(words(WaitingWhy::Unsent, since, None, None, all));
    }
    booked.sort_by_key(|(until, _)| until.goes());
    shown.extend(booked.into_iter().map(|(_, group)| group));
    shown
}

fn words(
    why: WaitingWhy,
    messages: Vec<WaitingMessage>,
    until: Option<&Until>,
    reopens: Option<&QueuedReopen>,
    all: &[AgentSummary],
) -> WaitingWords {
    let (at, after, turn) = match until {
        Some(Until::At(at)) => (Some(*at as f64), None, false),
        Some(Until::After { agent, turn }) => (None, Some(agent.clone()), *turn),
        None => (None, None, false),
    };
    WaitingWords {
        why,
        messages,
        at,
        after_title: after
            .as_ref()
            .and_then(|after| all.iter().find(|one| one.id == *after))
            .map(|one| one.title.clone().unwrap_or_else(|| one.id.clone())),
        after,
        turn,
        reopen_provider: reopens.map(|reopens| reopens.agent.clone()),
        reopen_account: reopens.and_then(|reopens| reopens.account.clone()),
        appointed: false,
    }
}

fn message(item: &QueuedMessage) -> WaitingMessage {
    WaitingMessage {
        id: item.id.clone(),
        text: item.text.clone(),
        files: item.attachments.clone().unwrap_or_default(),
        from: match item.voice.as_str() {
            "sandbox" => WaitingFrom::Sandbox,
            "agent" => WaitingFrom::Agent,
            _ => WaitingFrom::Person,
        },
        continues: item.continues == Some(true),
    }
}

fn kept(outgoing: &Outgoing) -> WaitingMessage {
    WaitingMessage {
        id: outgoing.message_id.clone(),
        text: outgoing.text.clone(),
        files: outgoing.attachments.clone(),
        from: WaitingFrom::Person,
        continues: false,
    }
}

/// Why what is not booked waits for a person's press, where it does (the web's `useHeldQueue`).
fn held(agent: &AgentSummary) -> Option<WaitingWhy> {
    match agent.queue.as_ref()?.paused.as_ref()? {
        QueuePause::Stopped => Some(WaitingWhy::Stopped),
        QueuePause::Refused => Some(match agent.failure_code.as_deref() {
            Some("sandbox-memory-low") => WaitingWhy::Memory,
            // A runner's short disk is its machine's to keep: no press goes past it, as one goes past the sandbox's own.
            Some("sandbox-disk-low") if agent.runner.is_none() => WaitingWhy::Disk,
            Some("trial-unavailable" | "trial-model-unavailable" | "trial-exhausted") => {
                WaitingWhy::Trial
            }
            _ => WaitingWhy::Refused,
        }),
        _ => None,
    }
}

/// When what nothing holds goes.
fn goes(agent: &AgentSummary) -> WaitingWhy {
    if agent.status == AgentStatus::Awaiting {
        WaitingWhy::Answer
    } else if agent.turn_in_flight() {
        WaitingWhy::Turn
    } else {
        WaitingWhy::Free
    }
}

/// A turn a spent allowance holds whole: when that is back, where the provider said.
fn held_by_limit(agent: &AgentSummary) -> Option<Option<Until>> {
    match &agent.press {
        Some(AgentPress::Continue { ending })
            if ending.reason == EndingReason::Limit && ending.held.is_some() =>
        {
            Some(ending.resets_at.map(|at| Until::At(at.millis().0)))
        }
        _ => None,
    }
}

/// The agents a message in `own` can wait for (`composer/later/waitTargets.ts`): not a subagent, whose work lands into its
/// parent, not one that waits for `own`, since neither would ever go, and with something of theirs still to come.
fn wait_targets(all: &[AgentSummary], own: Option<&str>) -> Vec<WaitTarget> {
    let waits_for_own = |agent: &AgentSummary| {
        own.is_some()
            && agent.queue.as_ref().is_some_and(|queue| {
                queue.after.as_deref() == own
                    || queue.items.iter().any(|item| item.after.as_deref() == own)
            })
    };
    // Work under way first, then work waiting on a press, then the rest; none where nothing is to come.
    let rank = |agent: &AgentSummary| match agent.status {
        _ if agent.turn_in_flight() => Some(0),
        AgentStatus::Awaiting => Some(0),
        AgentStatus::Ready | AgentStatus::Conflict => Some(1),
        AgentStatus::Error | AgentStatus::Interrupted | AgentStatus::Stopped => Some(2),
        _ => (agent.queue.as_ref())
            .is_some_and(|queue| !queue.items.is_empty())
            .then_some(2),
    };
    let mut targets: Vec<_> = (all.iter())
        .filter(|agent| {
            Some(agent.id.as_str()) != own
                && agent.archived_at.is_none()
                && agent.parent().is_none()
                && !waits_for_own(agent)
        })
        .filter_map(|agent| Some((rank(agent)?, agent)))
        .collect();
    targets.sort_by_key(|(rank, agent)| (*rank, std::cmp::Reverse(agent.updated_at)));
    (targets.into_iter())
        .map(|(_, agent)| WaitTarget {
            agent: agent.id.clone(),
            lands: match (&agent.branch, agent.auto_land) {
                (None, _) => WaitLands::Workspace,
                (Some(_), Some(true)) => WaitLands::Itself,
                (Some(_), Some(false)) => WaitLands::You,
                (Some(_), None) => WaitLands::AsSet,
            },
        })
        .collect()
}

impl Client {
    pub(super) async fn wait_targets(&self, agent: Option<&str>) -> Outcome {
        let all = match self.open_sandbox().await {
            Ok(sandbox) => self.roster(&sandbox),
            Err(_) => Vec::new(),
        };
        Outcome::WaitTargets {
            targets: wait_targets(&all, agent),
        }
    }

    pub(super) async fn waiting_words(&self, agent: &str) -> Outcome {
        let Ok(sandbox) = self.open_sandbox().await else {
            return Outcome::Waiting {
                waiting: Vec::new(),
            };
        };
        let all = self.roster(&sandbox);
        let summary = all.iter().find(|summary| summary.id == agent);
        let queued: Vec<&str> = summary
            .iter()
            .flat_map(|summary| &summary.queue)
            .flat_map(|queue| &queue.items)
            .map(|item| item.id.as_str())
            .collect();
        // One on its way has its row in the transcript, and one the daemon took is its queue's to say.
        let unsent: Vec<Outgoing> = self
            .outbox(&sandbox)
            .into_iter()
            .filter(|outgoing| {
                outgoing.agent == agent
                    && !self.sending(&outgoing.message_id)
                    && !queued.contains(&outgoing.message_id.as_str())
            })
            .collect();
        Outcome::Waiting {
            waiting: waiting(summary, &all, &unsent),
        }
    }

    pub(super) async fn send_waiting(
        &'static self,
        agent: String,
        ids: Vec<String>,
        options: SendOptions,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let outbox = self.outbox(&sandbox);
        let (mine, held): (Vec<String>, Vec<String>) = ids
            .into_iter()
            .partition(|id| outbox.iter().any(|outgoing| &outgoing.message_id == id));
        if !mine.is_empty() {
            self.flush_outbox(&sandbox).await;
        }
        if held.is_empty() {
            return Ok(Outcome::Done);
        }
        let all = self.roster(&sandbox);
        let summary = all.iter().find(|summary| summary.id == agent);
        // One that books its queue whole lets it go whole.
        let each = summary
            .and_then(|summary| summary.queue.as_ref())
            .is_none_or(books_each);
        let input = QueueResume {
            conversation_id: agent.clone(),
            ids: each.then_some(held),
            routing: routing(&options, summary),
        };
        let sent: QueueResumed = self.call(&sandbox, QUEUE_RESUME.path, &input).await?;
        if let Some(run) = sent.run {
            self.run_started(&agent, run);
            return Ok(Outcome::Done);
        }
        Ok(sent
            .reason
            .map_or(Outcome::Done, |message| Outcome::Failed {
                message,
                code: None,
            }))
    }

    /// The card says it from here, ahead of the roster that does.
    pub(super) async fn pick(
        &self,
        agent: String,
        options: SendOptions,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let all = self.roster(&sandbox);
        let summary = all.iter().find(|summary| summary.id == agent);
        let Some(on) = routing(&options, summary) else {
            return Ok(Outcome::Done);
        };
        let input = PickServing {
            conversation_id: agent.clone(),
            agent: on.agent,
            harness: on.harness,
            model: on.model,
            effort: on.effort,
            account: on.account,
        };
        let held: ServingPicked = self.call(&sandbox, PICK.path, &input).await?;
        self.board_patched(&sandbox, |board| {
            if let Some(card) = board.iter_mut().find(|card| card.id == agent) {
                card.picked = Some(held.picked);
            }
        });
        Ok(Outcome::Done)
    }

    pub(super) async fn take_back(
        &'static self,
        agent: String,
        id: String,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let outbox = self.outbox(&sandbox);
        if let Some(outgoing) = outbox
            .into_iter()
            .find(|outgoing| outgoing.message_id == id && outgoing.agent == agent)
        {
            self.outbox_without(&sandbox, &id);
            self.row_unsent(&agent, &id);
            let unopened = self.give_back(&sandbox, &outgoing, None).await;
            return Ok(Outcome::TakenBack { unopened });
        }
        let all = self.roster(&sandbox);
        let item = all
            .iter()
            .find(|summary| summary.id == agent)
            .and_then(|summary| summary.queue.as_ref())
            .and_then(|queue| queue.items.iter().find(|item| item.id == id));
        let Some(item) = item else {
            return Ok(Outcome::TakenBack { unopened: false });
        };
        let input = QueueRemove {
            conversation_id: agent.clone(),
            id: id.clone(),
            revision: item.revision,
        };
        let left: QueueTakenBack = self.call(&sandbox, QUEUE_REMOVE.path, &input).await?;
        let unopened = left.unopened == Some(true);
        if item.voice == "person" && item.continues != Some(true) {
            let back = DraftWords {
                text: item.text.clone(),
                attachments: item.attachments.clone().unwrap_or_default(),
            };
            self.words_back(&sandbox, &agent, back, None, unopened);
        }
        self.row_unsent(&agent, &id);
        self.board_patched(&sandbox, |board| {
            board.retain(|card| !unopened || card.id != agent);
            let card = board.iter_mut().find(|card| card.id == agent);
            if let Some(queue) = card.and_then(|card| card.queue.as_mut()) {
                queue.items.retain(|item| item.id != id);
                queue.revision = left.revision;
            }
        });
        Ok(Outcome::TakenBack { unopened })
    }

    pub(super) async fn book_waiting(
        &self,
        agent: String,
        ids: Vec<String>,
        booking: Booking,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let input = QueueSchedule {
            conversation_id: agent.clone(),
            send_at: booking.at.map(|at| at as u64),
            send_at_reopen: (booking.at.is_some() && booking.reopen).then_some(True),
            send_after_turn: (booking.after.is_some() && booking.turn).then_some(True),
            send_after: booking.after,
            ids: Some(ids),
        };
        let queue = self.call(&sandbox, QUEUE_SCHEDULE.path, &input).await?;
        self.queue_now(&sandbox, &agent, queue);
        Ok(Outcome::Done)
    }

    pub(super) async fn book_continue(
        &self,
        agent: String,
        booking: Booking,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let input = QueueContinue {
            conversation_id: agent.clone(),
            send_at: booking.at.map(|at| at as u64),
            send_at_reopen: (booking.at.is_some() && booking.reopen).then_some(True),
            send_after: booking.after,
            message_id: Some(super::act::uuid()?),
        };
        let queue = self.call(&sandbox, QUEUE_CONTINUE.path, &input).await?;
        self.queue_now(&sandbox, &agent, queue);
        Ok(Outcome::Done)
    }

    /// `agent`'s queue as a change to it answered, ahead of the roster that says so.
    fn queue_now(&self, sandbox: &str, agent: &str, queue: ConversationQueue) {
        self.board_patched(sandbox, |board| {
            if let Some(card) = board.iter_mut().find(|card| card.id == agent) {
                card.queue = Some(queue);
            }
        });
    }

    /// Puts what `outgoing` said back into its conversation's composer; `why`: the sandbox would not take it. Answers
    /// whether the conversation goes with it: the message was its first, and nothing started it.
    pub(super) async fn give_back(
        &'static self,
        sandbox: &str,
        outgoing: &Outgoing,
        why: Option<SessionError>,
    ) -> bool {
        let unopened = self.never_started(sandbox, &outgoing.agent);
        if unopened {
            self.not_started(sandbox, &outgoing.agent).await;
        }
        let why = why.and_then(|why| match failed(why) {
            Outcome::Failed { message, .. } => Some(message),
            _ => None,
        });
        let back = DraftWords {
            text: outgoing.text.clone(),
            attachments: outgoing.attachments.clone(),
        };
        self.words_back(sandbox, &outgoing.agent, back, why, unopened);
        unopened
    }

    fn row_unsent(&self, agent: &str, id: &str) {
        if let Some(rows) = self.conversation(agent)
            && let Ok(mut held) = rows.lock()
            && let Some(change) = held.unsent(id)
        {
            self.say_rows(agent, &held, change);
        }
    }
}

/// Who serves what goes now, where the composer's picks name a provider: the way out of a refusal that was its own.
fn routing(options: &SendOptions, agent: Option<&AgentSummary>) -> Option<ResumeRouting> {
    let provider = options.provider.clone()?;
    // The loop it runs under goes with the provider it was for.
    let held = agent
        .filter(|agent| agent.provider == provider)
        .and_then(|agent| {
            serde_json::to_value(&agent.harness)
                .ok()?
                .as_str()
                .map(str::to_owned)
        });
    Some(ResumeRouting {
        harness: (options.harness.clone().or(held)).unwrap_or_else(|| "native".to_owned()),
        agent: provider,
        model: options.model.clone(),
        effort: options.effort.clone(),
        account_picked: options.account.as_ref().map(|_| true),
        account: options.account.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(extra: serde_json::Value) -> AgentSummary {
        let mut base = serde_json::json!({
            "id": "c1", "status": "idle", "provider": "claude", "harness": "claude-code", "updatedAt": 1,
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
        });
        if let (Some(base), Some(extra)) = (base.as_object_mut(), extra.as_object()) {
            base.extend(extra.clone());
        }
        serde_json::from_value(base).unwrap()
    }

    fn queued(id: &str, extra: serde_json::Value) -> serde_json::Value {
        let mut item = serde_json::json!({"id": id, "text": id, "voice": "person", "queuedAt": 1, "revision": 1});
        item.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        item
    }

    fn unsent(id: &str, options: SendOptions) -> Outgoing {
        Outgoing {
            agent: "c1".into(),
            message_id: id.into(),
            text: id.into(),
            attachments: vec!["uploads/a.png".into()],
            fork_of: None,
            options,
        }
    }

    /// Each group as its why and its messages, for reading the order at a glance.
    fn read(shown: &[WaitingWords]) -> Vec<(WaitingWhy, String)> {
        shown
            .iter()
            .map(|group| {
                let ids: Vec<&str> = (group.messages.iter())
                    .map(|message| message.id.as_str())
                    .collect();
                (group.why, ids.join(" "))
            })
            .collect()
    }

    #[test]
    fn what_waits_stands_in_the_order_it_goes() {
        let agent = summary(
            serde_json::json!({"queue": {"revision": 9, "paused": "stopped", "items": [
                queued("ten", serde_json::json!({"until": 10})),
                queued("ten-too", serde_json::json!({"until": 10, "reopenOf": {"agent": "codex", "account": "work"}})),
                queued("landed", serde_json::json!({"after": "c2"})),
                queued("held", serde_json::json!({"attachments": ["src/a.rs"]})),
                queued("nine", serde_json::json!({"until": 9})),
                queued("go-on", serde_json::json!({"until": 9, "continues": true, "text": ""})),
                queued("reviewed", serde_json::json!({"after": "c3", "afterTurn": true})),
            ]}}),
        );
        let other = summary(serde_json::json!({"id": "c2", "title": "Add Stripe checkout"}));
        let mine = [
            unsent("now", SendOptions::default()),
            unsent(
                "at-five",
                SendOptions {
                    send_at: Some(5.0),
                    ..SendOptions::default()
                },
            ),
        ];
        let shown = waiting(Some(&agent), &[agent.clone(), other], &mine);
        assert_eq!(
            read(&shown),
            [
                (WaitingWhy::Stopped, "held".to_owned()),
                (WaitingWhy::Unsent, "now".to_owned()),
                (WaitingWhy::Unsent, "at-five".to_owned()),
                (WaitingWhy::Booked, "nine".to_owned()),
                (WaitingWhy::Booked, "go-on".to_owned()),
                (WaitingWhy::Booked, "ten ten-too".to_owned()),
                (WaitingWhy::Booked, "landed".to_owned()),
                (WaitingWhy::Booked, "reviewed".to_owned()),
            ]
        );
        assert_eq!(shown[0].messages[0].files, ["src/a.rs"]);
        assert_eq!((shown[2].at, shown[3].at), (Some(5.0), Some(9.0)));
        assert_eq!(
            (shown[6].after_title.as_deref(), shown[6].turn),
            (Some("Add Stripe checkout"), false)
        );
        // The one it waits for is gone.
        assert_eq!(
            (
                shown[7].after.as_deref(),
                shown[7].after_title.as_deref(),
                shown[7].turn
            ),
            (Some("c3"), None, true)
        );
    }

    #[test]
    fn a_group_says_which_allowance_it_was_booked_for() {
        let reopens =
            serde_json::json!({"until": 10, "reopenOf": {"agent": "codex", "account": "work"}});
        let agent = summary(serde_json::json!({"queue": {"revision": 1, "items": [
            queued("a", reopens),
        ]}}));
        let shown = waiting(Some(&agent), &[], &[]);
        assert_eq!(shown[0].reopen_provider.as_deref(), Some("codex"));
        assert_eq!(shown[0].reopen_account.as_deref(), Some("work"));
    }

    #[test]
    fn what_a_refusal_holds_says_what_refused_it() {
        for (code, why) in [
            ("sandbox-memory-low", WaitingWhy::Memory),
            ("sandbox-disk-low", WaitingWhy::Disk),
            ("trial-exhausted", WaitingWhy::Trial),
            ("rate_limit", WaitingWhy::Refused),
        ] {
            let agent = summary(serde_json::json!({
                "status": "error", "failureCode": code,
                "queue": {"revision": 1, "paused": "refused", "items": [queued("a", serde_json::json!({}))]},
            }));
            assert_eq!(
                read(&waiting(Some(&agent), &[], &[])),
                [(why, "a".to_owned())]
            );
        }
        let short = summary(serde_json::json!({
            "status": "error", "failureCode": "sandbox-disk-low", "runner": "attic",
            "queue": {"revision": 1, "paused": "refused", "items": [queued("a", serde_json::json!({}))]},
        }));
        assert_eq!(
            read(&waiting(Some(&short), &[], &[])),
            [(WaitingWhy::Refused, "a".to_owned())]
        );
    }

    #[test]
    fn what_nothing_holds_says_when_the_agent_can_take_it() {
        for (status, why) in [
            ("running", WaitingWhy::Turn),
            ("awaiting", WaitingWhy::Answer),
            ("error", WaitingWhy::Free),
        ] {
            let agent = summary(serde_json::json!({
                "status": status, "queue": {"revision": 1, "items": [queued("a", serde_json::json!({}))]},
            }));
            assert_eq!(
                read(&waiting(Some(&agent), &[], &[])),
                [(why, "a".to_owned())]
            );
        }
    }

    #[test]
    fn a_sandbox_that_books_its_queue_whole_books_each_message_of_it() {
        let agent = summary(
            serde_json::json!({"queue": {"revision": 1, "paused": "scheduled", "until": 7, "items": [
                queued("a", serde_json::json!({})), queued("b", serde_json::json!({})),
            ]}}),
        );
        let shown = waiting(Some(&agent), &[], &[]);
        assert_eq!(read(&shown), [(WaitingWhy::Booked, "a b".to_owned())]);
        assert_eq!(shown[0].at, Some(7.0));
    }

    #[test]
    fn a_continue_booked_for_a_turn_the_allowance_holds_is_that_turns_time() {
        let limited = |items: Vec<serde_json::Value>| {
            summary(serde_json::json!({
                "status": "error",
                "press": {"kind": "continue", "ending": {"reason": "limit", "resetsAt": 5, "held": {"ran": true}}},
                "queue": {"revision": 1, "items": items},
            }))
        };
        let go_on = || {
            queued(
                "go-on",
                serde_json::json!({"until": 9000, "continues": true, "text": ""}),
            )
        };
        let woke = || queued("woke", serde_json::json!({"voice": "sandbox"}));
        let shown = waiting(Some(&limited(vec![woke(), go_on()])), &[], &[]);
        // The sandbox's own words go with it, at its time.
        assert_eq!(
            (shown[0].why, shown[0].at),
            (WaitingWhy::Held, Some(9000.0))
        );
        assert!(shown[1].appointed);
        // With nothing booked, at the reopening.
        let shown = waiting(Some(&limited(vec![woke()])), &[], &[]);
        assert_eq!(
            (shown[0].why, shown[0].at),
            (WaitingWhy::Held, Some(5000.0))
        );
        // A person's words that wait too have it said beside them.
        let both = limited(vec![queued("mine", serde_json::json!({})), go_on()]);
        let shown = waiting(Some(&both), &[], &[]);
        assert_eq!(shown[0].why, WaitingWhy::Free);
        assert!(!shown[1].appointed);
    }

    #[test]
    fn what_goes_now_goes_to_the_composers_pick_where_there_is_one() {
        let agent = summary(serde_json::json!({}));
        assert_eq!(routing(&SendOptions::default(), Some(&agent)), None);
        let picked = |provider: &str| SendOptions {
            provider: Some(provider.into()),
            account: Some("work".into()),
            ..SendOptions::default()
        };
        let same = routing(&picked("claude"), Some(&agent)).unwrap();
        assert_eq!(
            (same.harness.as_str(), same.account_picked),
            ("claude-code", Some(true))
        );
        let other = routing(&picked("codex"), Some(&agent)).unwrap();
        assert_eq!(other.harness, "native");
    }

    #[test]
    fn a_message_waits_only_for_agents_with_work_to_come_and_never_for_one_that_waits_for_it() {
        let one = |id: &str, extra: serde_json::Value| {
            let mut agent = summary(extra);
            agent.id = id.into();
            agent
        };
        let holding = |more: serde_json::Value| serde_json::json!({"queue": {"revision": 1, "items": [queued("m", more)]}});
        let all = [
            one("own", serde_json::json!({"status": "running"})),
            one("idle", serde_json::json!({"updatedAt": 9})),
            one(
                "ready",
                serde_json::json!({"status": "ready", "updatedAt": 8, "branch": "agent/ready"}),
            ),
            one(
                "child",
                serde_json::json!({"status": "running", "startedBy": "agent:ready"}),
            ),
            one(
                "running",
                serde_json::json!({"status": "running", "branch": "agent/running", "autoLand": true}),
            ),
            one(
                "stopped",
                serde_json::json!({"status": "stopped", "updatedAt": 7, "branch": "agent/stopped", "autoLand": false}),
            ),
            one(
                "shelved",
                serde_json::json!({"status": "stopped", "archivedAt": 3}),
            ),
            one("queued", holding(serde_json::json!({"until": 10}))),
            one("waits", holding(serde_json::json!({"after": "own"}))),
        ];
        let read = |own| -> Vec<(String, WaitLands)> {
            (wait_targets(&all, own).into_iter())
                .map(|target| (target.agent, target.lands))
                .collect()
        };
        let said = |id: &str, lands| (id.to_owned(), lands);
        assert_eq!(
            read(Some("own")),
            [
                said("running", WaitLands::Itself),
                said("ready", WaitLands::AsSet),
                said("stopped", WaitLands::You),
                said("queued", WaitLands::Workspace),
            ]
        );
        // Of a new conversation's nothing is waiting yet.
        assert_eq!(read(None).len(), 6);
    }
}
