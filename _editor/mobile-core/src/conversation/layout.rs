//! What a row's drawing needs beyond the row itself, read off the rows around it as the web's transcript reads them: the
//! turn it is in (a person's prompt to the next), whether its run is still streaming, the checklist snapshot before
//! its own, the notices its turn's receipt counts, and the reports that arrived right after it. Worked out under the
//! conversation's lock as a row is read, from the turn it sits in only, so a streamed frame costs one turn's scan.

use super::files::Files;
use super::jobs::{self, Told};
use super::notices::{self, Offer};
use super::stretch::{self, Steps};
use super::topics::{marks_topic, opens_topic, opens_turn, topic_start};
use crate::render::settled::Settled;
use crate::wire::agents::AgentJob;
use crate::wire::transcript::{Role, Speaker, TodoItem, TranscriptRow};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};

/// The app's settings every row reads: "Always show steps", and the phone's offset from UTC for a row's clock.
static STEPS: AtomicBool = AtomicBool::new(false);
static CLOCK_OFFSET: AtomicI32 = AtomicI32::new(0);
/// The open sandbox runs hands-off ([`Context::plain`]).
static PLAIN: AtomicBool = AtomicBool::new(false);

/// Sets what [`Context`] reads for every row; whether anything changed.
pub fn settle(steps: bool, offset_minutes: i32) -> bool {
    let steps_changed = STEPS.swap(steps, Ordering::Relaxed) != steps;
    let clock_changed = CLOCK_OFFSET.swap(offset_minutes, Ordering::Relaxed) != offset_minutes;
    steps_changed || clock_changed
}

/// Sets the words the open sandbox speaks: the web's plain ones where it runs hands-off, git's where it does not.
/// Whether they changed.
pub fn speak(plain: bool) -> bool {
    PLAIN.swap(plain, Ordering::Relaxed) != plain
}

/// A turn's receipt: how it went, and the notices it counts instead of drawing (noticeLayout.ts on the web).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Receipt {
    /// The notices it stands for, oldest first: kept only while the receipt is open, which lists them.
    pub notices: Vec<TranscriptRow>,
    pub count: usize,
    pub problems: usize,
    pub warnings: usize,
    /// How long its runs took: as the sandbox counted them where it did, else summed from the rows they ended in.
    pub duration_ms: Option<f64>,
    pub stopped: bool,
    /// The latest notice saying where the work went.
    pub land: Option<TranscriptRow>,
    /// The harness profile it ran on, where that was not the full one.
    pub profile: Option<String>,
    /// Its turn is still being written: the receipt says its count alone.
    pub live: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Context {
    /// The parts of the row a press turned from how they start (`row::PART_*`), one bit each. Those past the bits are in
    /// `keys`, by their number.
    pub open: u128,
    /// The calls (and groups of calls) a press turned from how they start, by `steps::key`: by the call's id, so a call
    /// keeps its state while the row's calls stream in around it.
    pub keys: Vec<u64>,
    /// The row is in the run still streaming.
    pub live: bool,
    /// Every run shows its steps rather than folding them under one line.
    pub always_steps: bool,
    /// The steps drawn here, including those from later rows.
    pub steps: Steps,
    /// The job a row of news stands for, where the row it was started in is not held.
    pub job: Option<Told>,
    /// What the turn left to open, for the row it ends its words in, and which of it is a note.
    pub files: Files,
    pub notes: Vec<String>,
    pub clock_offset: i32,
    /// What an agent did and where its work went are said in the web's plain words rather than git's and the tools' own
    /// (`useAudience`'s maker).
    pub plain: bool,
    /// Drawn elsewhere: counted on its turn's receipt, or in the group an earlier row draws.
    pub hidden: bool,
    /// For a checklist after the turn's first: the snapshot before it, which it is drawn against. Absent, it is drawn
    /// in full.
    pub previous: Option<Vec<TodoItem>>,
    /// A checklist that moved nothing since the one before it: not drawn.
    pub unmoved: bool,
    /// The receipt this row carries at its foot.
    pub receipt: Option<Receipt>,
    /// The reports (or news) that arrived right after this one, which it draws as one block with its own.
    pub group: Vec<TranscriptRow>,
    /// The day it opens a turn on, where the row before it was on another ([`opens_day`]).
    pub day: Option<i32>,
    /// It opens a new topic, and the line above it says so ([`opens_topic`]).
    pub topic: bool,
    /// It stands above the topic the conversation is on.
    pub past: bool,
    /// It marks a topic whose line says it already: only what the topic's session was told is left to say here.
    pub lined: bool,
    /// What a notice lets the reader do about it.
    pub offer: Option<Offer>,
    /// A prompt says who wrote it: more than one person has here.
    pub named: bool,
    /// What the row's words have settled, while its run streams them in.
    pub settled: Option<Arc<Settled>>,
}

