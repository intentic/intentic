//! A conversation's chrome, as the web's phone conversation draws it around the rows: its session (the header's glyph,
//! the session sheet's toggles, the strips over the composer), the cards waiting on a person (the dock over the
//! composer), and what a long press on a row offers (edit, fork, rewind, read aloud). Reads come from the open sandbox's
//! kept roster and the open conversation's rows; changes go to the daemon, and a change that answers with the
//! conversation's card is kept in the roster at once, so the sheet opened again says it before the next frame does.

use super::conversations::{page_key, row_change};
use super::{Client, board_key, failed, session_key};
use crate::bridge::{
    AskCard, AutoApproveMark, CardReaction, CardRowKind, EndingKind, Event, ForkFiles, ForkOf,
    MessageActions, NotifyLevel, Outcome, Request, SessionFacts, SessionJob, SessionPress, WayOut,
};
use crate::conversation::{Change, Conversation, layout};
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::act::{MessageReceipt, SEND, SendMessage};
use crate::wire::agents::{self, AgentPress, AgentStatus, AgentSummary, EndingReason};
use crate::wire::attach::{AgentTranscript, TRANSCRIPT, transcript_query};
use crate::wire::lenient::True;
use crate::wire::session::DaemonSession;
use crate::wire::session_acts::{
    AUTO_LAND, AgentAutoLand, AgentId, AgentNotify, AgentProceed, AgentStopJob, CARD, DISCARD,
    GUARDRAILS, GuardrailsView, NOTIFY, PROCEED, REWIND, RewindResult, RewindTurn, SETTINGS,
    STOP_JOB, SettingsRules,
};
use crate::wire::transcript::{Role, TranscriptRow};

