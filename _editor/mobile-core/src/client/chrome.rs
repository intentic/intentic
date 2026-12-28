//! A conversation's chrome, as the web's phone conversation draws it around the rows: its session (the header's glyph,
//! the session sheet's toggles, the strips over the composer), the cards waiting on a person (the dock over the
//! composer), and what a long press on a row offers (edit, fork, rewind, read aloud). Reads come from the open sandbox's
//! kept roster and the open conversation's rows; changes go to the daemon, and a change that answers with the
//! conversation's card is kept in the roster at once, so the sheet opened again says it before the next frame does.

use super::conversations::{page_key, page_path};
use super::daemon::Way;
use super::{Client, elsewhere, failed, left, secrets};
use crate::bridge::{
    AskCard, AutoApproveMark, Booked, CardReaction, CardRowKind, EndingKind, ForkFiles, ForkOf,
    LeftAnswer, MessageActions, NotifyLevel, Outcome, Request, SendOptions, SessionFacts,
    SessionJob, SessionPress, WayOut,
};
use crate::conversation::{Conversation, layout};
use crate::net::HttpError;
use crate::session::SessionError;
use crate::wire::act::{
    MessageReceipt, QUEUE_RESUME, QueueResume, QueueResumed, SEND, SendMessage,
};
use crate::wire::agents::{
    self, AgentNext, AgentPress, AgentStatus, AgentSummary, EndingReason, QueuedMessage,
};
use crate::wire::attach::AgentTranscript;
use crate::wire::lenient::True;
use crate::wire::session_acts::{
    AUTO_LAND, AgentAutoLand, AgentId, AgentNotify, AgentProceed, AgentStopJob, CARD, DISCARD,
    GUARDRAILS, GuardrailsView, NOTIFY, PROCEED, REWIND, RewindResult, RewindTurn,
    SET_ASIDE_LEFT_OPEN, SETTINGS, STOP_JOB, SettingsRules, TELL_WHEN_DONE, TellWhenDone,
};
use crate::wire::transcript::{Role, TranscriptRow};

/// What Continue says to a daemon from before `continues`, which takes the words instead (the web's `CONTINUATIONS`).
const CONTINUATION: &str = "Continue";

/// The failure codes whose wall stands in the conversation's own copy of the workspace (the contract's
/// `repeatsUntilRepaired`): another model would fail the same way.
const WORKSPACE_WALLS: &[&str] = &["workspace-broken"];

impl Client {
    pub(super) async fn chrome(&'static self, request: Request) -> Outcome {
        let done = match request {
            Request::SessionFacts { agent } => {
                return Outcome::SessionFacts {
                    facts: self.session_facts(&agent).await.map(Box::new),
                };
            }
            Request::SessionDefaults => return self.session_defaults().await,
            Request::SetAutoLand { agent, auto_land } => {
                let input = AgentAutoLand {
                    id: agent.clone(),
                    auto_land,
                };
                self.mark(&agent, &AUTO_LAND.path_with(&[("id", &agent)]), &input)
                    .await
            }
            Request::SetProceed { agent, proceed } => {
                let input = AgentProceed {
                    id: agent.clone(),
                    proceed,
                };
                self.mark(&agent, &PROCEED.path_with(&[("id", &agent)]), &input)
                    .await
            }
            Request::Notify { agent, level } => {
                let input = AgentNotify {
                    id: agent.clone(),
                    level: level.map(notify_wire),
                };
                self.mark(&agent, &NOTIFY.path_with(&[("id", &agent)]), &input)
                    .await
            }
            Request::TellWhenDone { agent, on } => {
                let input = TellWhenDone {
                    id: agent.clone(),
                    on,
                };
                self.mark(&agent, &TELL_WHEN_DONE.path_with(&[("id", &agent)]), &input)
                    .await
            }
            Request::Discard { agent } => self.discard(agent).await,
            Request::StopJob { agent, job } => self.stop_job(agent, job).await,
            Request::Continue { agent } => self.carry_on(agent).await,
            Request::SendBooked { agent } => {
                return self.send_booked(agent).await.unwrap_or_else(failed);
            }
            Request::Asks { agent } => {
                let open = self.open_sandbox().await;
                return Outcome::Asks {
                    asks: self.asks(&agent),
                    secrets: open.is_ok_and(|sandbox| self.takes_secrets(&sandbox)),
                };
            }
            Request::MessageActions { agent, index } => {
                return Outcome::MessageActions {
                    actions: self.message_actions(&agent, index as usize),
                };
            }
            Request::Rewind { agent, message_id } => self.rewind(agent, message_id).await,
            Request::FixtureAsks { agent } => {
                self.fixture_asks(&agent);
                Ok(())
            }
            _ => Ok(()),
        };
        match done {
            Ok(()) => Outcome::Done,
            Err(error) => failed(error),
        }
    }

    /// Who this reader is to the open sandbox: the daemon session's verified address, else the platform's.
    async fn reader(&self, sandbox: &str) -> Option<String> {
        match self.held_session(sandbox) {
            Some(session) => Some(session.email),
            None => self
                .state()
                .await
                .platform
                .as_ref()
                .map(|platform| platform.email.clone()),
        }
    }

