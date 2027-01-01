//! A conversation's chrome, as the web's phone conversation draws it around the rows: its session (the header's glyph,
//! the session sheet's toggles, the strips over the composer), the cards waiting on a person (the dock over the
//! composer), and what a long press on a row offers (edit, fork, rewind, read aloud). Reads come from the open sandbox's
//! kept roster and the open conversation's rows; changes go to the daemon, and a change that answers with the
//! conversation's card is kept in the roster at once, so the sheet opened again says it before the next frame does.

use super::conversations::{page_key, page_path};
use super::daemon::Way;
use super::{Client, elsewhere, failed, left, secrets};
use crate::bridge::{
    AskCard, AutoApproveMark, Booked, CameFrom, CameFromKind, CardReaction, CardRowKind,
    EndingKind, ForkFiles, ForkOf, LeftAnswer, MadeFork, MessageActions, NotifyLevel, Outcome,
    PressGoes, Request, SendOptions, SessionFacts, SessionJob, SessionParent, SessionPress,
    SessionWatch, WayOut,
};
use crate::conversation::{Conversation, asked, layout};
use crate::net::HttpError;
use crate::session::SessionError;
use crate::wire::act::{
    MessageReceipt, QUEUE_RESUME, QueueResume, QueueResumed, SEND, SendMessage,
};
use crate::wire::agents::{
    self, AgentJob, AgentNext, AgentPress, AgentStatus, AgentSummary, AgentWatch, EndingReason,
    QueuePause, QueuedMessage,
};
use crate::wire::attach::AgentTranscript;
use crate::wire::lenient::True;
use crate::wire::session_acts::{
    AUTO_LAND, AgentAutoLand, AgentId, AgentNotify, AgentProceed, AgentStopJob, CARD, DISCARD,
    GUARDRAILS, GuardrailsView, NOTIFY, PROCEED, REQUEST_LAND, REWIND, RewindResult, RewindTurn,
    SET_ASIDE_LEFT_OPEN, SETTINGS, STOP_JOB, SettingsRules, TELL_WHEN_DONE, TellWhenDone,
};
use crate::wire::transcript::{Role, TranscriptRow};

/// What Continue says to a daemon from before `continues`, which takes the words instead (the web's `CONTINUATIONS`).
const CONTINUATION: &str = "Continue";

/// The failure codes whose wall stands in the conversation's own copy of the workspace (the contract's
/// `repeatsUntilRepaired`): another model would fail the same way.
const WORKSPACE_WALLS: &[&str] = &["workspace-broken"];