impl Context {
    pub fn steps_live(&self) -> bool {
        matches!(&self.steps, Steps::Here(s) if s.live)
    }

    /// Takes in what `row`'s words have settled since they `had`: only an answer still being written, which is rendered
    /// again with every word. One that has just ended goes on from what it had a last time, read like any words that came
    /// since: they may say where a link in it goes.
    pub fn settle(&mut self, row: &TranscriptRow, had: Option<&Arc<Settled>>) {
        // Words that name artifacts are read again whole: their names became links as the turn ended.
        if row.role == Role::Assistant && row.artifacts.is_none() && (self.live || had.is_some()) {
            self.settled = Settled::of(had, &row.text);
        }
    }

    /// What is kept of [`Context::settled`] for the words that come next.
    pub fn go_on(self) -> Option<Arc<Settled>> {
        self.settled.filter(|_| self.live)
    }

    pub fn is_open(&self, part: u32) -> bool {
        if part < u128::BITS {
            self.open & (1u128 << part) != 0
        } else {
            self.toggled(u64::from(part))
        }
    }

    /// Whether a press turned the call (or group) `key` from how it starts.
    pub fn toggled(&self, key: u64) -> bool {
        self.keys.contains(&key)
    }
}

/// Another agent's words, a watch that fired, an answered need: something that arrived for the agent, drawn as what
/// it is rather than as a prompt.
pub fn is_arrival(row: &TranscriptRow) -> bool {
    row.agent_words.is_some() || row.watch_wake.is_some()
}

/// Another sandbox's words: they arrived like any agent's, and they are what the conversation was asked.
pub fn from_sandbox(row: &TranscriptRow) -> bool {
    row.agent_words
        .as_ref()
        .is_some_and(|words| words.sandbox.is_some())
}

fn is_report(row: &TranscriptRow) -> bool {
    row.agent_words
        .as_ref()
        .is_some_and(|words| words.kind == "child")
}

fn is_news(row: &TranscriptRow) -> bool {
    row.child_news.is_some()
}

/// Rows that share a block when they arrive back to back: reports with reports, news with news.
fn family(row: &TranscriptRow) -> u8 {
    if is_report(row) {
        1
    } else if is_news(row) {
        2
    } else {
        0
    }
}

/// Whether `row` is one that can share a block, whose members its parts then are.
pub fn in_blocks(row: &TranscriptRow) -> bool {
    family(row) != 0
}

/// A person's prompt (or one the app or sandbox composed for them), or another sandbox's words: where a turn starts.
pub fn starts_turn(row: &TranscriptRow) -> bool {
    from_sandbox(row)
        || row.role == Role::User && !is_arrival(row) && row.need_wake.is_none() && !is_news(row)
}

/// Short replies that continue the preceding request (turnFold.ts).
const GO_AHEADS: [&str; 31] = [
    "continue",
    "please continue",
    "continue please",
    "keep going",
    "go",
    "go on",
    "go ahead",
    "go for it",
    "carry on",
    "proceed",
    "resume",
    "next",
    "do it",
    "do that",
    "yes",
    "yes please",
    "y",
    "yep",
    "yeah",
    "ok",
    "okay",
    "k",
    "sure",
    "sounds good",
    "lgtm",
    "ship it",
    "approved",
    "+1",
    "👍",
    "yes, continue",
    "ok, continue",
];

