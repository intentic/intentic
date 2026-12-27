//! A turn's first and last changed checklists draw in full. The others show what moved, a line for each change.
//! A press opens the whole list as it stood.

use super::layout::Context;
use super::row::{PART_CHECKLIST, folds, glyph};
use crate::render::catalog as w;
use crate::render::words::Arg;
use crate::render::{
    Builder, META, SPAN_END, SPAN_SIZE, SPAN_TONE, TONE_CONTENT, TONE_LINK, TONE_MUTED,
    TONE_SUBTLE, TONE_SUCCESS,
};
use crate::wire::transcript::{TodoItem, TodoStatus, TranscriptRow};

/// What a snapshot moved since the one before it (transcript.ts `deltaOf`), matched by subject.
#[derive(Debug, Default, PartialEq)]
pub struct Delta<'a> {
    pub finished: Vec<&'a TodoItem>,
    pub started: Vec<&'a TodoItem>,
    /// Tasks the baton moved on from without finishing them.
    pub parked: Vec<&'a TodoItem>,
    pub added: usize,
    pub dropped: usize,
    pub done_before: usize,
    pub done: usize,
    pub total: usize,
}

pub fn delta<'a>(before: &[TodoItem], after: &'a [TodoItem]) -> Delta<'a> {
    let mut delta = Delta {
        total: after.len(),
        done_before: before
            .iter()
            .filter(|item| item.status == TodoStatus::Completed)
            .count(),
        ..Delta::default()
    };
    for item in after {
        let previous = before.iter().find(|was| was.content == item.content);
        if item.status == TodoStatus::Completed {
            delta.done += 1;
        }
        if previous.is_none() {
            delta.added += 1;
        }
        if previous.is_some_and(|was| was.status == item.status) {
            continue;
        }
        match item.status {
            TodoStatus::Completed => delta.finished.push(item),
            TodoStatus::InProgress => delta.started.push(item),
            _ => {}
        }
    }
    // Every subject of `before` not in `after` went; a repeated subject counts once, as the web's map holds it.
    let mut subjects: Vec<&str> = before.iter().map(|item| item.content.as_str()).collect();
    subjects.sort_unstable();
    subjects.dedup();
    delta.dropped = subjects
        .iter()
        .filter(|subject| !after.iter().any(|item| item.content == **subject))
        .count();
    if !delta.started.is_empty() {
        delta.parked = before
            .iter()
            .filter(|was| was.status == TodoStatus::InProgress)
            .filter_map(|was| after.iter().find(|item| item.content == was.content))
            .filter(|item| item.status != TodoStatus::Completed)
            .collect();
    }
    delta
}

/// A snapshot that moved nothing, which draws no line at all (transcript.ts `changedNothing`).
pub fn changed_nothing(delta: &Delta) -> bool {
    delta.finished.is_empty() && delta.started.is_empty() && delta.added == 0 && delta.dropped == 0
}

pub fn checklist(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    let Some(todos) = row.todos.as_deref().filter(|todos| !todos.is_empty()) else {
        return;
    };
    let Some(before) = context.previous.as_deref() else {
        list(builder, todos, context.live);
        return;
    };
    let delta = delta(before, todos);
    let start = builder.utf16();
    if let Some(first) = delta.finished.first() {
        builder.icon(glyph::CHECK_CIRCLE, TONE_SUCCESS);
        builder.toned(&first.content, TONE_MUTED);
        end_moved(builder, start, start, &delta, delta.finished.len());
    }
    if let Some(first) = delta.started.first() {
        builder.line();
        let line = builder.utf16();
        let (glyph, tone) = mark(first, context.live);
        builder.icon(glyph, tone);
        builder.toned(words(first, context.live), TONE_CONTENT);
        end_moved(builder, start, line, &delta, delta.started.len());
    }
    if let Some(first) = delta.parked.first() {
        builder.line();
        let line = builder.utf16();
        builder.icon(glyph::CLOCK, TONE_SUBTLE);
        let at = builder.utf16();
        builder.say(
            &w::CHAT_CHAT_TODO_LIST_STILL_OPEN,
            &[("content", Arg::S(&first.content))],
        );
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
        end_moved(builder, start, line, &delta, delta.parked.len());
    }
    if builder.utf16() == start {
        builder.icon(glyph::LIST_CHECK, TONE_SUBTLE);
        builder.trim_space();
        end_moved(builder, start, start, &delta, 0);
    }
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    folds(builder, start, PART_CHECKLIST);
    if context.is_open(PART_CHECKLIST) {
        builder.block(false);
        list(builder, todos, context.live);
    }
}

fn end_moved(builder: &mut Builder, start: usize, line: usize, delta: &Delta, count: usize) {
    if count > 1 {
        builder.push(" ");
        builder.toned(&format!("+{}", count - 1), TONE_SUBTLE);
    }
    if line == start {
        progress(builder, delta);
    }
    builder.hung(line, 2);
}

/// Only the first line carries the counts.
fn progress(builder: &mut Builder, delta: &Delta) {
    if delta.added > 0 || delta.dropped > 0 {
        builder.push("  ");
        let at = builder.utf16();
        if delta.added > 0 {
            builder.push("+");
            builder.number(delta.added as i64);
        }
        if delta.dropped > 0 {
            if delta.added > 0 {
                builder.push(" ");
            }
            builder.push("−");
            builder.number(delta.dropped as i64);
        }
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    }
    builder.push("\t");
    let at = builder.utf16();
    if delta.done == delta.done_before {
        builder.push(&format!("{}/{}", delta.done, delta.total));
    } else {
        builder.say(
            &w::CHAT_CHAT_TODO_LIST_ADVANCE,
            &[
                ("before", Arg::N(delta.done_before as i64)),
                ("done", Arg::N(delta.done as i64)),
                ("total", Arg::N(delta.total as i64)),
            ],
        );
    }
    builder.span(at, builder.utf16(), SPAN_END, 0);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
}

/// The list in full: a row per task, its state's glyph, and three inks for three states.
fn list(builder: &mut Builder, todos: &[TodoItem], live: bool) {
    let start = builder.utf16();
    for (index, todo) in todos.iter().enumerate() {
        if index > 0 {
            builder.push("\n");
        }
        let line = builder.utf16();
        let (glyph, tone) = mark(todo, live);
        builder.icon(glyph, tone);
        let ink = match todo.status {
            TodoStatus::Completed => TONE_SUBTLE,
            TodoStatus::InProgress => TONE_CONTENT,
            _ => TONE_MUTED,
        };
        builder.toned(words(todo, live), ink);
        builder.hung(line, 2);
    }
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
}

fn mark(todo: &TodoItem, live: bool) -> (i32, i32) {
    match todo.status {
        TodoStatus::Completed => (glyph::CHECK_CIRCLE, TONE_SUCCESS),
        TodoStatus::InProgress if live => (glyph::SPINNER, TONE_LINK),
        TodoStatus::InProgress => (glyph::CIRCLE_FILL, TONE_LINK),
        _ => (glyph::CIRCLE, TONE_SUBTLE),
    }
}

/// The present tense only while the task is in hand in a run still streaming; a settled snapshot says the task.
fn words(todo: &TodoItem, live: bool) -> &str {
    match todo.active_form.as_deref() {
        Some(active) if live && todo.status == TodoStatus::InProgress && !active.is_empty() => {
            active
        }
        _ => &todo.content,
    }
}