    /// From the roster as it last came; an agent it does not hold (an archived one) is asked for by itself.
    async fn session_facts(&self, agent: &str) -> Option<SessionFacts> {
        let sandbox = self.open_sandbox().await.ok()?;
        let all = self.roster(&sandbox);
        let summary = match all.iter().find(|summary| summary.id == agent) {
            Some(summary) => summary.clone(),
            None => {
                let path = CARD.path_with(&[("id", agent)]);
                self.get(&sandbox, Way::Held, &path).await.ok()?
            }
        };
        let reader = self.reader(&sandbox).await;
        let mut facts = facts(&summary, &all, reader.as_deref(), self.is_plain(&sandbox));
        facts.secrets = self.takes_secrets(&sandbox);
        facts.tell_when_done = facts
            .tell_when_done
            .filter(|_| self.tells_when_done(&sandbox));
        let carried = self.on_their_way(&sandbox, &summary);
        facts.left = left::left_over(&summary, &carried, facts.secrets);
        facts.elsewhere = elsewhere::elsewhere(&summary, &all, self.maintains(&sandbox));
        Some(facts)
    }

    /// The words of the messages an agent has not been told yet: this phone's, and the daemon's queue for it.
    fn on_their_way(&self, sandbox: &str, summary: &AgentSummary) -> Vec<String> {
        let mine = self.outbox(sandbox).into_iter();
        let mine = mine
            .filter(|one| one.agent == summary.id)
            .map(|one| one.text);
        let queued = summary.queue.iter().flat_map(|queue| &queue.items);
        mine.chain(queued.map(|one| one.text.clone())).collect()
    }

    /// Answers what `agent`'s last reply left: secrets into the store first, since without them nothing goes; then off the
    /// record, for from the message on its next reply says it anew.
    pub(super) async fn answer_left(
        &'static self,
        agent: String,
        mut answers: Vec<LeftAnswer>,
        options: SendOptions,
    ) -> Result<Outcome, SessionError> {
        // Read off the roster rather than taken from the app, whose list may be a reply behind.
        let left = self
            .session_facts(&agent)
            .await
            .and_then(|facts| facts.left);
        let Some(left) = left else {
            return Ok(Outcome::Done);
        };
        let sandbox = self.open_sandbox().await?;
        let given = left::secrets_in(&left, &answers);
        let values: Vec<(String, String)> = given
            .iter()
            .map(|one| (one.asked.clone(), one.value.clone()))
            .collect();
        match self.keep_secrets(&sandbox, &agent, &values).await {
            Ok(references) => {
                for (one, reference) in given.iter().zip(&references) {
                    answers[one.at] = left::with_reference(&answers[one.at], reference);
                }
            }
            Err(error) => return Ok(secrets::not_kept(error)),
        }
        let Some(said) = left::answered(&agent, &left, &answers) else {
            return Ok(Outcome::Done);
        };
        if !said.set_aside.items.is_empty() {
            let path = SET_ASIDE_LEFT_OPEN.path_with(&[("id", &agent)]);
            let aside = self.mark(&agent, &path, &said.set_aside).await;
            // The message says it too, so it goes either way; with none, what was turned down has to be heard.
            if said.message.is_none() {
                aside?;
            }
        }
        match said.message {
            Some(message) => {
                let sent = self
                    .send(Some(agent.clone()), message, Vec::new(), options, None)
                    .await?;
                if !matches!(sent, Outcome::Failed { .. }) {
                    self.secrets_sent(&sandbox, &agent);
                }
                Ok(sent)
            }
            None => Ok(Outcome::Done),
        }
    }

    async fn session_defaults(&self) -> Outcome {
        let (settings, guardrails) = tokio::join!(
            self.read_open::<SettingsRules>(SETTINGS.path),
            self.read_open::<GuardrailsView>(GUARDRAILS.path),
        );
        let settings = settings.ok();
        Outcome::SessionDefaults {
            lands_by_default: settings.as_ref().map(SettingsRules::lands_by_default),
            proceeds_by_default: guardrails.is_ok_and(|rules| rules.proceeds_by_default()),
        }
    }

    /// Posts a change the daemon answers with the conversation's card, and keeps that card in the roster.
    async fn mark(
        &'static self,
        agent: &str,
        path: &str,
        input: &impl serde::Serialize,
    ) -> Result<(), SessionError> {
        let sandbox = self.open_sandbox().await?;
        let summary: AgentSummary = self.call(&sandbox, path, input).await?;
        if summary.id == agent {
            self.keep_summary(&sandbox, summary);
        }
        Ok(())
    }

    fn keep_summary(&'static self, sandbox: &str, summary: AgentSummary) {
        self.board_moved(sandbox, |agents| {
            let held = agents.iter_mut().find(|held| held.id == summary.id);
            held.map(|held| *held = summary).is_some()
        });
    }

    async fn discard(&'static self, agent: String) -> Result<(), SessionError> {
        let sandbox = self.open_sandbox().await?;
        let path = DISCARD.path_with(&[("id", &agent)]);
        let _: serde::de::IgnoredAny = self
            .call(&sandbox, &path, &AgentId { id: agent.clone() })
            .await?;
        // Gone from the daemon: gone from the board now, rather than at the next frame.
        self.board_moved(&sandbox, |agents| {
            agents.retain(|held| held.id != agent);
            true
        });
        Ok(())
    }