/// How many of the person's turns the page read again after a rewind holds, as the first read's.
const PAGE_TURNS: u32 = 10;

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
                    facts: self.session_facts(&agent).await,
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
            Request::Discard { agent } => self.discard(agent).await,
            Request::StopJob { agent, job } => self.stop_job(agent, job).await,
            Request::Continue { agent } => self.carry_on(agent).await,
            Request::Asks { agent } => {
                return Outcome::Asks {
                    asks: self.asks(&agent),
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

    async fn roster(&self) -> Option<(String, Vec<AgentSummary>)> {
        let sandbox = self.state.lock().await.open.clone()?;
        let agents: Vec<AgentSummary> = self
            .stored(|store| store.get_json(&board_key(&sandbox)))
            .unwrap_or_default();
        Some((sandbox, agents))
    }

    /// Who this reader is to the open sandbox: the daemon session's verified address, else the platform's.
    async fn reader(&self, sandbox: &str) -> Option<String> {
        let session: Option<DaemonSession> = self.stored(|store| {
            Ok(store
                .secret(&session_key(sandbox))?
                .and_then(|json| serde_json::from_str(&json).ok()))
        });
        match session {
            Some(session) => Some(session.email),
            None => self
                .state
                .lock()
                .await
                .platform
                .as_ref()
                .map(|platform| platform.email.clone()),
        }
    }

    /// From the roster as it last came; an agent it does not hold (an archived one) is asked for by itself.
    async fn session_facts(&self, agent: &str) -> Option<SessionFacts> {
        let (sandbox, agents) = self.roster().await?;
        let summary = match agents.into_iter().find(|summary| summary.id == agent) {
            Some(summary) => summary,
            None => {
                let (base, token) = self.daemon(&sandbox).await?;
                let url = format!("{base}{}", CARD.path_with(&[("id", agent)]));
                self.http
                    .json::<AgentSummary>(
                        reqwest::Method::GET,
                        &url,
                        Auth::Bearer(&token),
                        &[],
                        None::<&()>,
                    )
                    .await
                    .ok()?
                    .value
            }
        };
        let reader = self.reader(&sandbox).await;
        Some(facts(&summary, reader.as_deref()))
    }

    async fn session_defaults(&self) -> Outcome {
        let answers = async {
            let sandbox = self.state.lock().await.open.clone()?;
            self.daemon(&sandbox).await
        }
        .await;
        let Some((base, token)) = answers else {
            return Outcome::SessionDefaults {
                lands_by_default: false,
                proceeds_by_default: false,
            };
        };
        let (settings_url, guardrails_url) = (
            format!("{base}{}", SETTINGS.path),
            format!("{base}{}", GUARDRAILS.path),
        );
        let (settings, guardrails) = tokio::join!(
            self.http.json::<SettingsRules>(
                reqwest::Method::GET,
                &settings_url,
                Auth::Bearer(&token),
                &[],
                None::<&()>,
            ),
            self.http.json::<GuardrailsView>(
                reqwest::Method::GET,
                &guardrails_url,
                Auth::Bearer(&token),
                &[],
                None::<&()>,
            ),
        );
        Outcome::SessionDefaults {
            lands_by_default: settings.is_ok_and(|answer| answer.value.lands_by_default()),
            proceeds_by_default: guardrails.is_ok_and(|answer| answer.value.proceeds_by_default()),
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
        let mut agents: Vec<AgentSummary> = self
            .stored(|store| store.get_json(&board_key(sandbox)))
            .unwrap_or_default();
        match agents.iter_mut().find(|kept| kept.id == summary.id) {
            Some(kept) => *kept = summary,
            None => return,
        }
        self.board_changed(sandbox, &agents);
    }

    async fn discard(&'static self, agent: String) -> Result<(), SessionError> {
        let sandbox = self.open_sandbox().await?;
        let path = DISCARD.path_with(&[("id", &agent)]);
        let _: serde::de::IgnoredAny = self
            .call(&sandbox, &path, &AgentId { id: agent.clone() })
            .await?;
        // Gone from the daemon: gone from the board now, rather than at the next frame.
        let mut agents: Vec<AgentSummary> = self
            .stored(|store| store.get_json(&board_key(&sandbox)))
            .unwrap_or_default();
        agents.retain(|kept| kept.id != agent);
        self.board_changed(&sandbox, &agents);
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
            message_id: Some(super::act::uuid()),
            continues: Some(True),
            ..SendMessage::default()
        };
        let receipt: MessageReceipt = self.call(&sandbox, SEND.path, &message).await?;
        if let Some(run) = receipt.run {
            self.run_started(&agent, run);
        }
        Ok(())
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
        let (base, token) = self.daemon(&sandbox).await.ok_or(SessionError::NoAddress)?;
        let url = format!(
            "{base}{}{}",
            TRANSCRIPT.path_with(&[("id", &agent)]),
            transcript_query(None, Some(PAGE_TURNS))
        );
        let page = self
            .http
            .json::<AgentTranscript>(
                reqwest::Method::GET,
                &url,
                Auth::Bearer(&token),
                &[],
                None::<&()>,
            )
            .await?;
        self.stored(|store| store.put_json(&page_key(&sandbox, &agent), &page.value));
        if let Some(rows) = rows
            && let Ok(mut held) = rows.lock()
        {
            let change = held.reset(page.value);
            self.say_held(&agent, &held, change);
        }
        Ok(())
    }

    fn say_held(&self, agent: &str, held: &crate::conversation::Conversation, change: Change) {
        self.emit(Event::Rows {
            agent: agent.to_owned(),
            count: held.len() as u32,
            change: row_change(change),
            live: held.live(),
            more: held.more(),
        });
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
            self.say_held(agent, &held, change);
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
    })
}