/// The failure codes that are its runner's own, which the conversation leaves by moving off it (the contract's
/// `clearsOffRunner`): a build too old for its turns, or a machine short of disk.
const RUNNER_WALLS: &[&str] = &["runner-unfit", "sandbox-disk-low"];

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
            Request::RequestLand { agent } => {
                let input = AgentId { id: agent.clone() };
                self.mark(&agent, &REQUEST_LAND.path_with(&[("id", &agent)]), &input)
                    .await
            }
            Request::StopJob { agent, job } => self.stop_job(agent, job).await,
            Request::Continue { agent } => self.carry_on(agent).await,
            Request::SendBooked { agent } => {
                return self.send_booked(agent).await.unwrap_or_else(failed);
            }
            Request::Waiting { agent } => return self.waiting_words(&agent).await,
            Request::WaitTargets { agent } => return self.wait_targets(agent.as_deref()).await,
            Request::NextMessage { agent } => return self.next_message(&agent).await,
            Request::Pick { agent, options } => {
                return self.pick(agent, options).await.unwrap_or_else(failed);
            }
            Request::SendWaiting {
                agent,
                ids,
                options,
            } => {
                let sent = self.send_waiting(agent, ids, options).await;
                return sent.unwrap_or_else(failed);
            }
            Request::TakeBack { agent, id } => {
                return self.take_back(agent, id).await.unwrap_or_else(failed);
            }
            Request::BookWaiting {
                agent,
                ids,
                booking,
            } => {
                let booked = self.book_waiting(agent, ids, booking).await;
                return booked.unwrap_or_else(failed);
            }
            Request::BookContinue { agent, booking } => {
                let booked = self.book_continue(agent, booking).await;
                return booked.unwrap_or_else(failed);
            }
            Request::Asks { agent } => {
                let open = self.open_sandbox().await;
                return Outcome::Asks {
                    asks: self.asks(&agent),
                    secrets: open.is_ok_and(|sandbox| self.takes_secrets(&sandbox)),
                };
            }
            Request::MessageActions { agent, index } => {
                let mut actions = self.message_actions(&agent, index as usize);
                if let (Some(actions), Ok(sandbox)) = (&mut actions, self.open_sandbox().await) {
                    actions.forks = forks_at(&agent, actions.keep, &self.roster(&sandbox));
                }
                return Outcome::MessageActions { actions };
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
        // First, for a turn may be parked on one; and only once there are rows to say which of them have a card.
        if let Some(carded) = self.carded(agent) {
            facts.elsewhere = elsewhere::above(&summary, &carded);
        }
        let maintains = self.maintains(&sandbox);
        facts
            .elsewhere
            .extend(elsewhere::elsewhere(&summary, &all, maintains));
        // A sandbox that runs hands-off commits each land by itself.
        if !self.is_plain(&sandbox) && summary.archived_at.is_none() && !summary.turn_in_flight() {
            facts.uncommitted = self.uncommitted(&sandbox, agent);
        }
        Some(facts)
    }

    /// The requests `agent`'s open conversation has a card for, answered or not; `None` with no rows of it held.
    fn carded(&self, agent: &str) -> Option<Vec<String>> {
        let rows = self.conversation(agent)?;
        let held = rows.lock().ok().filter(|held| held.len() > 0)?;
        let rows = (0..held.len()).filter_map(|index| held.row(index)?.card());
        Some(rows.map(|(_, card)| card.request_id.clone()).collect())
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
        note: Option<String>,
        attachments: Vec<String>,
        options: SendOptions,
    ) -> Result<Outcome, SessionError> {
        // Read off the roster rather than taken from the app, whose list may be a reply behind.
        let left = self
            .session_facts(&agent)
            .await
            .and_then(|facts| facts.left);
        let Some(left) = left else {
            return self.noted(agent, note, attachments, options).await;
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
        let Some(said) = left::answered(&agent, &left, &answers, note.as_deref()) else {
            return self.noted(agent, note, attachments, options).await;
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
                    .send(Some(agent.clone()), message, attachments, options, None)
                    .await?;
                if !matches!(sent, Outcome::Failed { .. }) {
                    self.secrets_sent(&sandbox, &agent);
                }
                Ok(sent)
            }
            None => Ok(Outcome::Done),
        }
    }

    /// The note as the message it is by itself, where nothing is left for its answers.
    async fn noted(
        &'static self,
        agent: String,
        note: Option<String>,
        attachments: Vec<String>,
        options: SendOptions,
    ) -> Result<Outcome, SessionError> {
        match note {
            Some(note) => {
                self.send(Some(agent), note, attachments, options, None)
                    .await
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
        // The ending it carries on is named: gone since, by another window's press or by itself, it starts nothing.
        let offer = self
            .roster(&sandbox)
            .into_iter()
            .find(|summary| summary.id == agent)
            .and_then(|summary| summary.chat)
            .and_then(|chat| {
                chat.offers
                    .into_iter()
                    .find(|offer| offer.kind == "continue")
            });
        let message = SendMessage {
            prompt: CONTINUATION.to_owned(),
            conversation_id: Some(agent.clone()),
            message_id: Some(super::act::uuid()?),
            continues: Some(True),
            offer: offer.map(|offer| offer.id),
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
            routing: None,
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
        forks: Vec::new(),
        speech,
        words,
        at: layout::row_time(pressed).map(|at| at as f64),
    })
}

/// The conversations among `all` cut from `agent` where a fork keeps `keep` messages (the web's `forksAt`).
fn forks_at(agent: &str, keep: u32, all: &[AgentSummary]) -> Vec<MadeFork> {
    all.iter()
        .filter(|other| {
            other
                .forked_from
                .as_ref()
                .is_some_and(|from| from.conversation_id == agent && from.index == f64::from(keep))
        })
        .map(|other| MadeFork {
            agent: other.id.clone(),
            title: other.title.clone(),
        })
        .collect()
}

/// The session as the app draws it, for `reader` (the web's `notifyLevelOf`, `tookPart`, `wayOutOf`). `all` names the
/// conversations it came from and is directed by; `plain` says its sandbox runs hands-off.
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
        .map(|job| session_job(summary, job))
        .collect();
    let seal = summary.seal.as_ref();
    let reads = seal.is_some_and(|seal| seal.via.as_deref() == Some("reader"));
    let diff = summary.diff.as_ref();
    SessionFacts {
        title: summary.title.clone(),
        status: summary.status.as_str().to_owned(),
        writing: matches!(
            summary.status,
            AgentStatus::Running | AgentStatus::Resuming | AgentStatus::Landing
        ),
        branch: summary.branch.clone(),
        came_from: came_from(summary, all),
        archived: summary.archived_at.is_some(),
        reactions,
        auto_land: summary.auto_land,
        kept_separate: super::board::kept_separate(summary, plain),
        edits_in_way: edits_in_way(summary),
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
        way_out: way_out(summary).filter(|_| !waits),
        left: None,
        elsewhere: Vec::new(),
        secrets: false,
        watches: watches(summary),
        parent: parent(summary, all),
        sealed: seal.is_some_and(|seal| seal.sealed.is_some()),
        asks_to_read: seal
            .and_then(|seal| seal.asks.as_ref())
            .filter(|_| reads)
            .into_iter()
            .flatten()
            .map(|ask| ask.name.clone().unwrap_or_else(|| ask.email.clone()))
            .collect(),
        land_requested: summary.land_requested.is_some(),
        uncommitted: None,
        topics: takes_topics(summary, reader),
        harness: summary
            .picked
            .as_ref()
            .map_or(&summary.harness, |picked| &picked.harness)
            .as_str()
            .to_owned(),
        thinking: summary.thinking.filter(|_| stays(summary)),
        fast: summary.fast.filter(|_| stays(summary)),
    }
}

