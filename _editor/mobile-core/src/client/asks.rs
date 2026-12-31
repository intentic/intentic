//! What waits on a person, read without opening a conversation (redesign area 2): the compact ask a waiting board card
//! answers where it is drawn, the whole asks the answer sheet and the notifications walk, and answering or landing in
//! any sandbox, the open one or not.
//!
//! A permission's ask comes with the roster (`permissionAsk`). A plan's or a question's does not: it is a card in the
//! agent's running turn, which the record does not hold until the turn ends. So the board reads the head of that run
//! (`POST /agent/attach`, its first frame and no more) once per change of the agent's plan and question flags, never on
//! a timer, and keeps what it read in the store beside the roster, so a cold start draws the asks with the board.

use super::daemon::{Daemon, Way};
use super::{Client, link};
use crate::bridge::{
    AskCard, BoardAsk, BoardCard, BoardLane, CardAnswer, CardRowKind, OfferKind, Outcome, Ring,
};
use crate::net::sse::Frame;
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::act::{Accepted, AgentLand, LAND, LandConflict, LandResult, REPLY};
use crate::wire::agents::AgentSummary;
use crate::wire::attach::{
    ATTACH, AgentTranscript, AttachFrame, AttachTurn, TRANSCRIPT, transcript_query,
};
use crate::wire::platform::RpcError;
use crate::wire::transcript::TranscriptRow;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// The most choices or steps a board card shows.
const ON_CARD: usize = 3;
/// A choice the card answers in place is a button: one of at most this many characters...
const SHORT_CHOICE: usize = 24;
/// ...and the card's choices together at most this many, so they sit on one row of a phone's card.
const SHORT_CHOICES: usize = 48;
/// Files a refused land names before counting the rest, as the web does (`landPress.ts`).
const NAMED: usize = 2;

fn asks_key(sandbox: &str) -> String {
    format!("asks:{sandbox}")
}

/// One card an agent waits on, as the dock and the answer sheet draw it whole, and as its board card does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Waiting {
    pub(super) card: AskCard,
    pub(super) board: Option<BoardAsk>,
}

/// An agent's asks as last read, with the attention they were read for ([`mark`]).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub(super) struct Kept {
    mark: String,
    asks: Vec<Waiting>,
}

/// A conversation this phone started that the roster does not hold yet.
#[derive(Debug, Clone)]
struct Started {
    sandbox: String,
    agent: String,
    title: String,
    at: f64,
}

/// What the client lays over the roster when it says the board.
#[derive(Default)]
pub(super) struct Overlay {
    /// By sandbox, then agent; a sandbox's are loaded from the store the first time they are needed.
    kept: HashMap<String, HashMap<String, Kept>>,
    /// Reads under way, by sandbox and agent.
    reading: HashSet<(String, String)>,
    /// Requests answered from this phone that the roster may still show, by request id: their sandbox and agent.
    answered: HashMap<String, (String, String)>,
    started: Vec<Started>,
}

impl Overlay {
    fn kept_for(&mut self, client: &Client, sandbox: &str) -> &mut HashMap<String, Kept> {
        self.kept.entry(sandbox.to_owned()).or_insert_with(|| {
            client
                .stored(|store| store.get_json(&asks_key(sandbox)))
                .unwrap_or_default()
        })
    }
}

/// What a read of an agent's asks is good for: its plan and question flags and its run. Absent while neither flag is
/// up, when the board has nothing to read (a permission's ask comes with the roster).
pub(super) fn mark(agent: &AgentSummary) -> Option<String> {
    let ask = &agent.attention;
    (agent.archived_at.is_none() && (ask.plan || ask.question)).then(|| {
        format!(
            "{}{}:{}",
            u8::from(ask.plan),
            u8::from(ask.question),
            agent.run.as_deref().unwrap_or_default()
        )
    })
}

/// The pending card in row `index`, whole and as a board card answers it.
pub(super) fn waiting(index: usize, row: &TranscriptRow) -> Option<Waiting> {
    let card = super::chrome::ask(index, row)?;
    let board = board_ask(&card, row);
    Some(Waiting { card, board })
}