    async fn stop_job(&self, agent: String, job: String) -> Result<(), SessionError> {
        let sandbox = self.open_sandbox().await?;
        let path = STOP_JOB.path_with(&[("id", &agent)]);
        let input = AgentStopJob {
            id: agent,
            job_id: job,
        };
        let _: serde::de::IgnoredAny = self.call(&sandbox, &path, &input).await?;
        Ok(())
    }

    /// Continue: a turn with `continues`, which runs a held turn again as it was or tells the agent to carry on.
    async fn carry_on(&self, agent: String) -> Result<(), SessionError> {
        let sandbox = self.open_sandbox().await?;
        let message = SendMessage {
            prompt: CONTINUATION.to_owned(),
            conversation_id: Some(agent.clone()),
            message_id: Some(super::act::uuid()?),
            continues: Some(True),
            ..SendMessage::default()
        };
        let receipt: MessageReceipt = self.call(&sandbox, SEND.path, &message).await?;
        if let Some(run) = receipt.run {
            self.run_started(&agent, run);
        }
        Ok(())
    }

    /// Send now: what is booked in `agent`, ahead of its time. The sandbox may hold it all the same (an allowance still
    /// spent), and then says why.
    async fn send_booked(&self, agent: String) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        // Named off the roster as it stands: a card a frame behind names nothing that has gone since.
        let all = self.roster(&sandbox);
        let held = all.iter().find(|summary| summary.id == agent);
        let ids = held.map_or_else(|| Some(Vec::new()), booked_ids);
        let input = QueueResume {
            conversation_id: agent.clone(),
            ids,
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

    pub(super) fn asks(&self, agent: &str) -> Vec<AskCard> {
        let Some(rows) = self.conversation(agent) else {
            return Vec::new();
        };
        let Ok(held) = rows.lock() else {
            return Vec::new();
        };
        (0..held.len())
            .filter_map(|index| ask(index, held.row(index)?))
            .collect()
    }

    fn message_actions(&self, agent: &str, index: usize) -> Option<MessageActions> {
        let rows = self.conversation(agent)?;
        let held = rows.lock().ok()?;
        actions_at(&held, index)
    }

    async fn rewind(&self, agent: String, message_id: String) -> Result<(), SessionError> {
        let sandbox = self.open_sandbox().await?;
        let rows = self.conversation(&agent);
        let index = rows
            .as_ref()
            .and_then(|rows| {
                let held = rows.lock().ok()?;
                (0..held.len())
                    .filter_map(|at| held.row(at))
                    .find(|row| row.message_id.as_deref() == Some(message_id.as_str()))
                    .and_then(|row| row.rewind_index)
            })
            .ok_or(SessionError::Http(HttpError::Status {
                status: 404,
                body: String::new(),
            }))?;
        let turn = RewindTurn {
            conversation_id: agent.clone(),
            index,
            message_id,
        };
        let _: RewindResult = self.call(&sandbox, REWIND.path, &turn).await?;
        // The record lost its tail: its newest page again, in place of everything held.
        let page: AgentTranscript = self
            .get(&sandbox, Way::Held, &page_path(&agent, None))
            .await?;
        self.stored(|store| store.put_json(&page_key(&sandbox, &agent), &page));
        if let Some(rows) = rows
            && let Ok(mut held) = rows.lock()
        {
            let change = held.reset(page);
            self.say_rows(&agent, &held, change);
        }
        Ok(())
    }

    fn fixture_asks(&self, agent: &str) {
        let Some(rows) = self.conversation(agent) else {
            return;
        };
        let Ok(mut held) = rows.lock() else {
            return;
        };
        for row in sample_asks() {
            let change = held.sent(row);
            self.say_rows(agent, &held, change);
        }
    }
}

/// The bridge's fork link in the contract's shape.
pub(super) fn fork_of(fork: ForkOf) -> crate::wire::act::ForkOf {
    crate::wire::act::ForkOf {
        conversation_id: fork.conversation_id,
        keep: u64::from(fork.keep),
        files: match fork.files {
            ForkFiles::Then => crate::wire::act::ForkFiles::Then,
            ForkFiles::Now => crate::wire::act::ForkFiles::Now,
        },
    }
}

fn notify_wire(level: NotifyLevel) -> agents::NotifyLevel {
    match level {
        NotifyLevel::All => agents::NotifyLevel::All,
        NotifyLevel::Asks => agents::NotifyLevel::Asks,
        NotifyLevel::Nothing => agents::NotifyLevel::Nothing,
    }
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// What a long press on row `index` offers. A person's message is acted on above it; anything else at the end of its
/// turn, above the next message, a person's or another sandbox's (the web's fork cut, `ChatForkCut.vue`).
fn actions_at(held: &Conversation, index: usize) -> Option<MessageActions> {
    let pressed = held.row(index)?;
    let count = held.len();
    let cut = if pressed.role == Role::User {
        index
    } else {
        (index + 1..count)
            .find(|at| {
                held.row(*at)
                    .is_some_and(|row| row.role == Role::User || layout::from_sandbox(row))
            })
            .unwrap_or(count)
    };
    let target = held.row(cut);
    let mine = target.filter(|row| row.role == Role::User);
    let speech = (pressed.role == Role::Assistant && pressed.card().is_none())
        .then(|| crate::render::markdown(&pressed.text).text)
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty());
    let words = (pressed.card().is_none()
        && (pressed.role == Role::Assistant
            || pressed.role == Role::User && layout::starts_turn(pressed)))
    .then(|| pressed.text.trim().to_owned())
    .filter(|text| !text.is_empty());
    let from = held.from() as usize;
    Some(MessageActions {
        message_id: target.and_then(|row| row.message_id.clone()),
        message_text: mine.map(|row| row.text.clone()),
        anchored: target.is_some_and(|row| row.rewind_index.is_some() && row.message_id.is_some()),
        editable: mine.is_some_and(|row| row.errand.is_none()),
        whole: cut >= count,
        head: from + cut == 0,
        keep: (from + cut) as u32,
        drops: count.saturating_sub(cut) as u32,
        speech,
        words,
        at: layout::row_time(pressed).map(|at| at as f64),
    })
}

/// The session as the app draws it, for `reader` (the web's `notifyLevelOf`, `tookPart`, `wayOutOf`). `all` names the
/// agent something booked waits on; `plain` says its sandbox runs hands-off.
pub(crate) fn facts(
    summary: &AgentSummary,
    all: &[AgentSummary],
    reader: Option<&str>,
    plain: bool,
) -> SessionFacts {
    let waits = goes_booked(summary);
    let took_part = reader.is_some_and(|reader| {
        summary
            .owner
            .as_ref()
            .is_some_and(|owner| same(&owner.email, reader))
            || summary
                .started_by
                .as_deref()
                .is_some_and(|starter| !starter.contains(':') && same(starter, reader))
            || summary
                .participants
                .iter()
                .flatten()
                .any(|person| same(&person.email, reader))
    });
    let notify_default = if took_part {
        NotifyLevel::All
    } else {
        NotifyLevel::Nothing
    };
    let own_notify = reader.and_then(|reader| {
        summary
            .notify
            .iter()
            .flatten()
            .find(|choice| same(&choice.email, reader))
            .map(|choice| match choice.level {
                agents::NotifyLevel::Asks => NotifyLevel::Asks,
                agents::NotifyLevel::Nothing => NotifyLevel::Nothing,
                _ => NotifyLevel::All,
            })
    });
    let reactions = summary
        .reactions
        .iter()
        .flatten()
        .map(|reaction| CardReaction {
            emoji: reaction.emoji.clone(),
            count: reaction.by.len() as u32,
            mine: reader.is_some_and(|reader| reaction.by.iter().any(|by| same(&by.email, reader))),
        })
        .collect();
    let jobs = summary
        .jobs
        .iter()
        .flatten()
        .filter(|job| job.ended_at.is_none())
        .map(|job| SessionJob {
            id: job.id.clone(),
            label: job.label.clone(),
            started_at: job.started_at.0 as f64,
            waiting_since: job.input_wait.as_ref().map(|wait| wait.since.0 as f64),
            program: job.input_wait.as_ref().map(|wait| wait.program.clone()),
        })
        .collect();
    let diff = summary.diff.as_ref();
    SessionFacts {
        title: summary.title.clone(),
        status: summary.status.as_str().to_owned(),
        writing: matches!(
            summary.status,
            AgentStatus::Running | AgentStatus::Resuming | AgentStatus::Landing
        ),
        branch: summary.branch.clone(),
        archived: summary.archived_at.is_some(),
        reactions,
        auto_land: summary.auto_land,
        kept_separate: super::board::kept_separate(summary, plain),
        proceed: summary.proceed_without_asking,
        auto_approve: summary.auto_approve.as_ref().and_then(|mark| match mark {
            agents::AutoApprove::Own => Some(AutoApproveMark::Own),
            agents::AutoApprove::Inherited => Some(AutoApproveMark::Inherited),
            agents::AutoApprove::Other(_) => None,
        }),
        notify: reader.map(|_| own_notify.unwrap_or(notify_default)),
        notify_default,
        tell_when_done: reader.and_then(|reader| tell_when_done(summary, reader)),
        diff_files: diff.map(|diff| diff.files as u32),
        diff_insertions: diff.map(|diff| diff.insertions as u32),
        diff_deletions: diff.map(|diff| diff.deletions as u32),
        jobs,
        press: press(summary).filter(|_| !waits),
        booked: booked(summary, all),
        way_out: way_out(summary).filter(|_| !waits),
        left: None,
        elsewhere: Vec::new(),
        secrets: false,
    }
}

/// Whether `reader` asked to be told when it is next done, while there is an ending to come or they asked (the web's
/// `tellRows`).
fn tell_when_done(summary: &AgentSummary, reader: &str) -> Option<bool> {
    let asked = summary
        .tell_when_done
        .iter()
        .flatten()
        .any(|email| same(email, reader));
    let goes = summary.turn_in_flight()
        || summary.status == AgentStatus::Awaiting
        || summary.family_going()
        || summary.awaiting_wake == Some(true);
    (summary.archived_at.is_none() && (asked || goes)).then_some(asked)
}

/// What Continue does now, when it does anything.
fn press(summary: &AgentSummary) -> Option<SessionPress> {
    match &summary.press {
        Some(AgentPress::Continue { ending }) => Some(SessionPress {
            reason: match ending.reason {
                EndingReason::Limit => EndingKind::Limit,
                EndingReason::Outage if ending.offline == Some(true) => EndingKind::Offline,
                EndingReason::Outage => EndingKind::Outage,
                EndingReason::Flagged => EndingKind::Flagged,
                _ => EndingKind::Stopped,
            },
            held: ending.held.is_some(),
            ran: ending
                .held
                .as_ref()
                .and_then(|held| held.get("ran"))
                .and_then(|ran| ran.as_bool())
                .unwrap_or(true),
            resets_at: ending.resets_at.map(|at| at.millis().0 as f64),
        }),
        _ => None,
    }
}

/// Whether something booked for later is what carries it on (the web's `goesBooked`): messages, or a Continue, waiting
/// for a time or for another agent. How its last turn ended asks for nothing then, and Send now stands where Continue
/// would.
pub(super) fn goes_booked(summary: &AgentSummary) -> bool {
    matches!(
        summary.next,
        Some(AgentNext::Send { .. } | AgentNext::Land { .. })
    ) && summary.archived_at.is_none()
        && !summary.turn_in_flight()
}

/// What `next` speaks for, `all` naming the agent it may wait on.
pub(super) fn booked(summary: &AgentSummary, all: &[AgentSummary]) -> Option<Booked> {
    if !goes_booked(summary) {
        return None;
    }
    match summary.next.as_ref()? {
        AgentNext::Send { at, .. } => Some(Booked {
            at: Some(at.0 as f64),
            after: None,
            turn: false,
        }),
        AgentNext::Land { after, turn, .. } => Some(Booked {
            at: None,
            after: all
                .iter()
                .find(|one| one.id == *after)
                .and_then(|one| one.title.clone()),
            turn: *turn == Some(true),
        }),
        _ => None,
    }
}

/// The waiting messages `next` names the time of, in the queue's order (the web's `bookedNext`): a Continue goes alone.
fn going_first(summary: &AgentSummary) -> Vec<&QueuedMessage> {
    let mut named = summary
        .queue
        .iter()
        .flat_map(|queue| &queue.items)
        .filter(|item| match &summary.next {
            Some(AgentNext::Send { at, .. }) => item.until == Some(*at),
            Some(AgentNext::Land { after, .. }) => item.after.as_ref() == Some(after),
            _ => false,
        })
        .peekable();
    if let Some(first) = named.next_if(|first| first.continues == Some(true)) {
        return vec![first];
    }
    named.filter(|item| item.continues != Some(true)).collect()
}

/// What Send now names to the sandbox; absent for one from before 2026-10, which books its queue whole and lets it go
/// whole.
fn booked_ids(summary: &AgentSummary) -> Option<Vec<String>> {
    let queue = summary.queue.as_ref()?;
    let each = queue
        .items
        .iter()
        .any(|item| item.until.is_some() || item.after.is_some());
    each.then(|| {
        going_first(summary)
            .into_iter()
            .map(|item| item.id.clone())
            .collect()
    })
}

/// Whether Continue would get an agent anywhere, for the board's card, which has no room to say why not: a turn that
/// keeps failing the same way, or a spent allowance, is its conversation's to explain. One that goes by itself has Send
/// now instead.
pub(super) fn continues(summary: &AgentSummary) -> bool {
    !goes_booked(summary)
        && press(summary).is_some_and(|press| press.reason != EndingKind::Limit)
        && way_out(summary).is_none()
}

fn way_out(summary: &AgentSummary) -> Option<WayOut> {
    (summary.status == AgentStatus::Error)
        .then(|| {
            let workspace = summary
                .failure_code
                .as_deref()
                .is_some_and(|code| WORKSPACE_WALLS.contains(&code));
            let repeats = summary.failure_repeats.unwrap_or(1);
            (workspace || repeats >= 2).then_some(WayOut { workspace, repeats })
        })
        .flatten()
}

/// A pending card in row `index`, as the dock draws it whole; `None` for any other row.
pub(crate) fn ask(index: usize, row: &TranscriptRow) -> Option<AskCard> {
    let (_, card) = row.card()?;
    if !card.status.is_pending() {
        return None;
    }
    let card_row = crate::conversation::row::card_row(row)?;
    let text = |field: &str| {
        card.text(field)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    // A list's marks are followed by a space, for a row alone has the tab stop they stand at.
    let plain = |text: String| {
        let words = crate::render::markdown(&text).text;
        let words = words.replace(".\t", ". ").replace('\t', "  ");
        words.trim().to_owned()
    };
    let (label, body) = match card_row.kind {
        CardRowKind::Question => (
            card_row
                .questions
                .first()
                .map(|question| question.question.clone())
                .unwrap_or_default(),
            None,
        ),
        CardRowKind::Plan => {
            let words = text("text");
            let title = text("title").or_else(|| words.as_deref().and_then(first_line));
            // A body never repeats its title: a plan that opens on its own heading (`## Add soft deletes`) loses that
            // line under the title it gave.
            let body = words
                .map(|words| match (first_line(&words), &title) {
                    (Some(first), Some(title)) if first == *title => after_first_line(&words),
                    _ => words,
                })
                .map(plain)
                .filter(|body| !body.is_empty());
            (title.unwrap_or_default(), body)
        }
        CardRowKind::Permission => {
            let title = text("title")
                .or_else(|| text("displayName"))
                .or_else(|| text("toolName"));
            let sentence = text("explain").or_else(|| text("description"));
            let reason = text("reason");
            let body = [sentence, text("path"), reason]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n\n");
            (
                title.unwrap_or_default(),
                (!body.is_empty()).then_some(body),
            )
        }
        _ => {
            let title = text("title").or_else(|| text("name"));
            let words = ["text", "message", "reason", "why"]
                .iter()
                .find_map(|field| text(field))
                .filter(|words| Some(words) != title.as_ref());
            (
                title.or_else(|| words.clone()).unwrap_or_default(),
                words.map(plain),
            )
        }
    };
    Some(AskCard {
        index: index as u32,
        label,
        body,
        program: card
            .payload
            .get("program")
            .and_then(|program| program.get("text"))
            .and_then(|text| text.as_str())
            .map(str::to_owned),
        keep_label: text("keepLabel"),
        always_asks: card
            .payload
            .get("alwaysAsks")
            .and_then(|always| always.as_bool())
            .unwrap_or(false),
        card: card_row,
    })
}

/// A plan's first written line as a title: its heading marks and edges trimmed.
fn first_line(words: &str) -> Option<String> {
    words
        .lines()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.trim_start_matches('#').trim().to_owned())
}

/// Everything after a plan's first written line.
fn after_first_line(words: &str) -> String {
    let mut lines = words.lines().skip_while(|line| line.trim().is_empty());
    lines.next();
    lines.collect::<Vec<_>>().join("\n")
}

/// A card of each kind a person answers in the dock, for the preview's conversation (`Request::FixtureAsks`).
fn sample_asks() -> Vec<TranscriptRow> {
    let rows = serde_json::json!([
        {"role": "assistant", "text": "", "plan": {"requestId": "fixture-plan", "status": "pending",
            "text": "## Add soft deletes\n\n1. Add a `deleted_at` column to `invoices`.\n2. Filter deleted rows in the repository.\n3. Test the restore path."}},
        {"role": "assistant", "text": "", "permission": {"requestId": "fixture-permission", "status": "pending",
            "toolName": "Bash", "title": "Run the invoice migration on the staging database",
            "description": "Applies 0042_soft_deletes.sql to staging.", "alwaysLabel": "Allow for the rest of this turn",
            "program": {"text": "psql \"$STAGING_URL\" -f migrations/0042_soft_deletes.sql", "language": "bash", "truncated": false, "spans": []}}},
        {"role": "assistant", "text": "", "question": {"requestId": "fixture-question", "status": "pending", "questions": [
            {"question": "Which fix should go first?", "header": "Order", "multiSelect": false, "options": [
                {"label": "The migration (Recommended)", "description": "Nothing else lands until the column exists."},
                {"label": "The repository filter", "description": "Only bites once rows are deleted."}]}]}},
    ]);
    serde_json::from_value(rows).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(json: serde_json::Value) -> AgentSummary {
        let mut base = serde_json::json!({
            "id": "c1", "status": "idle", "provider": "claude", "harness": "native", "updatedAt": 1,
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
        });
        if let (Some(base), Some(extra)) = (base.as_object_mut(), json.as_object()) {
            base.extend(extra.clone());
        }
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn offers_to_say_when_it_is_done_while_an_ending_is_to_come_or_was_asked_for() {
        let ada = Some("ada@example.com");
        let going = summary(serde_json::json!({"status": "running"}));
        assert_eq!(facts(&going, &[], ada, false).tell_when_done, Some(false));
        assert_eq!(facts(&going, &[], None, false).tell_when_done, None);
        let rests = summary(serde_json::json!({}));
        assert_eq!(facts(&rests, &[], ada, false).tell_when_done, None);
        let asked = summary(serde_json::json!({"tellWhenDone": ["Ada@example.com"]}));
        assert_eq!(facts(&asked, &[], ada, false).tell_when_done, Some(true));
        assert_eq!(
            facts(&asked, &[], Some("bo@example.com"), false).tell_when_done,
            None
        );
    }

    #[test]
    fn hears_everything_of_a_conversation_it_took_part_in_unless_it_said_otherwise() {
        let started = summary(serde_json::json!({"startedBy": "Ada@example.com"}));
        assert_eq!(
            facts(&started, &[], Some("ada@example.com"), false).notify,
            Some(NotifyLevel::All)
        );
        assert_eq!(
            facts(&started, &[], Some("bo@example.com"), false).notify,
            Some(NotifyLevel::Nothing)
        );
        let quiet = summary(serde_json::json!({
            "startedBy": "ada@example.com",
            "notify": [{"email": "ada@example.com", "level": "asks", "at": 2}],
        }));
        let read = facts(&quiet, &[], Some("ada@example.com"), false);
        assert_eq!(read.notify, Some(NotifyLevel::Asks));
        assert_eq!(read.notify_default, NotifyLevel::All);
        assert_eq!(facts(&quiet, &[], None, false).notify, None);
    }

    #[test]
    fn offers_a_way_out_only_of_a_wall_the_turn_keeps_hitting() {
        let once = summary(serde_json::json!({"status": "error", "failure": "boom"}));
        assert_eq!(facts(&once, &[], None, false).way_out, None);
        let twice = summary(serde_json::json!({"status": "error", "failureRepeats": 3}));
        assert_eq!(
            facts(&twice, &[], None, false).way_out,
            Some(WayOut {
                workspace: false,
                repeats: 3
            })
        );
        let broken =
            summary(serde_json::json!({"status": "error", "failureCode": "workspace-broken"}));
        assert!(facts(&broken, &[], None, false).way_out.unwrap().workspace);
    }

    /// 2026-12-27, summer-38wr: its card and its strip said a stopped turn and Continue, where the web said it goes by
    /// itself on Monday.
    #[test]
    fn says_what_is_booked_in_place_of_how_its_last_turn_ended() {
        let mut spent = summary(serde_json::json!({
            "status": "error", "failure": "Internal error. stderr: 402 Payment Required", "failureRepeats": 3,
            "press": {"kind": "continue", "ending": {"reason": "stopped"}},
            "next": {"kind": "send", "at": 1798500905000_i64, "count": 2},
            "queue": {"revision": 4, "paused": "scheduled", "until": 1798500905000_i64, "items": [
                {"id": "go", "text": "", "voice": "person", "queuedAt": 1, "revision": 1, "until": 1798500905000_i64, "continues": true},
                {"id": "later", "text": "And the tests", "voice": "person", "queuedAt": 2, "revision": 1, "until": 1798600000000_i64},
            ]},
        }));
        let read = facts(&spent, &[], None, false);
        assert_eq!(
            read.booked,
            Some(Booked {
                at: Some(1_798_500_905_000.0),
                after: None,
                turn: false
            })
        );
        assert_eq!((read.press, read.way_out), (None, None));
        assert_eq!(booked_ids(&spent), Some(vec!["go".to_owned()]));
        // While a turn runs, and once it is filed away, nothing waits to be sent sooner.
        spent.status = AgentStatus::Running;
        assert_eq!(facts(&spent, &[], None, false).booked, None);
        spent.status = AgentStatus::Error;
        spent.archived_at = Some(crate::wire::Millis(9));
        assert_eq!(facts(&spent, &[], None, false).booked, None);
    }

    #[test]
    fn names_the_agent_a_message_waits_on_and_the_messages_that_go_with_it() {
        let behind = summary(serde_json::json!({
            "next": {"kind": "land", "after": "c2", "count": 2, "turn": true},
            "queue": {"revision": 1, "items": [
                {"id": "a", "text": "Review it", "voice": "person", "queuedAt": 1, "revision": 1, "after": "c2"},
                {"id": "b", "text": "Then tidy up", "voice": "person", "queuedAt": 2, "revision": 1, "after": "c2"},
            ]},
        }));
        let other = summary(serde_json::json!({"id": "c2", "title": "Add Stripe checkout"}));
        assert_eq!(
            booked(&behind, &[behind.clone(), other]),
            Some(Booked {
                at: None,
                after: Some("Add Stripe checkout".to_owned()),
                turn: true
            })
        );
        assert_eq!(
            booked_ids(&behind),
            Some(vec!["a".to_owned(), "b".to_owned()])
        );
        // A sandbox that books its queue whole lets it go whole.
        let whole = summary(serde_json::json!({
            "next": {"kind": "send", "at": 5, "count": 1},
            "queue": {"revision": 1, "paused": "scheduled", "until": 5, "items": [
                {"id": "a", "text": "Go", "voice": "person", "queuedAt": 1, "revision": 1},
            ]},
        }));
        assert_eq!(booked_ids(&whole), None);
    }

    #[test]
    fn says_what_continue_does_and_the_marks_on_it() {
        let held = summary(serde_json::json!({
            "status": "stopped",
            "press": {"kind": "continue", "ending": {"reason": "limit", "resetsAt": 1760885000, "held": {"ran": false}}},
            "reactions": [{"emoji": "👍", "by": [{"email": "ada@example.com", "at": 1}, {"email": "bo@example.com", "at": 2}]}],
            "autoApprove": "own",
            "jobs": [{"id": "j1", "label": "vite", "session": "s", "startedAt": 5}, {"id": "j2", "label": "done", "session": "s", "startedAt": 5, "endedAt": 6}],
        }));
        let read = facts(&held, &[], Some("bo@example.com"), false);
        assert_eq!(
            read.press,
            Some(SessionPress {
                reason: EndingKind::Limit,
                held: true,
                ran: false,
                resets_at: Some(1_760_885_000_000.0)
            })
        );
        assert_eq!(read.reactions[0].count, 2);
        assert!(read.reactions[0].mine);
        assert_eq!(read.auto_approve, Some(AutoApproveMark::Own));
        assert_eq!(read.jobs.len(), 1);
        let none = summary(serde_json::json!({"press": {"kind": "none"}}));
        assert_eq!(facts(&none, &[], None, false).press, None);
    }

    #[test]
    fn cuts_above_a_persons_message_or_at_the_end_of_the_turn_pressed() {
        let page: AgentTranscript = serde_json::from_value(serde_json::json!({
            "messages": [
                {"role": "user", "text": "Add soft deletes", "messageId": "m1", "rewindIndex": 4, "sentAt": 1760870700000_i64},
                {"role": "assistant", "text": "Done, **all** of it.", "openedAt": 1760870940000_i64},
                {"role": "user", "text": "Now the tests", "messageId": "m2", "rewindIndex": 6},
                {"role": "assistant", "text": "Running them"},
            ],
            "from": 4,
            "more": true,
        }))
        .unwrap();
        let mut held = Conversation::default();
        held.reset(page);
        // A person's message: Edit and Rewind name it, a fork keeps what came before it.
        let first = actions_at(&held, 0).unwrap();
        assert_eq!(first.message_id.as_deref(), Some("m1"));
        assert!(first.anchored && first.editable && !first.whole && !first.head);
        assert_eq!((first.keep, first.drops), (4, 4));
        assert_eq!(first.speech, None);
        assert_eq!(first.words.as_deref(), Some("Add soft deletes"));
        assert_eq!(first.at, Some(1_760_870_700_000.0));
        // A reply: the cut is below its turn, above the next message, and it reads aloud as plain words.
        let reply = actions_at(&held, 1).unwrap();
        assert_eq!(reply.message_id.as_deref(), Some("m2"));
        assert_eq!(reply.message_text.as_deref(), Some("Now the tests"));
        assert_eq!((reply.keep, reply.drops), (6, 2));
        assert_eq!(reply.speech.as_deref(), Some("Done, all of it."));
        // Copied and shared as it was written.
        assert_eq!(reply.words.as_deref(), Some("Done, **all** of it."));
        assert_eq!(reply.at, Some(1_760_870_940_000.0));
        // The last turn: only the whole conversation forks.
        let last = actions_at(&held, 3).unwrap();
        assert!(last.whole && !last.anchored && last.message_id.is_none());
        assert_eq!((last.keep, last.drops), (8, 0));
        assert!(actions_at(&held, 4).is_none());
    }

    #[test]
    fn cuts_above_another_sandboxs_words_with_nothing_of_them_to_edit() {
        let page: AgentTranscript = serde_json::from_value(serde_json::json!({
            "messages": [
                {"role": "user", "text": "Add soft deletes", "messageId": "m1", "rewindIndex": 0},
                {"role": "assistant", "text": "Done."},
                {"role": "user", "messageId": "m2", "rewindIndex": 2,
                 "text": "Follow-up from the contact \"lab\" (lab.example.com):\n\nNow the tests.\n\nThe same rules hold."},
                {"role": "assistant", "text": "Running them"},
            ],
            "from": 0,
            "more": false,
        }))
        .unwrap();
        let mut held = Conversation::default();
        held.reset(page);
        let reply = actions_at(&held, 1).unwrap();
        assert_eq!((reply.keep, reply.drops), (2, 2));
        assert_eq!(reply.message_id.as_deref(), Some("m2"));
        assert!(reply.anchored && !reply.editable && !reply.whole);
        assert_eq!(reply.message_text, None);
        // Those words are part of the turn they opened, and no message of the owner's to copy whole.
        let follow_up = actions_at(&held, 2).unwrap();
        assert!(follow_up.whole && follow_up.words.is_none());
    }

    #[test]
    fn docks_each_pending_card_whole_and_leaves_answered_ones() {
        let rows = sample_asks();
        let asks: Vec<AskCard> = rows
            .iter()
            .enumerate()
            .filter_map(|(index, row)| ask(index, row))
            .collect();
        assert_eq!(asks.len(), 3);
        assert_eq!(asks[0].label, "Add soft deletes");
        let plan = asks[0].body.as_deref().unwrap();
        assert!(plan.contains("deleted_at"));
        assert!(!plan.contains("Add soft deletes"), "{plan}");
        assert_eq!(
            asks[1].label,
            "Run the invoice migration on the staging database"
        );
        assert!(asks[1].program.as_deref().unwrap().starts_with("psql"));
        assert_eq!(asks[2].label, "Which fix should go first?");
        assert_eq!(asks[2].index, 2);
        let answered: TranscriptRow = serde_json::from_value(serde_json::json!({
            "role": "assistant", "text": "",
            "plan": {"requestId": "p", "status": "approved", "text": "Done"},
        }))
        .unwrap();
        assert!(ask(0, &answered).is_none());
    }

    #[test]
    fn a_plans_body_never_repeats_its_title() {
        let plan = |payload: serde_json::Value| -> AskCard {
            let mut card = serde_json::json!({"requestId": "p", "status": "pending"});
            card.as_object_mut()
                .unwrap()
                .extend(payload.as_object().unwrap().clone());
            let row: TranscriptRow = serde_json::from_value(
                serde_json::json!({"role": "assistant", "text": "", "plan": card}),
            )
            .unwrap();
            ask(0, &row).unwrap()
        };
        let titled =
            plan(serde_json::json!({"title": "Ship it", "text": "# Ship it\n\nRun the release."}));
        assert_eq!(titled.label, "Ship it");
        assert_eq!(titled.body.as_deref(), Some("Run the release."));
        // A title of its own over words that open otherwise keeps every word.
        let other =
            plan(serde_json::json!({"title": "Ship it", "text": "Run the release.\nThen tag it."}));
        assert!(
            other
                .body
                .as_deref()
                .unwrap()
                .starts_with("Run the release.")
        );
        // A plan that is only its heading has no body at all.
        let bare = plan(serde_json::json!({"text": "## Only a title"}));
        assert_eq!(bare.label, "Only a title");
        assert_eq!(bare.body, None);
    }
}