/// Whether the reader may start a new topic in it (the web's `takesTopics`): it is kept for good, and no home of somebody
/// else's.
fn takes_topics(summary: &AgentSummary, reader: Option<&str>) -> bool {
    summary.long_lived == Some(true)
        && (summary.home != Some(true)
            || reader
                .zip(summary.started_by.as_deref())
                .is_none_or(|(reader, starter)| same(starter, reader)))
}

/// A command it left running. What a server serves is opened in the web's preview; one on a runner is forwarded here first,
/// which its conversation there does.
fn session_job(summary: &AgentSummary, job: &AgentJob) -> SessionJob {
    let stopping = job.stopped_by.is_some();
    let wait = job.input_wait.as_ref().filter(|_| !stopping);
    let handed = job.handed == Some(true);
    let ports = job.ports.clone().unwrap_or_default();
    let watch = watches_of(summary).find(|watch| job.watch.as_ref() == Some(&watch.id));
    SessionJob {
        id: job.id.clone(),
        label: job.label.clone(),
        started_at: job.started_at.0 as f64,
        waiting_since: wait.map(|wait| wait.since.0 as f64),
        program: wait.map(|wait| wait.program.clone()),
        preview: ports
            .first()
            .filter(|_| handed && !stopping)
            .map(|port| match &summary.runner {
                Some(_) => format!("/agents/{}?view=whole", summary.id),
                None => format!("/browsers/preview:port:{port}"),
            }),
        handed,
        ports,
        stopping,
        wakes_until: watch.map(|watch| watch.deadline_at.0 as f64),
    }
}

fn watches_of(summary: &AgentSummary) -> impl Iterator<Item = &AgentWatch> {
    summary.watches.iter().flatten()
}

/// The watches it armed itself: a running job's own is said on the job.
fn watches(summary: &AgentSummary) -> Vec<SessionWatch> {
    let jobs = summary.jobs.iter().flatten();
    let behind: Vec<&String> = jobs
        .filter(|job| job.ended_at.is_none())
        .filter_map(|job| job.watch.as_ref())
        .collect();
    watches_of(summary)
        .filter(|watch| !behind.contains(&&watch.id))
        .map(|watch| SessionWatch {
            id: watch.id.clone(),
            note: watch.note.clone(),
            once: watch.once == Some(true),
            interval_seconds: u32::try_from(watch.interval_seconds).unwrap_or(u32::MAX),
            deadline_at: watch.deadline_at.0 as f64,
        })
        .collect()
}

/// Whose subagent it is (`parentCardOf`): one started on another's finished work is a session of its own.
fn parent(summary: &AgentSummary, all: &[AgentSummary]) -> Option<SessionParent> {
    let id = summary.parent().filter(|_| summary.fresh.is_none())?;
    let parent = all
        .iter()
        .find(|one| one.id == id && one.archived_at.is_none())?;
    Some(SessionParent {
        id: parent.id.clone(),
        title: parent.title.clone(),
    })
}

/// The web's `heldYourEdits` (`HomeChat.vue`): a refused land with no cause but the workspace's own edits.
fn edits_in_way(summary: &AgentSummary) -> bool {
    let causes = summary.conflict_causes.as_deref().unwrap_or_default();
    summary.status == AgentStatus::Conflict
        && !causes.is_empty()
        && causes.iter().all(|cause| cause == "workspace")
}

/// Where it started, as the line over a transcript says it (the web's `ChatForkLine` and `ChatFreshLine`).
fn came_from(summary: &AgentSummary, all: &[AgentSummary]) -> Option<CameFrom> {
    let (agent, kind) = match (&summary.forked_from, &summary.fresh) {
        (Some(fork), _) => (fork.conversation_id.clone(), CameFromKind::Fork),
        (None, Some(fresh)) => {
            let kind = match fresh.get("kind").and_then(|kind| kind.as_str()) {
                Some("review") => CameFromKind::Review,
                Some("test") => CameFromKind::Test,
                _ => CameFromKind::Ask,
            };
            (fresh.get("of")?.as_str()?.to_owned(), kind)
        }
        (None, None) => return None,
    };
    let source = all.iter().find(|other| other.id == agent);
    Some(CameFrom {
        kind,
        title: source.and_then(|source| source.title.clone()),
        gone: source.is_none(),
        agent,
    })
}