pub fn is_request(row: &TranscriptRow) -> bool {
    if !starts_turn(row)
        || from_sandbox(row)
        || matches!(row.speaker, Some(Speaker::Sandbox { .. }))
        || row.errand.is_some()
    {
        return false;
    }
    row.attachments
        .as_ref()
        .is_some_and(|files| !files.is_empty())
        || !GO_AHEADS.contains(
            &row.text
                .trim()
                .trim_end_matches(['.', '!'])
                .to_ascii_lowercase()
                .as_str(),
        )
}

/// The notice codes that report a failure: drawn in the column as what went wrong, never counted away on a receipt.
pub const FAILURE_CODES: [&str; 12] = [
    "retrying",
    "retried",
    "outageWaiting",
    "offlineWaiting",
    "renewing",
    "renewalWithdrawn",
    "reconnect",
    "undelivered",
    "stoppedPartway",
    "kept",
    "memoryHeld",
    "failed",
];

/// The code of a sandbox notice, when it has one.
pub fn notice_code(row: &TranscriptRow) -> Option<&str> {
    row.notice_code.as_ref()?.get("code")?.as_str()
}

fn is_failure(row: &TranscriptRow) -> bool {
    notice_code(row).is_some_and(|code| FAILURE_CODES.contains(&code))
        || row
            .agent_notice
            .as_ref()
            .is_some_and(|notice| notice.level == "error")
}

/// What happened to the turn's machinery (a switch, a rebase, a land): counted on the turn's receipt, not drawn where
/// it stands. A notice another part draws whole (a need, a job, a hold), one that waits, offers a press, or reports a
/// failure stays in the column.
pub fn folds_into_receipt(row: &TranscriptRow) -> bool {
    row.role == Role::Notice
        && !row.text.trim().is_empty()
        && row.need.is_none()
        && row.background_job.is_none()
        && row.job_news.is_none()
        && row.notice_action.is_none()
        && row.notice_wait.is_none()
        && row.card().is_none()
        && !is_arrival(row)
        && !is_news(row)
        && row.need_wake.is_none()
        && !is_failure(row)
        && notice_code(row) != Some("freshStart")
}

const LAND_CODES: [&str; 5] = [
    "landed",
    "landHeld",
    "landConflict",
    "intoParent",
    "intoParentClash",
];

/// The row that carries a turn's receipt: its last row, where that is a folded notice or the agent's words; else the
/// last folded notice. `None` for a turn with nothing folded.
fn receipt_holder(rows: &[TranscriptRow], start: usize, end: usize) -> Option<usize> {
    let last_folded = (start..end)
        .rev()
        .find(|&at| folds_into_receipt(&rows[at]))?;
    let last = (start..end)
        .rev()
        .find(|&at| !jobs::told_elsewhere(rows, at))?;
    let row = &rows[last];
    let carries = row.role == Role::Assistant && row.card().is_none() && row.page.is_none()
        || stretch::only_steps(row);
    Some(if carries { last } else { last_folded })
}

/// Where the turn holding row `index` starts and ends (exclusive).
pub fn turn_of(rows: &[TranscriptRow], index: usize) -> (usize, usize) {
    let start = (0..=index.min(rows.len().saturating_sub(1)))
        .rev()
        .find(|&at| opens_turn(rows, at))
        .unwrap_or(0);
    let end = (index + 1..rows.len())
        .find(|&at| opens_turn(rows, at))
        .unwrap_or(rows.len());
    (start, end)
}