/// The session as the app draws it, for `reader` (the web's `notifyLevelOf`, `tookPart`, `wayOutOf`).
pub(crate) fn facts(summary: &AgentSummary, reader: Option<&str>) -> SessionFacts {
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
    let press = match &summary.press {
        Some(AgentPress::Continue { ending }) => Some(SessionPress {
            reason: match ending.reason {
                EndingReason::Limit => EndingKind::Limit,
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
    };
    let way_out = (summary.status == AgentStatus::Error)
        .then(|| {
            let workspace = summary
                .failure_code
                .as_deref()
                .is_some_and(|code| WORKSPACE_WALLS.contains(&code));
            let repeats = summary.failure_repeats.unwrap_or(1);
            (workspace || repeats >= 2).then_some(WayOut { workspace, repeats })
        })
        .flatten();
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
        proceed: summary.proceed_without_asking,
        auto_approve: summary.auto_approve.as_ref().and_then(|mark| match mark {
            agents::AutoApprove::Own => Some(AutoApproveMark::Own),
            agents::AutoApprove::Inherited => Some(AutoApproveMark::Inherited),
            agents::AutoApprove::Other(_) => None,
        }),
        notify: reader.map(|_| own_notify.unwrap_or(notify_default)),
        notify_default,
        diff_files: diff.map(|diff| diff.files as u32),
        diff_insertions: diff.map(|diff| diff.insertions as u32),
        diff_deletions: diff.map(|diff| diff.deletions as u32),
        jobs,
        press,
        way_out,
    }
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
    let plain = |text: String| crate::render::markdown(&text).text.trim().to_owned();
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
    fn hears_everything_of_a_conversation_it_took_part_in_unless_it_said_otherwise() {
        let started = summary(serde_json::json!({"startedBy": "Ada@example.com"}));
        assert_eq!(
            facts(&started, Some("ada@example.com")).notify,
            Some(NotifyLevel::All)
        );
        assert_eq!(
            facts(&started, Some("bo@example.com")).notify,
            Some(NotifyLevel::Nothing)
        );
        let quiet = summary(serde_json::json!({
            "startedBy": "ada@example.com",
            "notify": [{"email": "ada@example.com", "level": "asks", "at": 2}],
        }));
        let read = facts(&quiet, Some("ada@example.com"));
        assert_eq!(read.notify, Some(NotifyLevel::Asks));
        assert_eq!(read.notify_default, NotifyLevel::All);
        assert_eq!(facts(&quiet, None).notify, None);
    }

    #[test]
    fn offers_a_way_out_only_of_a_wall_the_turn_keeps_hitting() {
        let once = summary(serde_json::json!({"status": "error", "failure": "boom"}));
        assert_eq!(facts(&once, None).way_out, None);
        let twice = summary(serde_json::json!({"status": "error", "failureRepeats": 3}));
        assert_eq!(
            facts(&twice, None).way_out,
            Some(WayOut {
                workspace: false,
                repeats: 3
            })
        );
        let broken =
            summary(serde_json::json!({"status": "error", "failureCode": "workspace-broken"}));
        assert!(facts(&broken, None).way_out.unwrap().workspace);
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
        let read = facts(&held, Some("bo@example.com"));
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
        assert_eq!(facts(&none, None).press, None);
    }

    #[test]
    fn cuts_above_a_persons_message_or_at_the_end_of_the_turn_pressed() {
        let page: AgentTranscript = serde_json::from_value(serde_json::json!({
            "messages": [
                {"role": "user", "text": "Add soft deletes", "messageId": "m1", "rewindIndex": 4},
                {"role": "assistant", "text": "Done, **all** of it."},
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
        // A reply: the cut is below its turn, above the next message, and it reads aloud as plain words.
        let reply = actions_at(&held, 1).unwrap();
        assert_eq!(reply.message_id.as_deref(), Some("m2"));
        assert_eq!(reply.message_text.as_deref(), Some("Now the tests"));
        assert_eq!((reply.keep, reply.drops), (6, 2));
        assert_eq!(reply.speech.as_deref(), Some("Done, all of it."));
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
        // Those words are part of the turn they opened.
        assert!(actions_at(&held, 2).unwrap().whole);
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