/// Whether its next turn goes on the model its last one ran on (`profile-settings.ts` settingsOf).
fn stays(summary: &AgentSummary) -> bool {
    summary.picked.as_ref().is_none_or(|picked| {
        picked.provider == summary.provider
            && (picked.model.is_none() || picked.model == summary.model)
    })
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
    let (goes, goes_at) = match &summary.next {
        Some(AgentNext::Rerun { onto: Some(_), .. }) => (Some(PressGoes::Account), None),
        Some(AgentNext::Rerun {
            offline: Some(true),
            ..
        }) => (Some(PressGoes::Online), None),
        Some(AgentNext::Rerun { at, .. }) => (Some(PressGoes::Time), Some(at.0 as f64)),
        Some(AgentNext::Room) => (Some(PressGoes::Room), None),
        _ => (None, None),
    };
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
            goes,
            goes_at,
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

/// How many waiting messages have a time of their own to go, or wait on another agent's work: what filing the conversation away
/// cancels (the web's `bookedGroups`). A sandbox that books its queue whole books every one. None for none.
pub(super) fn booked_messages(summary: &AgentSummary) -> Option<u32> {
    let queue = summary.queue.as_ref()?;
    let own = queue
        .items
        .iter()
        .filter(|item| item.until.is_some() || item.after.is_some())
        .count();
    let whole = queue.paused == Some(QueuePause::Scheduled)
        && (queue.until.is_some() || queue.after.is_some());
    let booked = if own == 0 && whole {
        queue.items.len()
    } else {
        own
    };
    (booked > 0).then_some(booked as u32)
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
            let code = summary.failure_code.as_deref();
            let workspace = code.is_some_and(|code| WORKSPACE_WALLS.contains(&code));
            let runner = summary
                .runner
                .clone()
                .filter(|_| code.is_some_and(|code| RUNNER_WALLS.contains(&code)));
            let repeats = summary.failure_repeats.unwrap_or(1);
            (workspace || runner.is_some() || repeats >= 2).then_some(WayOut {
                workspace,
                repeats,
                runner,
            })
        })
        .flatten()
}