/// Row `index`'s context. `live_from` is the first row of the run still streaming, if one is.
pub fn context(
    rows: &[TranscriptRow],
    index: usize,
    open: u128,
    keys: &[u64],
    live_from: Option<usize>,
    jobs: &[AgentJob],
) -> Context {
    let mut context = Context {
        open,
        keys: keys.to_vec(),
        live: live_from.is_some_and(|from| index >= from),
        always_steps: STEPS.load(Ordering::Relaxed),
        clock_offset: CLOCK_OFFSET.load(Ordering::Relaxed),
        plain: PLAIN.load(Ordering::Relaxed),
        ..Context::default()
    };
    let Some(row) = rows.get(index) else {
        return context;
    };
    context.day = opens_day(rows, index, context.clock_offset);
    context.topic = opens_topic(rows, index);
    if marks_topic(row) && topic_start(rows, index) > 0 {
        context.lined = true;
        // What the session was told is not said in plain words, as on the web.
        if context.plain || !super::row::has_notes(row) {
            context.hidden = true;
            return context;
        }
    }
    let (start, end) = turn_of(rows, index);
    // A report or news right after another of its family is drawn in that one's block.
    let family = family(row);
    if family != 0 {
        if index > start && self::family(&rows[index - 1]) == family {
            context.hidden = true;
            return context;
        }
        context.group = rows[index + 1..end]
            .iter()
            .take_while(|next| self::family(next) == family)
            .cloned()
            .collect();
    }
    if row.todos.as_ref().is_some_and(|todos| !todos.is_empty()) {
        checklist(rows, index, start, end, &mut context);
    }
    if row.job_news.is_some() {
        context.hidden = jobs::told_elsewhere(rows, index);
        context.job = jobs::told(rows, index, jobs, true);
        return context;
    }
    let holder = receipt_holder(rows, start, end);
    if folds_into_receipt(row) && holder != Some(index) {
        context.hidden = true;
        return context;
    }
    if holder == Some(index) {
        let told = receipt(rows, start, end, &context, live_from);
        // While the turn runs, an earlier run's time alone is nothing to say yet.
        if !told.live || told.count > 0 {
            context.receipt = Some(told);
        } else if folds_into_receipt(row) {
            context.hidden = true;
            return context;
        }
    }
    context.steps = stretch::steps_of(
        rows,
        index,
        live_from,
        jobs,
        context.always_steps || context.is_open(super::row::PART_STEPS),
    );
    if matches!(context.steps, Steps::Elsewhere)
        && stretch::only_steps(row)
        && context.receipt.is_none()
    {
        context.hidden = true;
    }
    if !context.live && closes(rows, index, end) {
        context.files = super::files::files_of(rows, start, end);
    }
    context
}

/// Only the last words of the turn carry what it left.
fn closes(rows: &[TranscriptRow], index: usize, end: usize) -> bool {
    let says = |row: &TranscriptRow| row.role == Role::Assistant && !row.text.trim().is_empty();
    says(&rows[index]) && !rows[index + 1..end].iter().any(says)
}

/// A call that opened its row is stamped in the same breath as the row; one after the row's words is not.
const SAME_MOMENT_MS: i64 = 100;

/// When a row said what it says, in epoch milliseconds (rowTimes.ts `saidAtOf`): a prompt was sent, the agent's words
/// began, a card was raised. A row from before its words were stamped has them at the end of the steps that led to them.
pub fn row_time(row: &TranscriptRow) -> Option<i64> {
    if let Some(at) = row.sent_at.or(row.said_at) {
        return Some(at.0);
    }
    let opened = row.opened_at.map(|at| at.0);
    let tools = row.tools.as_deref().unwrap_or(&[]);
    let on_steps = row
        .thinking
        .as_ref()
        .is_some_and(|thought| !thought.is_empty())
        || tools
            .first()
            .and_then(|tool| tool.started_at)
            .is_some_and(|at| at.0 - opened.unwrap_or(0) < SAME_MOMENT_MS);
    let steps_end = (row.role == Role::Assistant && on_steps)
        .then(|| {
            tools
                .iter()
                .filter_map(|tool| tool.ended_at.or(tool.started_at))
                .map(|at| at.0)
                .max()
        })
        .flatten();
    steps_end.or(opened)
}

/// The day row `index` opens its turn on, counted from the epoch at the phone's offset, where the last row above it that
/// says a time was on another day, or none does: a clock alone does not say which day's `15:45` it is.
fn opens_day(rows: &[TranscriptRow], index: usize, offset_minutes: i32) -> Option<i32> {
    let row = rows.get(index).filter(|_| opens_turn(rows, index))?;
    let day = super::row::day_of(row_time(row)?, offset_minutes);
    let before = rows[..index]
        .iter()
        .rev()
        .find_map(row_time)
        .map(|at| super::row::day_of(at, offset_minutes));
    (before != Some(day)).then_some(day as i32)
}

fn snapshots(
    rows: &[TranscriptRow],
    from: usize,
    to: usize,
) -> impl Iterator<Item = (usize, &Vec<TodoItem>)> {
    (from..to).filter_map(move |at| {
        let row = &rows[at];
        let todos = row.todos.as_ref().filter(|todos| !todos.is_empty())?;
        (row.role == Role::Assistant).then_some((at, todos))
    })
}

