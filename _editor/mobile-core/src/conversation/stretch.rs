//! Consecutive rows of work share a band on their first row. Include the calls before the words they led to,
//! skipping notices that the receipt already counts.

use super::jobs::{self, Told};
use super::layout::{folds_into_receipt, starts_turn};
use super::row::{cut, glyph, has_notes, latest};
use super::steps::{delegates, key, walk};
use super::topics::opens_turn;
use crate::wire::agents::AgentJob;
use crate::wire::cards::CardStatus;
use crate::wire::transcript::{
    BackgroundJob, Role, Tool, ToolContent, ToolKind, ToolStatus, TranscriptRow,
};

#[derive(Debug, Clone, Default)]
pub enum Steps {
    #[default]
    None,
    Elsewhere,
    Here(Box<Stretch>),
}

#[derive(Debug, Clone, Default)]
pub struct Stretch {
    /// Only an open band needs a copy of the rows.
    pub rows: Vec<TranscriptRow>,
    pub tally: Tally,
    pub live: bool,
    /// The agent got past any failures and wrote an answer.
    pub led: bool,
    /// The background jobs its steps started, oldest first.
    pub jobs: Vec<Told>,
}

#[derive(Debug, Clone, Default)]
pub struct Tally {
    pub steps: i64,
    pub calls: i64,
    pub failed: i64,
    pub failing: bool,
    pub kinds: [i64; KINDS.len()],
    /// The last call, or the last job started, or the thought that followed it, while live.
    pub name: String,
    pub target: String,
    pub kind: Option<ToolKind>,
    /// It is a job.
    pub job: bool,
    /// It is said by its command.
    pub command: bool,
    /// The agent's own words for it, where it gave some.
    pub about: String,
    pub thought: String,
}

pub const KINDS: [i32; 7] = [
    glyph::USERS,
    glyph::FILE_EDIT,
    glyph::TERMINAL,
    glyph::GLOBE,
    glyph::SEARCH,
    glyph::FILE,
    glyph::COG,
];

fn kind(tool: &Tool) -> usize {
    if delegates(tool)
        || tool.nested.unwrap_or(0) > 0
        || tool.children.as_ref().is_some_and(|c| !c.is_empty())
    {
        return 0;
    }
    // A command carrying a diff changed a file, whatever its category says.
    if tool
        .content
        .iter()
        .flatten()
        .any(|c| matches!(c, ToolContent::Diff { .. }))
    {
        return 1;
    }
    if tool.category == ToolKind::Fetch || tool.name.to_ascii_lowercase().starts_with("browser ") {
        return 3;
    }
    match tool.category {
        ToolKind::Edit | ToolKind::Delete | ToolKind::Move => 1,
        ToolKind::Execute => 2,
        ToolKind::Search => 4,
        ToolKind::Read => 5,
        _ => 6,
    }
}

pub fn thought(row: &TranscriptRow) -> Option<&str> {
    row.thinking.as_deref().filter(|s| !s.trim().is_empty())
}

impl Tally {
    fn add(&mut self, row: &TranscriptRow, live: bool) {
        if let Some(thinking) = thought(row) {
            self.steps += 1;
            if live {
                self.job = false;
                self.thought = latest(thinking);
            }
        }
        if let Some(job) = &row.background_job {
            self.steps += 1;
            self.kinds[2] += 1;
            self.failing = false;
            if live {
                self.job = true;
                let named = is_named(job);
                let label = job.label.clone();
                (self.name, self.target) = if named {
                    (label.clone(), String::new())
                } else {
                    ("Bash".to_owned(), job.command.clone())
                };
                self.kind = None;
                self.command = !named;
                self.about = if named { label } else { String::new() };
                self.thought.clear();
            }
        }
        for tool in row.tools.iter().flatten() {
            self.steps += 1;
            self.calls += 1;
            self.kinds[kind(tool)] += 1;
            self.failing = tool.status == ToolStatus::Failed;
            self.failed += i64::from(self.failing);
            if live {
                self.job = false;
                self.name.clone_from(&tool.name);
                self.target = tool.target.clone().unwrap_or_default();
                self.kind = Some(tool.category.clone());
                self.command = tool.category == ToolKind::Execute && !delegates(tool);
                self.about = tool
                    .description
                    .clone()
                    .filter(|_| self.command)
                    .unwrap_or_default();
                self.thought.clear();
            }
        }
    }
}

/// Whether a job started in the background has a name of its own; one without is called by its command.
pub fn is_named(job: &BackgroundJob) -> bool {
    !job.command.starts_with(job.label.trim())
}

pub fn holds_steps(row: &TranscriptRow) -> bool {
    matches!(row.role, Role::Assistant | Role::Notice)
        && (row.background_job.is_some()
            || row.tools.as_ref().is_some_and(|tools| !tools.is_empty())
            || thought(row).is_some())
}