/// A pending plan, question or permission as its board card draws it; `None` for any other kind.
fn board_ask(ask: &AskCard, row: &TranscriptRow) -> Option<BoardAsk> {
    let card = &ask.card;
    let mut board = BoardAsk {
        kind: card.kind,
        request_id: card.request_id.clone(),
        title: ask.label.clone(),
        options: Vec::new(),
        inline: false,
        steps: Vec::new(),
        program: None,
        always_label: None,
    };
    match card.kind {
        CardRowKind::Question => {
            let first = card.questions.first()?;
            if !first.multi_select {
                board.options = first.options.iter().take(ON_CARD).cloned().collect();
                let shown = |option: &crate::bridge::CardOption| {
                    option
                        .shown
                        .as_deref()
                        .unwrap_or(&option.label)
                        .chars()
                        .count()
                };
                board.inline = card.questions.len() == 1
                    && !first.secret
                    && (1..=ON_CARD).contains(&first.options.len())
                    && first
                        .options
                        .iter()
                        .all(|option| shown(option) <= SHORT_CHOICE)
                    && first.options.iter().map(shown).sum::<usize>() <= SHORT_CHOICES;
            }
        }
        CardRowKind::Plan => {
            let (_, plan) = row.card()?;
            board.steps = plan.text("text").map(plan_steps).unwrap_or_default();
        }
        CardRowKind::Permission => {
            board.program = ask.program.clone();
            board.always_label = card.always_label.clone();
        }
        _ => return None,
    }
    Some(board)
}