/// Whether a snapshot moved anything since `before` (transcript.ts `changedNothing`).
fn moved(before: &[TodoItem], after: &[TodoItem]) -> bool {
    !super::checklist::changed_nothing(&super::checklist::delta(before, after))
}

/// The turn's first snapshot draws in full, and so does its last that moved anything; the rest draw what moved since
/// the one before (transcript.ts `viewsOfTurn`).
fn checklist(
    rows: &[TranscriptRow],
    index: usize,
    start: usize,
    end: usize,
    context: &mut Context,
) {
    let mut previous: Option<&Vec<TodoItem>> = None;
    let mut latest = None;
    let mut before_this = None;
    let mut unmoved = false;
    for (at, todos) in snapshots(rows, start, end) {
        let moves = previous.is_none_or(|before| moved(before, todos));
        if at == index {
            before_this = previous;
            unmoved = !moves;
        }
        if moves {
            latest = Some(at);
        }
        previous = Some(todos);
    }
    if latest == Some(index) {
        return;
    }
    context.unmoved = unmoved;
    context.previous = before_this.cloned();
}

fn receipt(
    rows: &[TranscriptRow],
    start: usize,
    end: usize,
    context: &Context,
    live_from: Option<usize>,
) -> Receipt {
    let open = context.is_open(super::row::PART_RECEIPT);
    let mut receipt = Receipt {
        live: live_from.is_some_and(|from| end > from),
        ..Receipt::default()
    };
    let mut duration = None::<f64>;
    let mut wall = None::<f64>;
    for row in &rows[start..end] {
        if let Some(ms) = row.usage.as_ref().and_then(|usage| usage.duration_ms)
            && row.role == Role::Assistant
        {
            *duration.get_or_insert(0.0) += ms;
        }
        if !folds_into_receipt(row) {
            continue;
        }
        if open {
            receipt.notices.push(row.clone());
        }
        let code = notice_code(row);
        let params = notices::params(row);
        // Where its time went is no event of it.
        if code == Some("timeSpent") {
            *wall.get_or_insert(0.0) += notices::number(params, "wallMs").unwrap_or(0) as f64;
            continue;
        }
        receipt.count += 1;
        if row
            .agent_notice
            .as_ref()
            .is_some_and(|notice| notice.level != "info")
        {
            receipt.warnings += 1;
        }
        if code == Some("stopped") {
            receipt.stopped = true;
        }
        if code == Some("contextTrim")
            && let Some(profile) = notices::text(params, "profile")
        {
            receipt.profile = Some(profile.to_owned());
        }
        if code.is_some_and(|code| LAND_CODES.contains(&code)) {
            receipt.land = Some(row.clone());
        }
    }
    receipt.duration_ms = wall.or(duration);
    receipt
}

/// The rows whose drawing reads row `index`'s turn and so may change when a row of it does: its checklists, its
/// receipt's notices, its last two rows (the one that carries the receipt, and the one that did before a row came),
/// and its reports and news.
pub fn dependents(rows: &[TranscriptRow], index: usize) -> Vec<usize> {
    if rows.is_empty() {
        return Vec::new();
    }
    let index = index.min(rows.len() - 1);
    let (start, end) = turn_of(rows, index);
    let mut found = stretch::beside(rows, index);
    // News is drawn on its job's row, wherever in the turn that is.
    if let Some(at) = jobs::drawn_at(rows, index) {
        let at = stretch::drawn_in(rows, at);
        if at != index && !found.contains(&at) {
            found.push(at);
        }
    }
    let last = (start..end)
        .rev()
        .filter(|&at| !jobs::told_elsewhere(rows, at))
        .nth(1)
        .unwrap_or(start);
    for (at, row) in rows.iter().enumerate().take(end).skip(start) {
        if at != index
            && !found.contains(&at)
            && (at >= last
                || folds_into_receipt(row)
                || family(row) != 0
                || row.todos.as_ref().is_some_and(|todos| !todos.is_empty()))
        {
            found.push(at);
        }
    }
    found
}