/// The allowed call itself is the record of its permission.
pub fn allowed_as_step(row: &TranscriptRow) -> bool {
    let Some(card) = &row.permission else {
        return false;
    };
    matches!(
        card.status,
        CardStatus::Allowed | CardStatus::Always | CardStatus::Everything
    ) && card
        .text("call")
        .is_some_and(|id| row.tools.iter().flatten().any(|tool| tool.id == id))
}

pub fn only_steps(row: &TranscriptRow) -> bool {
    if !holds_steps(row)
        || has_notes(row)
        || row.todos.as_ref().is_some_and(|v| !v.is_empty())
        || row.placed == Some(true)
        || row.page.is_some()
        || row.review.is_some()
        || row.need.is_some()
        || row.card().is_some() && !allowed_as_step(row)
    {
        return false;
    }
    // A job's notice repeats what the step says.
    if row.role == Role::Notice {
        row.background_job.is_some()
    } else {
        row.text.trim().is_empty()
    }
}

/// A row that is not drawn where it stands: counted on its turn's receipt, or told on its job's row.
fn is_aside(rows: &[TranscriptRow], index: usize) -> bool {
    folds_into_receipt(&rows[index]) || jobs::told_elsewhere(rows, index)
}

/// The first row of the stretch drawing this row's steps.
pub fn drawn_in(rows: &[TranscriptRow], index: usize) -> usize {
    if !holds_steps(&rows[index]) {
        return index;
    }
    let mut first = index;
    for at in (0..index).rev() {
        if opens_turn(rows, at + 1) {
            break;
        }
        if only_steps(&rows[at]) {
            first = at;
        } else if !is_aside(rows, at) {
            break;
        }
    }
    first
}

fn stretch_from(rows: &[TranscriptRow], index: usize) -> Vec<usize> {
    if !holds_steps(&rows[index]) || drawn_in(rows, index) != index {
        return Vec::new();
    }
    let mut found = vec![index];
    if only_steps(&rows[index]) {
        for (at, row) in rows.iter().enumerate().skip(index + 1) {
            if is_aside(rows, at) {
                continue;
            }
            if only_steps(row) {
                found.push(at);
                continue;
            }
            if !starts_turn(row) && holds_steps(row) {
                found.push(at);
            }
            break;
        }
    }
    found
}

pub fn steps_of(
    rows: &[TranscriptRow],
    index: usize,
    live_from: Option<usize>,
    jobs: &[AgentJob],
    open: bool,
) -> Steps {
    if !holds_steps(&rows[index]) {
        return Steps::None;
    }
    let members = stretch_from(rows, index);
    let Some(&last) = members.last() else {
        return Steps::Elsewhere;
    };
    // A message sent from this phone waits below the run without a run of its own.
    let live = live_from.is_some_and(|from| last >= from)
        && (last + 1..rows.len())
            .find(|&at| !is_aside(rows, at))
            .is_none_or(|at| starts_turn(&rows[at]) && rows[at].run.is_none());
    let mut stretch = Stretch {
        live,
        led: rows[last].role == Role::Assistant && !rows[last].text.trim().is_empty(),
        ..Stretch::default()
    };
    for at in members {
        stretch.tally.add(&rows[at], live);
        if let Some(told) = jobs::told(rows, at, jobs, open) {
            stretch.tally.failing = told.failed();
            stretch.tally.failed += i64::from(told.failed());
            stretch.jobs.push(told);
        }
        if open {
            stretch.rows.push(rows[at].clone());
        }
    }
    Steps::Here(Box::new(stretch))
}

/// A change can join or split the stretches on either side. Redraw their first rows too.
pub fn beside(rows: &[TranscriptRow], index: usize) -> Vec<usize> {
    let mut found = Vec::new();
    if rows.is_empty() {
        return found;
    }
    let index = index.min(rows.len() - 1);
    let mut from = index.saturating_sub(1);
    while from > 0 && is_aside(rows, from) {
        from -= 1;
    }
    let mut to = (index + 1).min(rows.len() - 1);
    while to + 1 < rows.len() && is_aside(rows, to) {
        to += 1;
    }
    for at in from..=to {
        if !holds_steps(&rows[at]) {
            continue;
        }
        for one in [drawn_in(rows, at), at] {
            if one != index && !found.contains(&one) {
                found.push(one);
            }
        }
    }
    found
}

/// Follow the same order as the open list, including calls inside folded groups.
pub fn key_in(rows: &[TranscriptRow], index: usize, n: u32) -> Option<u64> {
    let mut at = 0;
    if rows[index].job_news.is_some() {
        return jobs::key_at(rows, index, n, &mut at);
    }
    for member in stretch_from(rows, index) {
        let row = &rows[member];
        if let Some(thinking) = thought(row) {
            if at == n {
                return Some(thought_key(thinking));
            }
            at += 1;
        }
        if let Some(found) = jobs::key_at(rows, member, n, &mut at) {
            return Some(found);
        }
        if let Some(found) = walk(row.tools.as_deref().unwrap_or_default(), n, &mut at) {
            return Some(found);
        }
    }
    None
}

/// A thought has no id, so use its first words.
pub fn thought_key(thinking: &str) -> u64 {
    key(&cut(thinking.trim(), 48), true)
}