/// A pending card in row `index`, as the dock draws it whole; `None` for any other row.
pub(crate) fn ask(index: usize, row: &TranscriptRow) -> Option<AskCard> {
    let (kind, card) = row.card()?;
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
                .map(|words| asked::plain(&words))
                .filter(|body| !body.is_empty());
            (title.unwrap_or_default(), body)
        }
        // A subagent's start says why in its facts: what it runs on, and what it would be told.
        CardRowKind::Permission if card.payload.contains_key("child") => {
            let task = card
                .payload
                .get("child")
                .and_then(|child| child.get("task"));
            let task = task.and_then(|task| task.as_str()).unwrap_or("").trim();
            let title = if task.is_empty() {
                asked::title_of(kind, card)
            } else {
                task.to_owned()
            };
            (title, text("explain").or_else(|| text("description")))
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
            let words = asked::plain(&asked::case_of(kind, card));
            (
                asked::title_of(kind, card),
                (!words.is_empty()).then_some(words),
            )
        }
    };
    let mut ask = AskCard {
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
        caution: None,
        facts: Vec::new(),
        change: None,
        document: None,
        accept: None,
        refuse: None,
        opens: None,
        repoints: false,
    };
    asked::fill_ask(&mut ask, row, kind, card);
    Some(ask)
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
    fn says_the_workspaces_own_edits_are_in_the_way_only_where_nothing_else_is() {
        let in_way = |status: &str, causes: serde_json::Value| {
            let refused = summary(serde_json::json!({"status": status, "conflictCauses": causes}));
            facts(&refused, &[], None, false).edits_in_way
        };
        assert!(in_way("conflict", serde_json::json!(["workspace"])));
        assert!(!in_way(
            "conflict",
            serde_json::json!(["workspace", "diverged"])
        ));
        assert!(!in_way("conflict", serde_json::json!([])));
        assert!(!in_way("ready", serde_json::json!(["workspace"])));
    }

    #[test]
    fn says_how_the_next_turn_runs() {
        let runs = |extra: serde_json::Value| {
            let read = facts(&summary(extra), &[], None, false);
            (read.harness, read.thinking, read.fast)
        };
        assert_eq!(runs(serde_json::json!({})), ("native".into(), None, None));
        let ran = serde_json::json!({"harness": "opencode", "model": "m", "thinking": false, "fast": true});
        let with = |picked: serde_json::Value| {
            let mut ran = ran.clone();
            ran["picked"] = picked;
            runs(ran)
        };
        assert_eq!(
            runs(ran.clone()),
            ("opencode".into(), Some(false), Some(true))
        );
        // The same model picked again keeps both; another model has said neither.
        assert_eq!(
            with(serde_json::json!({"agent": "claude", "harness": "native", "model": "m"})),
            ("native".into(), Some(false), Some(true))
        );
        assert_eq!(
            with(serde_json::json!({"agent": "claude", "harness": "native", "model": "n"})),
            ("native".into(), None, None)
        );
    }

    #[test]
    fn takes_a_new_topic_where_it_is_kept_for_good_and_no_home_of_somebody_elses() {
        let takes =
            |json: serde_json::Value, reader| facts(&summary(json), &[], reader, false).topics;
        let ada = Some("ada@example.com");
        assert!(!takes(serde_json::json!({}), ada));
        assert!(takes(
            serde_json::json!({"longLived": true, "startedBy": "bo@example.com"}),
            ada
        ));
        let home =
            serde_json::json!({"longLived": true, "home": true, "startedBy": "Ada@example.com"});
        assert!(takes(home.clone(), ada));
        assert!(takes(home.clone(), None));
        assert!(!takes(home, Some("bo@example.com")));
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
    fn says_what_it_was_cut_from_or_opened_to_judge() {
        let source = summary(serde_json::json!({"id": "src", "title": "Fix the header"}));
        let from = |json, all: &[AgentSummary]| facts(&summary(json), all, None, false).came_from;
        assert_eq!(from(serde_json::json!({}), &[source.clone()]), None);
        let fork = serde_json::json!({"forkedFrom": {"conversationId": "src", "index": 4, "files": "now"}});
        let of = |kind, title: Option<&str>| CameFrom {
            agent: "src".into(),
            kind,
            title: title.map(str::to_owned),
            gone: title.is_none(),
        };
        assert_eq!(
            from(fork.clone(), &[source.clone()]),
            Some(of(CameFromKind::Fork, Some("Fix the header")))
        );
        // Discarded since: the line stays, with nowhere to go.
        assert_eq!(from(fork, &[]), Some(of(CameFromKind::Fork, None)));
        for (kind, read) in [
            ("review", CameFromKind::Review),
            ("test", CameFromKind::Test),
            ("ask", CameFromKind::Ask),
        ] {
            let fresh = serde_json::json!({"fresh": {"of": "src", "kind": kind, "at": 1}});
            assert_eq!(
                from(fresh, &[source.clone()]),
                Some(of(read, Some("Fix the header")))
            );
        }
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
                repeats: 3,
                runner: None
            })
        );
        let broken =
            summary(serde_json::json!({"status": "error", "failureCode": "workspace-broken"}));
        assert!(facts(&broken, &[], None, false).way_out.unwrap().workspace);
        // A runner that cannot take its turns is left by moving off it, from the first failure on.
        for code in ["runner-unfit", "sandbox-disk-low"] {
            let unfit = summary(
                serde_json::json!({"status": "error", "failureCode": code, "runner": "attic"}),
            );
            assert_eq!(
                facts(&unfit, &[], None, false).way_out,
                Some(WayOut {
                    workspace: false,
                    repeats: 1,
                    runner: Some("attic".to_owned())
                })
            );
        }
        // The sandbox's own short disk has nowhere to move to.
        let short =
            summary(serde_json::json!({"status": "error", "failureCode": "sandbox-disk-low"}));
        assert_eq!(facts(&short, &[], None, false).way_out, None);
    }

    #[test]
    fn says_what_a_turn_left_going_and_where_what_it_serves_is_seen() {
        let mut left = summary(serde_json::json!({
            "jobs": [
                {"id": "j1", "label": "vite", "session": "s", "startedAt": 5, "handed": true, "ports": [5173]},
                {"id": "j2", "label": "build", "session": "s", "startedAt": 6, "watch": "w1"},
                {"id": "j3", "label": "npm login", "session": "s", "startedAt": 7, "stoppedBy": "person", "inputWait": {"since": 8, "program": "npm"}},
            ],
            "watches": [
                {"id": "w1", "note": "build", "intervalSeconds": 5, "deadlineAt": 900},
                {"id": "w2", "note": "CI on main", "intervalSeconds": 60, "deadlineAt": 1000},
                {"id": "w3", "note": "Tomorrow", "intervalSeconds": 60, "deadlineAt": 2000, "once": true},
            ],
        }));
        let read = facts(&left, &[], None, false);
        let [served, built, stopped] = &read.jobs[..] else {
            panic!("three jobs")
        };
        assert!(served.handed && served.ports == [5173]);
        assert_eq!(
            served.preview.as_deref(),
            Some("/browsers/preview:port:5173")
        );
        assert_eq!((built.wakes_until, built.handed), (Some(900.0), false));
        // One being stopped waits for nobody's input.
        assert!(stopped.stopping && stopped.waiting_since.is_none());
        // A job's own watch is said on the job.
        let watches: Vec<_> = read.watches.iter().map(|w| (&w.id[..], w.once)).collect();
        assert_eq!(watches, [("w2", false), ("w3", true)]);
        // A runner's port is reached through its conversation.
        left.runner = Some("attic".to_owned());
        let away = facts(&left, &[], None, false);
        assert_eq!(
            away.jobs[0].preview.as_deref(),
            Some("/agents/c1?view=whole")
        );
    }

    #[test]
    fn says_whose_subagent_it_is() {
        let child = summary(serde_json::json!({"startedBy": "agent:c9"}));
        let mut parent = summary(serde_json::json!({"id": "c9", "title": "Ship invoices"}));
        let of = |one: &AgentSummary, parent: &AgentSummary| {
            facts(one, &[one.clone(), parent.clone()], None, false).parent
        };
        assert_eq!(
            of(&child, &parent),
            Some(SessionParent {
                id: "c9".to_owned(),
                title: Some("Ship invoices".to_owned())
            })
        );
        // A review of its work is a session of its own, and one filed away directs nothing.
        let review = summary(
            serde_json::json!({"startedBy": "agent:c9", "fresh": {"of": "c9", "kind": "review", "at": 1}}),
        );
        assert_eq!(of(&review, &parent), None);
        parent.archived_at = Some(crate::wire::Millis(9));
        assert_eq!(of(&child, &parent), None);
    }

    #[test]
    fn says_who_may_read_a_private_one_and_who_asked_to() {
        let read = |seal: serde_json::Value| {
            facts(
                &summary(serde_json::json!({"seal": seal})),
                &[],
                None,
                false,
            )
        };
        let asks = serde_json::json!([{"email": "bo@example.com", "name": "Bo", "at": 1}, {"email": "cy@example.com", "at": 2}]);
        let mine = read(serde_json::json!({"via": "reader", "readers": [], "asks": asks}));
        assert!(!mine.sealed);
        assert_eq!(mine.asks_to_read, ["Bo", "cy@example.com"]);
        assert!(read(serde_json::json!({"sealed": true, "asked": true})).sealed);
        // Somebody let in for a day answers nobody.
        let lent = read(serde_json::json!({"via": "grant", "until": 5, "asks": asks}));
        assert!(lent.asks_to_read.is_empty());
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
            booked(&spent, &[]),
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
        assert_eq!(booked(&spent, &[]), None);
        spent.status = AgentStatus::Error;
        spent.archived_at = Some(crate::wire::Millis(9));
        assert_eq!(booked(&spent, &[]), None);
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
            "next": {"kind": "rerun", "at": 1760885060000_i64},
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
                resets_at: Some(1_760_885_000_000.0),
                goes: Some(PressGoes::Time),
                goes_at: Some(1_760_885_060_000.0),
            })
        );
        assert_eq!(read.reactions[0].count, 2);
        assert!(read.reactions[0].mine);
        assert_eq!(read.auto_approve, Some(AutoApproveMark::Own));
        assert_eq!(read.jobs.len(), 1);
        let none = summary(serde_json::json!({"press": {"kind": "none"}}));
        assert_eq!(facts(&none, &[], None, false).press, None);
        // What no clock answers is said as what it waits for.
        let goes = |next: serde_json::Value| {
            let held = summary(serde_json::json!({
                "press": {"kind": "continue", "ending": {"reason": "outage"}},
                "next": next,
            }));
            let press = facts(&held, &[], None, false).press.unwrap();
            (press.goes, press.goes_at)
        };
        assert_eq!(
            goes(serde_json::json!({"kind": "rerun", "at": 5, "offline": true})),
            (Some(PressGoes::Online), None)
        );
        assert_eq!(
            goes(serde_json::json!({"kind": "rerun", "at": 5, "onto": "work"})),
            (Some(PressGoes::Account), None)
        );
        assert_eq!(
            goes(serde_json::json!({"kind": "room"})),
            (Some(PressGoes::Room), None)
        );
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
    fn names_the_conversations_already_cut_at_a_place() {
        let cut = |id: &str, from: &str, index: u32| {
            let mut summary = summary(serde_json::json!({
                "forkedFrom": {"conversationId": from, "index": index, "files": "then"}
            }));
            summary.id = id.into();
            summary
        };
        let all = [cut("f1", "a", 6), cut("f2", "a", 4), cut("f3", "b", 6)];
        let forks = forks_at("a", 6, &all);
        assert_eq!(
            forks
                .iter()
                .map(|fork| fork.agent.as_str())
                .collect::<Vec<_>>(),
            ["f1"]
        );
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

    fn held(card: serde_json::Value) -> Option<AskCard> {
        let mut row = serde_json::json!({"role": "assistant", "text": ""});
        row.as_object_mut()
            .unwrap()
            .extend(card.as_object().unwrap().clone());
        ask(0, &serde_json::from_value(row).unwrap())
    }

    fn stated(ask: &AskCard) -> String {
        let mut lines = vec![ask.label.clone(), ask.body.clone().unwrap_or_default()];
        lines.extend(ask.facts.iter().map(|fact| match &fact.label {
            Some(label) => format!("{label}: {}", fact.value),
            None => fact.value.clone(),
        }));
        lines.extend(ask.refuse.iter().map(|no| format!("[{no}]")));
        lines.extend(ask.accept.iter().map(|yes| format!("[{yes}]")));
        lines.extend(ask.opens.clone());
        lines.join("\n")
    }

    /// 2026-12-31: an offer's card over the composer said "Needs you", Not now and Accept, and nothing of what it was for.
    #[test]
    fn says_what_an_offer_is_for_and_calls_its_answers_what_the_webs_card_calls_them() {
        let connect = held(
            serde_json::json!({"capabilityOffer": {"requestId": "c", "status": "pending",
            "offer": {"entry": "notion", "name": "Notion", "why": "The spec is a Notion page."}}}),
        );
        assert_eq!(
            stated(&connect.unwrap()),
            "Notion isn't connected yet\nThe spec is a Notion page.\n[Not now]\n[Connect Notion]\n/connections/notion"
        );
        let pay = held(
            serde_json::json!({"paymentOffer": {"requestId": "p", "status": "pending", "offer": {
            "url": "https://api.maps.dev/v1/route", "description": "One route.", "payTo": "0xabc",
            "network": "eip155:8453", "asset": "0x1", "assetName": "USDC", "amountUsd": "0.02",
            "spentTodayUsd": "0.10", "dailyCapUsd": "5", "why": "It has the road closures."}}}),
        );
        assert_eq!(
            stated(&pay.unwrap()),
            "Pay $0.02 USDC?\nOne route.\n\nIt has the road closures.\nEndpoint: https://api.maps.dev/v1/route\nPays to: 0xabc\nSpent today: $0.10 of $5\n[Skip: free]\n[Pay $0.02]"
        );
        let buy = held(serde_json::json!({"cardOffer": {"requestId": "b", "status": "pending", "offer": {
            "merchantUrl": "https://shop.example/cart", "merchantHost": "shop.example", "rail": "link",
            "amount": "23.40", "amountMinor": 2340, "currency": "eur", "limit": "24.57",
            "why": "The domain renewal."}}}))
        .unwrap();
        assert_eq!(buy.card.kind, CardRowKind::CardOffer);
        assert_eq!(
            stated(&buy),
            "Pay 23.40 EUR by card?\nThe domain renewal.\nMerchant: shop.example\nPage: https://shop.example/cart\nCard limit: 24.57 EUR, buffer included\nCard: From your Link wallet\nLink asks you again in its app before the card works.\n[Don't buy]\n[Approve 23.40 EUR]"
        );
        let release = held(serde_json::json!({"credentialOffer": {"requestId": "r", "status": "pending", "offer": {
            "subject": "DATABASE_URL", "kind": "secret", "lane": "shell", "detail": "psql $DATABASE_URL",
            "why": "The migration.", "approvers": ["ada@example.com", "bo@example.com"], "scope": "use"}}}))
        .unwrap();
        assert_eq!(release.label, "Release DATABASE_URL to the agent?");
        assert!(release.body.unwrap().ends_with("The migration."));
        assert!(release.facts[0].code && release.facts[0].value == "psql $DATABASE_URL");
        assert_eq!(release.facts[1].value, "ada@example.com, bo@example.com");
        assert_eq!(
            release.facts[2].value,
            "This one use: the next one asks again"
        );
        assert_eq!(release.accept.as_deref(), Some("Release"));
        let help = held(
            serde_json::json!({"browserHelp": {"requestId": "h", "status": "pending",
            "account": "github.com", "message": "Solve the captcha.", "session": "web 2"}}),
        );
        assert_eq!(
            stated(&help.unwrap()),
            "The agent's browser needs you: github.com\nSolve the captcha.\n/browsers/web%202"
        );
        let terminal = held(
            serde_json::json!({"terminalHelp": {"requestId": "t", "status": "pending",
            "message": "Type your password."}}),
        );
        assert_eq!(
            stated(&terminal.unwrap()),
            "The agent's terminal needs you\nType your password."
        );
        let page = held(
            serde_json::json!({"pageAsk": {"requestId": "q", "status": "pending",
            "page": {"id": "p1", "title": "Pick a layout", "path": "x"}}}),
        );
        assert_eq!(page.unwrap().label, "Pick a layout");
    }

    #[test]
    fn a_card_of_a_kind_the_contract_adds_later_is_asked_with_whatever_words_it_has() {
        let gift = held(
            serde_json::json!({"giftOffer": {"requestId": "g", "status": "pending",
            "offer": {"title": "Send a mug to Ada?", "why": "She fixed the build."}}}),
        )
        .unwrap();
        assert_eq!(gift.card.kind, CardRowKind::Other);
        assert_eq!(gift.card.request_id, "g");
        assert_eq!(stated(&gift), "Send a mug to Ada?\nShe fixed the build.");
        let bare = held(
            serde_json::json!({"giftOffer": {"requestId": "g", "status": "pending", "size": 3}}),
        );
        assert_eq!(bare.unwrap().label, "Needs you");
        let settled =
            held(serde_json::json!({"giftOffer": {"requestId": "g", "status": "skipped"}}));
        assert!(settled.is_none());
    }

    #[test]
    fn says_what_a_subagent_would_run_on_and_that_outside_content_is_why_it_asks() {
        let start = held(serde_json::json!({"permission": {"requestId": "s", "status": "pending",
            "toolName": "spawn", "title": "Use spawn?", "reason": "The gate asks.", "outside": "a page from `Docs`",
            "child": {"move": "spawn", "provider": "claude", "model": "claude-opus-5-6", "effort": "high",
                "fast": true, "account": "work", "on": "gpu-box", "task": "Port the parser",
                "message": "## Goal\n\nPort it."}}}))
        .unwrap();
        assert_eq!(
            stated(&start),
            "Port the parser\n\nStart a subagent\nModel: claude-opus-5-6 · high · Fast · Account: work · On gpu-box\nPrompt: Goal\n\nPort it.\n[Start it]"
        );
        assert_eq!(
            start.caution.as_deref(),
            Some("Asked because outside content came into this turn: a page from `Docs`.")
        );
        assert!(start.repoints);
        let answer = held(serde_json::json!({"permission": {"requestId": "s", "status": "pending",
            "toolName": "answer", "child": {"move": "answer", "provider": "codex", "model": "gpt-6", "on": "here"}}}))
        .unwrap();
        assert_eq!(
            stated(&answer),
            "Answer a subagent?\n\nModel: gpt-6 · In this sandbox\n[Answer it]"
        );
        assert_eq!(answer.caution, None);
        // Where one that is at work already runs is settled.
        assert!(!answer.repoints);
    }

    #[test]
    fn shows_the_edit_a_permission_holds_and_where_its_command_would_run() {
        let edit = held(serde_json::json!({
            "tools": [{"id": "t1", "name": "Edit", "category": "edit", "status": "pending",
                "content": [{"type": "diff", "path": "a.ts", "oldText": "one\ntwo", "newText": "one\nthree"}]}],
            "permission": {"requestId": "e", "status": "pending", "toolName": "Edit", "call": "t1", "path": "a.ts"}}))
        .unwrap();
        assert_eq!(edit.change.as_deref(), Some("  one\n- two\n+ three"));
        let run = held(serde_json::json!({"permission": {"requestId": "e", "status": "pending", "toolName": "Bash",
            "program": {"text": "ls", "language": "bash", "truncated": false, "spans": [], "cwd": "/srv/app", "in": "wsl:Ubuntu"}}}))
        .unwrap();
        assert_eq!(run.change, None);
        assert_eq!(
            stated(&run),
            "Bash\n\nIn the WSL distro Ubuntu\nIn the folder: /srv/app"
        );
    }

    #[test]
    fn carries_the_write_up_a_question_refers_to_and_what_each_choice_gives() {
        let asked = held(serde_json::json!({"question": {"requestId": "q", "status": "pending",
            "document": {"path": "plan.md", "title": "Rollout", "markdown": "# Rollout\n\nFirst the index.", "truncated": true},
            "questions": [{"question": "Which layout?", "header": "Layout", "multiSelect": false, "options": [
                {"label": "Wide", "description": "", "preview": "[a][b]"}, {"label": "Tall", "description": ""}]}]}}))
        .unwrap();
        let document = asked.document.unwrap();
        assert_eq!(
            (document.title.as_str(), document.text.as_str()),
            ("Rollout", "First the index.\n…")
        );
        let options = &asked.card.questions[0].options;
        assert_eq!(options[0].preview.as_deref(), Some("[a][b]"));
        assert_eq!(options[1].preview, None);
    }
}