/// A plan's first steps as plain lines, each `code` run kept in its backticks for the card to set in the code face: its
/// list items, else its lines of prose, headings left out.
fn plan_steps(text: &str) -> Vec<String> {
    let plain = |line: &str| coded(&crate::render::markdown(line)).trim().to_owned();
    let item = |line: &str| -> Option<String> {
        let line = line.trim_start();
        let rest = line
            .strip_prefix("- ")
            .or_else(|| line.strip_prefix("* "))
            .or_else(|| line.strip_prefix("+ "))
            .or_else(|| {
                let digits = line.chars().take_while(char::is_ascii_digit).count();
                (digits > 0)
                    .then(|| &line[digits..])
                    .and_then(|rest| rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")))
            })?;
        Some(plain(rest))
    };
    let mut steps: Vec<String> = text
        .lines()
        .filter_map(item)
        .filter(|step| !step.is_empty())
        .take(ON_CARD)
        .collect();
    if steps.is_empty() {
        steps = text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .map(plain)
            .filter(|line| !line.is_empty())
            .take(ON_CARD)
            .collect();
    }
    steps
}

/// Rendered markdown as plain text with its inline code back in backticks, as a question's label carries it.
fn coded(rendered: &crate::render::Rendered) -> String {
    let (quads, _) = rendered.spans.as_chunks::<4>();
    let runs: Vec<(usize, usize)> = quads
        .iter()
        .filter(|quad| quad[2] == crate::render::SPAN_CODE && quad[1] > quad[0])
        .map(|quad| (quad[0] as usize, quad[1] as usize))
        .collect();
    if runs.is_empty() {
        return rendered.text.clone();
    }
    let mut out = String::with_capacity(rendered.text.len() + runs.len() * 2);
    let mut unit = 0;
    let marks = |out: &mut String, at: usize| {
        for &(start, end) in &runs {
            if end == at {
                out.push('`');
            }
            if start == at {
                out.push('`');
            }
        }
    };
    for ch in rendered.text.chars() {
        marks(&mut out, unit);
        out.push(ch);
        unit += ch.len_utf16();
    }
    marks(&mut out, unit);
    out
}

/// The ask a card leads with: a plan, else a question, else a permission, the oldest of its kind not answered here.
/// A permission is the roster's own (`permissionAsk`), its always-label borrowed from a read of the same card.
fn compact(
    agent: &AgentSummary,
    kept: Option<&Kept>,
    answered: &HashMap<String, (String, String)>,
) -> Option<BoardAsk> {
    if agent.archived_at.is_some() {
        return None;
    }
    let open = |request: &str| !answered.contains_key(request);
    let read = |kind: CardRowKind| {
        kept.into_iter()
            .flat_map(|kept| &kept.asks)
            .filter_map(|waiting| waiting.board.as_ref())
            .find(|board| board.kind == kind && open(&board.request_id))
            .cloned()
    };
    let ask = &agent.attention;
    if ask.plan
        && let Some(plan) = read(CardRowKind::Plan)
    {
        return Some(plan);
    }
    if ask.question
        && let Some(question) = read(CardRowKind::Question)
    {
        return Some(question);
    }
    if !ask.permission {
        return None;
    }
    match &agent.permission_ask {
        Some(permission) if open(&permission.request_id) => {
            let always_label = kept
                .into_iter()
                .flat_map(|kept| &kept.asks)
                .filter_map(|waiting| waiting.board.as_ref())
                .find(|board| board.request_id == permission.request_id)
                .and_then(|board| board.always_label.clone());
            Some(BoardAsk {
                kind: CardRowKind::Permission,
                request_id: permission.request_id.clone(),
                title: permission.ask.clone(),
                options: Vec::new(),
                inline: false,
                steps: Vec::new(),
                program: permission
                    .program
                    .as_ref()
                    .and_then(|program| program.get("text"))
                    .and_then(|text| text.as_str())
                    .map(str::to_owned),
                always_label,
            })
        }
        Some(_) => None,
        // A sandbox older than `permissionAsk`: the card read, if one was.
        None => read(CardRowKind::Permission),
    }
}

/// Why a land applied nothing: the reader's own uncommitted edits, which no agent can move out of the way, before
/// anything else.
fn land_refused(conflicts: &[LandConflict]) -> Outcome {
    let blockers = |own: bool| {
        conflicts.iter().flat_map(move |conflict| {
            conflict
                .paths
                .iter()
                .filter(move |blocked| !own || blocked.reason == "workspace")
                .map(|blocked| (conflict.repo.as_str(), blocked.path.as_str()))
        })
    };
    let yours = blockers(true).next().is_some();
    let count = blockers(yours).count();
    // The root repository's files read as themselves, a nested one's carry its name.
    let files: Vec<String> = blockers(yours)
        .take(NAMED)
        .map(|(repo, path)| match repo {
            "root" => path.to_owned(),
            _ => format!("{repo}/{path}"),
        })
        .collect();
    Outcome::LandRefused {
        yours,
        more: (count - files.len()) as u32,
        repos: if files.is_empty() {
            conflicts
                .iter()
                .map(|conflict| conflict.repo.clone())
                .collect()
        } else {
            Vec::new()
        },
        files,
    }
}

/// The card of a conversation this phone started, until the roster holds it.
fn started_card(started: &Started) -> BoardCard {
    BoardCard {
        id: started.agent.clone(),
        title: Some(started.title.clone()),
        lane: BoardLane::Active,
        status: "running".into(),
        working: true,
        unread: false,
        model: None,
        activity: None,
        failure: None,
        updated_at: started.at,
        parent: None,
        checklist_done: None,
        checklist_total: None,
        standing: None,
        family_calls: 0,
        failure_kind: None,
        failure_own: false,
        land_failure: None,
        land_said: None,
        asked: None,
        ring: Ring {
            segments: 1,
            active: 1,
            ..Ring::default()
        },
        started_at: Some(started.at),
        answered_at: started.at,
        branch: None,
        session_id: None,
        owner: None,
        auto_approve: None,
        host: None,
        calls: false,
        archived: false,
        archived_at: None,
        can_archive: false,
        clearable: false,
        family_going: false,
        watching: false,
        reactions: Vec::new(),
        ask: None,
        diff_files: None,
        diff_insertions: None,
        diff_deletions: None,
        started_here: Some(started.at),
        group: None,
        effort: None,
        provider: None,
        account: None,
        picked: None,
        continues: None,
        booked: None,
        kept_separate: None,
        short: None,
        relands: None,
        cancels: None,
        others: None,
    }
}

impl CardAnswer {
    fn request_id(&self) -> &str {
        match self {
            CardAnswer::Plan { request_id, .. }
            | CardAnswer::Question { request_id, .. }
            | CardAnswer::Permission { request_id, .. }
            | CardAnswer::Help { request_id, .. }
            | CardAnswer::Offer { request_id, .. }
            | CardAnswer::Page { request_id, .. } => request_id,
        }
    }
}

impl Client {
    /// Lays what the client keeps beside `sandbox`'s roster over its cards: each waiting card's ask, and the
    /// conversations this phone started that the roster does not hold yet, newest first. A map lookup per card.
    pub(super) fn dress(&self, sandbox: &str, agents: &[AgentSummary], cards: &mut Vec<BoardCard>) {
        let Ok(mut overlay) = self.overlay.lock() else {
            return;
        };
        let by_id: HashMap<&str, &AgentSummary> = agents
            .iter()
            .map(|agent| (agent.id.as_str(), agent))
            .collect();
        let answered = std::mem::take(&mut overlay.answered);
        let kept = overlay.kept_for(self, sandbox);
        for card in cards.iter_mut() {
            if let Some(agent) = by_id.get(card.id.as_str()) {
                card.ask = compact(agent, kept.get(&card.id), &answered);
            }
        }
        overlay.answered = answered;
        overlay.started.retain(|started| {
            started.sandbox != sandbox || !by_id.contains_key(started.agent.as_str())
        });
        let started: Vec<BoardCard> = overlay
            .started
            .iter()
            .rev()
            .filter(|started| started.sandbox == sandbox)
            .map(started_card)
            .collect();
        if !started.is_empty() {
            cards.splice(0..0, started);
        }
    }

    /// The roster changed: asks no longer waiting are let go, and an agent whose plan or question flags or run moved
    /// has its asks read again, in the background. Cheap per frame: a string per waiting agent.
    pub(super) fn follow_asks(&'static self, sandbox: &str, agents: &[AgentSummary]) {
        let mut wanted: Vec<(String, String)> = Vec::new();
        {
            let Ok(mut overlay) = self.overlay.lock() else {
                return;
            };
            let Overlay {
                kept,
                reading,
                answered,
                ..
            } = &mut *overlay;
            let kept = kept.entry(sandbox.to_owned()).or_insert_with(|| {
                self.stored(|store| store.get_json(&asks_key(sandbox)))
                    .unwrap_or_default()
            });
            let before = kept.len();
            kept.retain(|id, _| {
                agents
                    .iter()
                    .any(|agent| &agent.id == id && mark(agent).is_some())
            });
            let dropped = kept.len() != before;
            for agent in agents {
                let Some(now) = mark(agent) else {
                    continue;
                };
                let fresh = kept.get(&agent.id).is_some_and(|held| held.mark == now);
                if !fresh && reading.insert((sandbox.to_owned(), agent.id.clone())) {
                    wanted.push((agent.id.clone(), now));
                }
            }
            // An answer stays hidden until the roster and the asks read stop naming its request.
            answered.retain(|request, (of, agent)| {
                of != sandbox
                    || agents.iter().any(|summary| {
                        &summary.id == agent
                            && (summary
                                .permission_ask
                                .as_ref()
                                .is_some_and(|permission| &permission.request_id == request)
                                || kept.get(agent).is_some_and(|held| {
                                    held.asks
                                        .iter()
                                        .any(|waiting| &waiting.card.card.request_id == request)
                                }))
                    })
            });
            if dropped {
                let snapshot = kept.clone();
                self.stored(|store| store.put_json(&asks_key(sandbox), &snapshot));
            }
        }
        for (agent, now) in wanted {
            let sandbox = sandbox.to_owned();
            self.spawn(async move {
                let read = {
                    let _turn = self.ask_reads.acquire().await;
                    self.read_asks(&sandbox, &agent).await
                };
                if let Ok(mut overlay) = self.overlay.lock() {
                    overlay.reading.remove(&(sandbox.clone(), agent.clone()));
                }
                match read {
                    Ok(asks) => self.keep_asks(&sandbox, &agent, Some(now), asks).await,
                    Err(error) => log::info!("asks of {agent}: {error}"),
                }
            });
        }
    }

    /// Keeps `asks` as `agent`'s, read for `mark` (absent: kept only while the roster's mark is the same as it is now),
    /// and says the open sandbox's board again.
    async fn keep_asks(
        &self,
        sandbox: &str,
        agent: &str,
        mark_read: Option<String>,
        asks: Vec<Waiting>,
    ) {
        if self.asks_kept(sandbox, agent, mark_read, asks) {
            self.board_again(sandbox).await;
        }
    }

    /// Whether they changed what the board says.
    fn asks_kept(
        &self,
        sandbox: &str,
        agent: &str,
        mark_read: Option<String>,
        asks: Vec<Waiting>,
    ) -> bool {
        let _board = self.boards.lock();
        let Some(now) = self
            .roster(sandbox)
            .iter()
            .find(|summary| summary.id == agent)
            .and_then(mark)
        else {
            return false;
        };
        // A read the roster moved past while it ran is left for the read that move started.
        if mark_read.is_some_and(|read| read != now) {
            return false;
        }
        let Ok(mut overlay) = self.overlay.lock() else {
            return false;
        };
        let kept = overlay.kept_for(self, sandbox);
        if kept
            .get(agent)
            .is_some_and(|held| held.mark == now && held.asks == asks)
        {
            return false;
        }
        kept.insert(agent.to_owned(), Kept { mark: now, asks });
        let snapshot = kept.clone();
        self.stored(|store| store.put_json(&asks_key(sandbox), &snapshot));
        true
    }

    /// Says `sandbox`'s board again as it is kept now, with what the overlay holds, when it is the one open.
    pub(super) async fn board_again(&self, sandbox: &str) {
        let open = self.state().await.open.as_deref() == Some(sandbox);
        if open {
            self.say_kept_board(sandbox);
        }
    }

    /// Everything `agent` waits on a person for (`Request::PendingAsks`): its open conversation's rows when it is
    /// open here, else a read of its run.
    pub(super) async fn pending_asks(
        &'static self,
        sandbox: Option<String>,
        agent: String,
    ) -> Result<Outcome, SessionError> {
        let open = self.state().await.open.clone();
        let sandbox = sandbox
            .or_else(|| open.clone())
            .ok_or(SessionError::NoAddress)?;
        if open.as_deref() == Some(sandbox.as_str()) && self.conversation(&agent).is_some() {
            return Ok(Outcome::Asks {
                asks: self.asks(&agent),
                secrets: self.takes_secrets(&sandbox),
            });
        }
        let asks = self.read_asks(&sandbox, &agent).await?;
        let cards = asks.iter().map(|waiting| waiting.card.clone()).collect();
        self.keep_asks(&sandbox, &agent, None, asks).await;
        Ok(Outcome::Asks {
            asks: cards,
            secrets: self.takes_secrets(&sandbox),
        })
    }

    /// The asks pending in `agent`'s live run, read from the head of its attach stream; with no run live, in its
    /// newest turn of the record.
    async fn read_asks(&self, sandbox: &str, agent: &str) -> Result<Vec<Waiting>, SessionError> {
        let rows = match self
            .on_daemon(sandbox, Way::Any, |daemon| self.run_head(daemon, agent))
            .await?
        {
            Some(rows) => rows,
            None => {
                let path = format!(
                    "{}{}",
                    TRANSCRIPT.path_with(&[("id", agent)]),
                    transcript_query(None, Some(1))
                );
                let page: AgentTranscript = self.get(sandbox, Way::Any, &path).await?;
                page.messages
            }
        };
        self.saw_payments(sandbox, &rows);
        Ok(rows
            .iter()
            .enumerate()
            .filter_map(|(index, row)| waiting(index, row))
            .collect())
    }

    /// The rows of `agent`'s live run so far, or `None` when no run is live.
    async fn run_head(
        &self,
        daemon: Daemon,
        agent: &str,
    ) -> Result<Option<Vec<TranscriptRow>>, HttpError> {
        let body = AttachTurn {
            conversation_id: agent.to_owned(),
            run: None,
        };
        let mut head = None;
        let streamed = self
            .http
            .events::<AttachFrame>(
                reqwest::Method::POST,
                &format!("{}{}", daemon.base, ATTACH.path),
                Auth::Bearer(&daemon.token),
                Some(&body),
                |frame| match frame {
                    Ok(Frame::Message(AttachFrame::Attached { rows, .. })) => {
                        head = Some(Some(rows));
                        false
                    }
                    Ok(Frame::Error(error)) => {
                        let error: Option<RpcError> = serde_json::from_value(error).ok();
                        if error.is_some_and(|error| error.code == "NOT_FOUND") {
                            head = Some(None);
                        }
                        false
                    }
                    Ok(Frame::Message(AttachFrame::End) | Frame::Done(_)) => false,
                    _ => true,
                },
            )
            .await;
        match (head, streamed) {
            (Some(head), _) => Ok(head),
            (None, Err(HttpError::Status { status: 404, .. })) => Ok(None),
            (None, Err(error)) => Err(error),
            (None, Ok(())) => Err(HttpError::Decode(
                "the run's stream ended before its head".into(),
            )),
        }
    }

    async fn sandbox_or_open(&self, sandbox: Option<String>) -> Result<String, SessionError> {
        match sandbox {
            Some(sandbox) => Ok(sandbox),
            None => self.open_sandbox().await,
        }
    }

    /// Answers a card in `sandbox` (the open one when absent). The card's ask leaves its board card at once and comes
    /// back if the daemon refuses the answer. A yes on a payment takes the owner's approval from the platform first
    /// (wallet.rs), and a secret in an answer goes to the sandbox's store first (secrets.rs); when either does not come
    /// through, nothing is sent and the card waits as it was.
    pub(super) async fn answer(
        &self,
        mut answer: CardAnswer,
        sandbox: Option<String>,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.sandbox_or_open(sandbox).await?;
        let request = answer.request_id().to_owned();
        let approval = match &answer {
            CardAnswer::Offer {
                offer: OfferKind::Payment,
                accept: true,
                ..
            } => match self.payment_yes(&sandbox, &request).await? {
                super::wallet::Yes::Plain => None,
                super::wallet::Yes::Approved(id) => Some(id),
                super::wallet::Yes::OnTheWeb => return Ok(super::wallet::on_the_web()),
            },
            _ => None,
        };
        let secret_from = match self.with_secrets(&sandbox, &mut answer).await {
            Ok(agent) => agent,
            Err(error) => return Ok(super::secrets::not_kept(error)),
        };
        let agent = self.answering(&sandbox, &request);
        if agent.is_some() {
            self.board_again(&sandbox).await;
        }
        let sent: Result<Accepted, SessionError> = self
            .post(
                &sandbox,
                Way::Any,
                REPLY.path,
                &super::act::reply(answer, approval),
            )
            .await;
        match sent {
            Ok(_) => {
                // Read again at the roster's next word, which names the next ask if one waits behind this.
                if let (Some(agent), Ok(mut overlay)) = (&agent, self.overlay.lock())
                    && let Some(held) = overlay.kept_for(self, &sandbox).get_mut(agent)
                {
                    held.mark.clear();
                }
                if let Some(agent) = &secret_from {
                    self.secrets_sent(&sandbox, agent);
                }
                Ok(Outcome::Done)
            }
            Err(error) => {
                if let Ok(mut overlay) = self.overlay.lock() {
                    overlay.answered.remove(&request);
                }
                if agent.is_some() {
                    self.board_again(&sandbox).await;
                }
                Err(error)
            }
        }
    }

    /// Stores each secret given to a question and puts what names it there in its place; the conversation that asked,
    /// where there was one to store.
    async fn with_secrets(
        &self,
        sandbox: &str,
        answer: &mut CardAnswer,
    ) -> Result<Option<String>, SessionError> {
        let CardAnswer::Question {
            answers,
            cancelled: false,
            secrets,
            ..
        } = answer
        else {
            return Ok(None);
        };
        let Some(given) = secrets.take() else {
            return Ok(None);
        };
        let mut values: Vec<(String, String)> = given
            .values
            .into_iter()
            .filter(|(_, value)| !value.trim().is_empty())
            .collect();
        values.sort();
        let references = self.keep_secrets(sandbox, &given.agent, &values).await?;
        for ((question, _), reference) in values.into_iter().zip(references) {
            answers.entry(question).or_default().push(reference);
        }
        Ok(Some(given.agent))
    }

    /// Marks `request` answered, for the board to be said without its ask; the agent it was asked by, when the board
    /// knows.
    fn answering(&self, sandbox: &str, request: &str) -> Option<String> {
        let agents = self.roster(sandbox);
        let mut overlay = self.overlay.lock().ok()?;
        let kept = overlay.kept_for(self, sandbox);
        let asked = agents
            .iter()
            .find(|agent| {
                agent
                    .permission_ask
                    .as_ref()
                    .is_some_and(|permission| permission.request_id == request)
                    || kept.get(&agent.id).is_some_and(|held| {
                        held.asks
                            .iter()
                            .any(|waiting| waiting.card.card.request_id == request)
                    })
            })
            .map(|agent| agent.id.clone())?;
        overlay
            .answered
            .insert(request.to_owned(), (sandbox.to_owned(), asked.clone()));
        Some(asked)
    }

    /// Lands `agent`'s work in `sandbox` (the open one when absent).
    pub(super) async fn land(
        &self,
        agent: String,
        sandbox: Option<String>,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.sandbox_or_open(sandbox).await?;
        let (path, body) = super::act::path_and_body(LAND, &AgentLand { id: agent })?;
        let result: LandResult = self.post(&sandbox, Way::Any, &path, &body).await?;
        if result.landed {
            return Ok(Outcome::Done);
        }
        Ok(land_refused(
            result.conflicts.as_deref().unwrap_or_default(),
        ))
    }

    /// A first message is starting `agent`'s conversation: its card stands on the board at once, titled from `text`.
    pub(super) async fn starting(&self, sandbox: &str, agent: &str, text: &str) {
        let started = Started {
            sandbox: sandbox.to_owned(),
            agent: agent.to_owned(),
            title: super::title::derive(text),
            at: link::now().0 as f64,
        };
        if let Ok(mut overlay) = self.overlay.lock() {
            overlay.started.push(started);
        }
        self.board_again(sandbox).await;
    }

    /// Whether `agent`'s conversation is only a first message on its way here.
    pub(super) fn never_started(&self, sandbox: &str, agent: &str) -> bool {
        self.overlay.lock().is_ok_and(|overlay| {
            (overlay.started.iter())
                .any(|started| started.sandbox == sandbox && started.agent == agent)
        })
    }

    /// The send that was starting `agent`'s conversation was refused: its card goes.
    pub(super) async fn not_started(&self, sandbox: &str, agent: &str) {
        if let Ok(mut overlay) = self.overlay.lock() {
            overlay
                .started
                .retain(|started| started.sandbox != sandbox || started.agent != agent);
        }
        self.board_again(sandbox).await;
    }

    /// Everything the overlay holds goes, with the store it was kept in (a sign-out).
    pub(super) fn forget_overlay(&self) {
        if let Ok(mut overlay) = self.overlay.lock() {
            *overlay = Overlay::default();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::CardOption;

    fn summary(json: serde_json::Value) -> AgentSummary {
        let mut base = serde_json::json!({
            "id": "a1", "status": "awaiting", "provider": "claude", "harness": "native", "updatedAt": 1,
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
        });
        if let (Some(base), Some(extra)) = (base.as_object_mut(), json.as_object()) {
            base.extend(extra.clone());
        }
        serde_json::from_value(base).unwrap()
    }

    fn row(json: serde_json::Value) -> TranscriptRow {
        serde_json::from_value(json).unwrap()
    }

    fn kept(rows: &[TranscriptRow]) -> Kept {
        Kept {
            mark: String::new(),
            asks: rows
                .iter()
                .enumerate()
                .filter_map(|(index, row)| waiting(index, row))
                .collect(),
        }
    }

    #[test]
    fn a_short_single_choice_question_is_answered_on_the_card() {
        let asked = row(
            serde_json::json!({"role": "assistant", "text": "", "question": {
            "requestId": "q1", "status": "pending", "questions": [{
                "question": "Which checkout should annual plans use?", "header": "Checkout", "multiSelect": false,
                "options": [
                    {"label": "Hosted page (Recommended)", "description": "Stripe hosts the form."},
                    {"label": "Embedded form", "description": "We own the form."}]}]}}),
        );
        let agent = summary(
            serde_json::json!({"attention": {"plan": false, "question": true, "permission": false,
            "capability": false, "credential": false, "conflict": false}}),
        );
        let ask = compact(&agent, Some(&kept(&[asked])), &HashMap::new()).unwrap();
        assert_eq!(ask.kind, CardRowKind::Question);
        assert_eq!(ask.title, "Which checkout should annual plans use?");
        assert!(ask.inline);
        assert_eq!(
            ask.options[0],
            CardOption {
                label: "Hosted page (Recommended)".into(),
                description: Some("Stripe hosts the form.".into()),
                shown: Some("Hosted page".into()),
                recommended: Some(true),
                preview: None,
            }
        );
        assert_eq!(ask.options[1].recommended, Some(false));
        // Answered here: gone from the card before the roster says so.
        let answered = HashMap::from([("q1".to_owned(), ("s".to_owned(), "a1".to_owned()))]);
        assert_eq!(
            compact(
                &agent,
                Some(&kept(&[row(
                    serde_json::json!({"role": "assistant", "text": "",
            "question": {"requestId": "q1", "status": "pending", "questions": []}})
                )])),
                &answered
            ),
            None
        );
    }

    #[test]
    fn a_long_or_many_choice_question_opens_the_sheet() {
        let many = row(
            serde_json::json!({"role": "assistant", "text": "", "question": {
            "requestId": "q2", "status": "pending", "questions": [{
                "question": "Which?", "multiSelect": false,
                "options": [{"label": "A"}, {"label": "B"}, {"label": "C"}, {"label": "D"}]}]}}),
        );
        let ask = board_ask(&waiting(0, &many).unwrap().card, &many).unwrap();
        assert_eq!(ask.options.len(), 3);
        assert!(!ask.inline);
        let long = row(
            serde_json::json!({"role": "assistant", "text": "", "question": {
            "requestId": "q3", "status": "pending", "questions": [{
                "question": "Which?", "multiSelect": false,
                "options": [{"label": "Rewrite the whole checkout flow on the server"}, {"label": "Leave it"}]}]}}),
        );
        assert!(
            !board_ask(&waiting(0, &long).unwrap().card, &long)
                .unwrap()
                .inline
        );
        let several = row(
            serde_json::json!({"role": "assistant", "text": "", "question": {
            "requestId": "q4", "status": "pending", "questions": [{
                "question": "Which?", "multiSelect": true, "options": [{"label": "A"}, {"label": "B"}]}]}}),
        );
        let ask = board_ask(&waiting(0, &several).unwrap().card, &several).unwrap();
        assert!(!ask.inline && ask.options.is_empty());
        let secret = row(
            serde_json::json!({"role": "assistant", "text": "", "question": {
            "requestId": "q5", "status": "pending", "questions": [{
                "question": "Which?", "multiSelect": false, "secret": true, "options": [{"label": "A"}, {"label": "B"}]}]}}),
        );
        assert!(
            !board_ask(&waiting(0, &secret).unwrap().card, &secret)
                .unwrap()
                .inline
        );
    }

    #[test]
    fn a_step_keeps_its_code_runs_in_backticks() {
        assert_eq!(
            plan_steps("- Run `pnpm test` then **ship** `v2`\n- Name it `📦box``x`"),
            ["Run `pnpm test` then ship `v2`", "Name it `📦box``x`"]
        );
        assert_eq!(plan_steps("1. No code here"), ["No code here"]);
    }

    #[test]
    fn a_plan_shows_its_first_steps_and_a_permission_the_rosters_ask() {
        let plan = row(
            serde_json::json!({"role": "assistant", "text": "", "plan": {"requestId": "p1", "status": "pending",
            "text": "## Soft deletes for users\n\n1. Add `deletedAt` to the users table\n2. Filter deleted users out of every query\n3. Restore button on the admin page\n4. Tests"}}),
        );
        let asked = summary(serde_json::json!({
            "attention": {"plan": true, "question": false, "permission": true, "capability": false, "credential": false, "conflict": false},
            "permissionAsk": {"requestId": "r1", "ask": "Run pnpm add stripe", "program": {"text": "pnpm add stripe@17.4.0", "language": "bash", "truncated": false, "spans": []}},
        }));
        let ask = compact(
            &asked,
            Some(&kept(std::slice::from_ref(&plan))),
            &HashMap::new(),
        )
        .unwrap();
        assert_eq!(ask.title, "Soft deletes for users");
        assert_eq!(
            ask.steps,
            [
                "Add `deletedAt` to the users table",
                "Filter deleted users out of every query",
                "Restore button on the admin page"
            ]
        );
        // The plan answered here: the permission the roster names is next, its always-label borrowed from a read.
        let answered = HashMap::from([("p1".to_owned(), ("s".to_owned(), "a1".to_owned()))]);
        let permission = row(
            serde_json::json!({"role": "assistant", "text": "", "permission": {"requestId": "r1",
            "status": "pending", "toolName": "Bash", "title": "Run pnpm add stripe", "alwaysLabel": "Allow pnpm add"}}),
        );
        let ask = compact(&asked, Some(&kept(&[plan, permission])), &answered).unwrap();
        assert_eq!(ask.kind, CardRowKind::Permission);
        assert_eq!(ask.title, "Run pnpm add stripe");
        assert_eq!(ask.program.as_deref(), Some("pnpm add stripe@17.4.0"));
        assert_eq!(ask.always_label.as_deref(), Some("Allow pnpm add"));
        // Nothing read yet: a plan waits for its read, a permission does not.
        let ask = compact(&asked, None, &HashMap::new()).unwrap();
        assert_eq!(ask.kind, CardRowKind::Permission);
        assert_eq!(ask.always_label, None);
    }

    #[test]
    fn reads_again_only_when_the_plan_or_question_flags_or_the_run_move() {
        let quiet = summary(serde_json::json!({}));
        assert_eq!(mark(&quiet), None);
        let mut asking = summary(serde_json::json!({"run": "r1"}));
        asking.attention.question = true;
        let first = mark(&asking).unwrap();
        asking.updated_at = crate::wire::Millis(99);
        asking.attention.permission = true;
        assert_eq!(mark(&asking).as_ref(), Some(&first));
        asking.run = Some("r2".into());
        assert_ne!(mark(&asking).unwrap(), first);
    }

    /// (2026-12-28) The app said "Couldn't land:" and every path; the web names two files, and whose edits hold them.
    #[test]
    fn a_refused_land_names_the_readers_own_edits_first_and_counts_past_two_files() {
        let refused = |conflicts: serde_json::Value| {
            land_refused(&serde_json::from_value::<Vec<LandConflict>>(conflicts).unwrap())
        };
        let said = |yours: bool, files: &[&str], more: u32, repos: &[&str]| Outcome::LandRefused {
            yours,
            files: files.iter().map(ToString::to_string).collect(),
            more,
            repos: repos.iter().map(ToString::to_string).collect(),
        };
        let moved = serde_json::json!([
            {"repo": "root", "clean": 3, "paths": [{"path": "src/a.ts", "reason": "diverged"}, {"path": "logo.png", "reason": "binary"}]},
            {"repo": "api", "clean": 0, "paths": [{"path": "src/a.ts", "reason": "diverged"}]},
        ]);
        assert_eq!(
            refused(moved),
            said(false, &["src/a.ts", "logo.png"], 1, &[])
        );
        let held = serde_json::json!([
            {"repo": "root", "clean": 3, "paths": [{"path": "src/a.ts", "reason": "diverged"}]},
            {"repo": "api", "clean": 0, "paths": [{"path": "src/b.ts", "reason": "workspace"}]},
        ]);
        assert_eq!(refused(held), said(true, &["api/src/b.ts"], 0, &[]));
        let unreached = serde_json::json!([{"repo": "api", "clean": 0, "paths": []}]);
        assert_eq!(refused(unreached), said(false, &[], 0, &["api"]));
        assert_eq!(refused(serde_json::json!([])), said(false, &[], 0, &[]));
    }
}
