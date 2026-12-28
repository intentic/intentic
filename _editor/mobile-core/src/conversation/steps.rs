//! A stretch of work folds under one line. Each step opens to its thought, command, output, diff or nested calls.
//! Consecutive calls of one tool on one target fold into one line ("Read ×3").

use super::layout::Context;
use super::row::{
    HANG, PART_STEPS, PART_TOOLS, clock, cut, elapsed, folds, glyph, latest, mono, more, opener,
    thinking_whole,
};
use super::stretch::{self, KINDS, Steps, Stretch, Tally, is_named, thought_key};
use super::tool_words::plain_words;
use crate::render::catalog as w;
use crate::render::words::Arg;
use crate::render::{
    ACT_FOLD, ACT_STEPS, ACT_TARGET, Builder, META, SPAN_DIFF, SPAN_END, SPAN_INDENT, SPAN_OUTPUT,
    SPAN_PRESS, SPAN_SIZE, SPAN_THINKING, SPAN_TONE, TONE_ACCENT, TONE_DANGER, TONE_MUTED,
    TONE_SUBTLE, press,
};
use crate::wire::transcript::{BackgroundJob, Tool, ToolContent, ToolKind, ToolStatus};

const NOW_CHARS: usize = 48;
const THOUGHT_CHARS: usize = 84;
const KINDS_SAID: usize = 3;
const NEST: i32 = 16;
/// How deep a delegation's nested calls are drawn before they are counted instead.
const TOOL_DEPTH: usize = 2;
/// A run of this many calls of one tool on one target folds into one row (toolGrouping.ts).
const GROUP: usize = 3;
const TARGET_CHARS: usize = 56;
const COMMAND_CHARS: usize = 64;
/// Output past this many characters is cut, as the web caps a card's text (toolPresentation.ts `TEXT_CAP`).
const TEXT_CAP: usize = 4000;
const OUTPUT_LINES: usize = 40;
const FILE_ROWS: usize = 50;
/// How many lines are drawn either side of a change in a diff; the rest are left out.
const AROUND: usize = 2;

pub fn steps(builder: &mut Builder, context: &Context) {
    let Steps::Here(stretch) = &context.steps else {
        return;
    };
    builder.block(false);
    let open = context.always_steps || context.is_open(PART_STEPS);
    if !context.always_steps {
        band(builder, stretch, open, context.plain);
    }
    if !open {
        return;
    }
    let mut index = 0;
    for row in &stretch.rows {
        if let Some(thinking) = stretch::thought(row) {
            thought(
                builder,
                thinking,
                context.toggled(thought_key(thinking)),
                &mut index,
            );
        }
        if let Some(started) = &row.background_job {
            job(builder, started, context, &mut index);
        }
        rows(
            builder,
            row.tools.as_deref().unwrap_or_default(),
            context,
            0,
            &mut index,
        );
    }
    builder.line();
    switch(builder, !context.always_steps);
}

/// Leave a whole second line for what the agent is doing now.
fn band(builder: &mut Builder, stretch: &Stretch, open: bool, plain: bool) {
    let t = &stretch.tally;
    let start = builder.utf16();
    opener(builder, open);
    if stretch.live {
        builder.icon(glyph::SPINNER, TONE_ACCENT);
    }
    let label = builder.utf16();
    let thoughts = t.calls == 0 && t.kinds[2] == 0;
    if thoughts {
        builder.say(&w::CHAT_CHAT_TURN_ASIDES_THINKING, &[]);
    } else {
        builder.count(&w::CHAT_CHAT_TURN_ASIDES_STEPS, t.steps, &[]);
    }
    builder.span(label, builder.utf16(), SPAN_TONE, TONE_MUTED);
    if t.failed > 0 {
        builder.toned(" · ", TONE_SUBTLE);
        let at = builder.utf16();
        builder.say(
            &w::CHAT_CHAT_JOB_ROW_FAILURES,
            &[("count", Arg::N(t.failed))],
        );
        let stopped = t.failing && !stretch.live && !stretch.led;
        builder.span(
            at,
            builder.utf16(),
            SPAN_TONE,
            if stopped { TONE_DANGER } else { TONE_SUBTLE },
        );
    }
    if !thoughts {
        kinds(builder, t);
    }
    if stretch.live && !open {
        doing(builder, t, plain);
    }
    folds(builder, start, PART_STEPS);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
}

fn kinds(builder: &mut Builder, tally: &Tally) {
    let several = tally
        .kinds
        .iter()
        .any(|&count| count > 0 && count < tally.steps);
    builder.push("\t");
    let end = builder.utf16();
    for (i, (icon, count)) in KINDS
        .into_iter()
        .zip(tally.kinds)
        .filter(|(_, count)| *count > 0)
        .take(KINDS_SAID)
        .enumerate()
    {
        if i > 0 {
            builder.push("  ");
        }
        builder.icon(icon, TONE_SUBTLE);
        if several {
            builder.number(count);
        } else {
            builder.trim_space();
        }
    }
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
}

fn doing(builder: &mut Builder, t: &Tally, plain: bool) {
    if t.thought.is_empty() && t.name.is_empty() {
        return;
    }
    builder.push("\n");
    let at = builder.utf16();
    if !t.thought.is_empty() {
        builder.styled(&cut(&t.thought, NOW_CHARS), SPAN_THINKING, 0);
    } else if plain {
        let words = if t.about.is_empty() {
            plain_words(&t.name, Some(&t.target), t.kind.as_ref(), true)
        } else {
            t.about.clone()
        };
        builder.push(&cut(&words, NOW_CHARS));
    } else if t.command {
        mono(builder, &cut(command_line(&t.target), NOW_CHARS));
    } else {
        builder.push(&cut(&t.name, NOW_CHARS));
        if !t.target.is_empty() {
            builder.push("  ");
            let room = NOW_CHARS.saturating_sub(t.name.chars().take(NOW_CHARS).count());
            mono(builder, &cut(t.target.lines().next().unwrap_or(""), room));
        }
    }
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(at, builder.utf16(), SPAN_INDENT, HANG);
}

/// The one press that keeps every run's steps shown in every chat, or folds them all again.
fn switch(builder: &mut Builder, show: bool) {
    let start = builder.utf16();
    if show {
        builder.say(&w::CHAT_CHAT_TURN_ASIDES_ALWAYS_SHOW_STEPS, &[]);
    } else {
        builder.icon(glyph::CHEVRON_UP, TONE_SUBTLE);
        builder.say(&w::CHAT_CHAT_TURN_ASIDES_FOLD_STEPS, &[]);
    }
    builder.span(start, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.span(
        start,
        builder.utf16(),
        SPAN_PRESS,
        press(ACT_STEPS, i32::from(show)),
    );
}

fn thought(builder: &mut Builder, thinking: &str, open: bool, index: &mut u32) {
    let part = PART_TOOLS + *index;
    *index += 1;
    builder.line();
    let start = builder.utf16();
    builder.icon(glyph::SPARKLES, TONE_SUBTLE);
    if open {
        builder.styled_say(&w::CHAT_CHAT_TURN_ASIDES_THINKING, TONE_MUTED);
    } else {
        builder.styled(&cut(&latest(thinking), THOUGHT_CHARS), SPAN_THINKING, 0);
    }
    close_line(builder, start, 0, Some(part));
    if open {
        thinking_whole(builder, thinking, HANG);
        builder.push("\n");
    }
}

/// A background job opens to its command. The dock shows its live state.
fn job(builder: &mut Builder, job: &BackgroundJob, context: &Context, index: &mut u32) {
    let part = PART_TOOLS + *index;
    *index += 1;
    builder.line();
    let start = builder.utf16();
    builder.icon(glyph::TERMINAL, TONE_SUBTLE);
    let at = builder.utf16();
    if is_named(job) {
        builder.push(&cut(
            job.label.trim().lines().next().unwrap_or(""),
            COMMAND_CHARS,
        ));
    } else if context.plain {
        builder.push(&plain_words("Bash", Some(&job.command), None, false));
    } else {
        mono(builder, &cut(command_line(&job.label), COMMAND_CHARS));
    }
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
    builder.push("\t");
    let end = builder.utf16();
    clock(builder, job.started_at.0, context.clock_offset);
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    close_line(builder, start, 0, Some(part));
    if context.toggled(key(&job.id, true)) {
        let at = builder.utf16();
        builder.toned("$ ", TONE_SUBTLE);
        builder.push(job.command.trim());
        builder.span(at, builder.utf16(), SPAN_OUTPUT, 0);
        builder.span(at, builder.utf16(), SPAN_INDENT, HANG);
        builder.push("\n");
    }
}

/// Skip the folder most commands go to first, when another command follows.
pub fn command_line(command: &str) -> &str {
    let whole = command.trim();
    let first = whole.lines().next().unwrap_or("");
    let Some(dir) = whole.strip_prefix("cd ") else {
        return first;
    };
    let Some(end) = dir.find([' ', ';', '&', '\n']) else {
        return first;
    };
    let rest = dir[end..].trim();
    rest.strip_prefix("&&")
        .or_else(|| rest.strip_prefix(';'))
        .or_else(|| dir[end..].starts_with('\n').then_some(rest))
        .and_then(|what| what.trim().lines().next())
        .unwrap_or(first)
}

fn running(tool: &Tool) -> bool {
    matches!(tool.status, ToolStatus::Pending | ToolStatus::InProgress)
}

/// One run of calls, consecutive calls of one tool on one target grouped.
fn rows(builder: &mut Builder, tools: &[Tool], context: &Context, depth: usize, index: &mut u32) {
    let mut at = 0;
    while at < tools.len() {
        let key = group_key(&tools[at]);
        let run = tools[at..]
            .iter()
            .take_while(|tool| group_key(tool) == key)
            .count();
        if tools.len() >= GROUP && run >= GROUP {
            group(builder, &tools[at..at + run], context, depth, index);
        } else {
            for tool in &tools[at..at + run] {
                self::tool(builder, tool, context, depth, index);
            }
        }
        at += run;
    }
}

fn group_key(tool: &Tool) -> (bool, &str, &str) {
    let delegates = delegates(tool);
    (
        delegates,
        if delegates { "" } else { tool.name.as_str() },
        tool.target.as_deref().unwrap_or(""),
    )
}

/// The key a press on a call (or a group of them) toggles by, kept across the row's changes: its id, hashed.
pub fn key(id: &str, group: bool) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in id.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    if group { !hash } else { hash }
}

/// Number every call, even when its group is closed.
pub fn walk(tools: &[Tool], n: u32, index: &mut u32) -> Option<u64> {
    let mut at = 0;
    while at < tools.len() {
        let key = group_key(&tools[at]);
        let run = tools[at..]
            .iter()
            .take_while(|tool| group_key(tool) == key)
            .count();
        let grouped = tools.len() >= GROUP && run >= GROUP;
        if grouped {
            if *index == n {
                return Some(self::key(&tools[at].id, true));
            }
            *index += 1;
        }
        for tool in &tools[at..at + run] {
            if *index == n {
                return Some(self::key(&tool.id, false));
            }
            *index += 1;
            if let Some(found) = walk(tool.children.as_deref().unwrap_or_default(), n, index) {
                return Some(found);
            }
        }
        at += run;
    }
    None
}

fn counted(tools: &[Tool], index: &mut u32) {
    let mut ignored = *index;
    let _ = walk(tools, u32::MAX, &mut ignored);
    *index = ignored;
}

fn group(builder: &mut Builder, tools: &[Tool], context: &Context, depth: usize, index: &mut u32) {
    let first = &tools[0];
    let part = PART_TOOLS + *index;
    *index += 1;
    let open = context.toggled(key(&first.id, true));
    let start = line_start(builder, depth);
    let failed = tools.iter().any(|tool| tool.status == ToolStatus::Failed);
    builder.icon(icon(first), if failed { TONE_DANGER } else { TONE_SUBTLE });
    let name = builder.utf16();
    builder.push(&name_of(first, context.plain));
    builder.span(
        name,
        builder.utf16(),
        SPAN_TONE,
        if failed { TONE_DANGER } else { TONE_MUTED },
    );
    let unsaid = context.plain && first.category == ToolKind::Execute;
    if let Some(target) = first
        .target
        .as_deref()
        .filter(|target| !target.is_empty() && !unsaid)
    {
        builder.push("  ");
        let at = builder.utf16();
        mono(builder, &cut(target, TARGET_CHARS));
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
    }
    builder.push("\t");
    let end = builder.utf16();
    if let Some(diff) = diff_summary(tools) {
        builder.push(&diff);
        builder.push(" ");
    }
    builder.push("×");
    builder.number(tools.len() as i64);
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    close_line(builder, start, depth, Some(part));
    if open {
        for tool in tools {
            self::tool(builder, tool, context, depth + 1, index);
        }
    } else {
        for tool in tools {
            *index += 1;
            counted(tool.children.as_deref().unwrap_or_default(), index);
        }
    }
}

/// Starts a call's line at `depth`.
fn line_start(builder: &mut Builder, _depth: usize) -> usize {
    builder.line();
    builder.utf16()
}

/// Ends a call's line: the meta tier, its indent, and the press that opens it.
fn close_line(builder: &mut Builder, start: usize, depth: usize, part: Option<u32>) {
    let end = builder.utf16();
    builder.hung(start, 2);
    builder.span(start, end, SPAN_SIZE, META);
    builder.span(start, end, SPAN_INDENT, NEST * depth as i32);
    if let Some(part) = part {
        builder.span(start, end, SPAN_PRESS, press(ACT_FOLD, part as i32));
    }
    builder.push("\n");
}

/// Whether a call started a subagent, whichever door it came through (toolPresentation.ts `delegates`).
pub fn delegates(tool: &Tool) -> bool {
    tool.subagent.is_some()
        || matches!(tool.name.to_ascii_lowercase().as_str(), "agent" | "task")
        || tool.name == "mcp__subagents__spawn"
        || tool.name == "mcp__custom-user-tools__spawn"
}

/// The glyph a call wears: its presenter's, else its kind's (toolPresentation.ts `iconOf`).
fn icon(tool: &Tool) -> i32 {
    if delegates(tool) {
        return glyph::USERS;
    }
    let lower = tool.name.to_ascii_lowercase();
    match lower.as_str() {
        "show page" | "ask on a page" | "webfetch" => return glyph::GLOBE,
        "websearch" => return glyph::SEARCH,
        "askuserquestion" => return glyph::QUESTION_CIRCLE,
        _ if lower.starts_with("browser ") => return glyph::GLOBE,
        _ => {}
    }
    match tool.category {
        ToolKind::Read => glyph::FILE,
        ToolKind::Edit => glyph::FILE_EDIT,
        ToolKind::Delete => glyph::TRASH,
        ToolKind::Move => glyph::FORWARD,
        ToolKind::Search => glyph::SEARCH,
        ToolKind::Execute => glyph::TERMINAL,
        ToolKind::Think => glyph::SPARKLES,
        ToolKind::Fetch => glyph::GLOBE,
        _ => glyph::COG,
    }
}

/// A call's name as its reader reads it: a developer an MCP wire id as words (`Subagents · wait`) and a subagent as one,
/// a reader of plain words the act itself.
fn name_of(tool: &Tool, plain: bool) -> String {
    if delegates(tool) {
        let word = if plain {
            &w::CHAT_TOOL_WORDS_HELPER_NAME
        } else {
            &w::SHARED_SUBAGENT
        };
        return crate::render::words::said(word, None, &[]);
    }
    if plain {
        return plain_words(
            &tool.name,
            tool.target.as_deref(),
            Some(&tool.category),
            false,
        );
    }
    if let Some(rest) = tool.name.strip_prefix("mcp__")
        && let Some((server, name)) = rest.split_once("__")
        && !server.is_empty()
        && !name.is_empty()
    {
        let spoken = |part: &str| part.replace(['_', '-'], " ").trim().to_owned();
        let server = spoken(server);
        let mut chars = server.chars();
        let first = chars
            .next()
            .map(|c| c.to_uppercase().collect::<String>())
            .unwrap_or_default();
        return format!("{first}{} · {}", chars.as_str(), spoken(name));
    }
    tool.name.clone()
}

/// A call's text output, joined.
fn text_of(tool: &Tool) -> String {
    let mut text = String::new();
    for content in tool.content.iter().flatten() {
        if let ToolContent::Text { text: piece } = content {
            text.push_str(piece);
        }
    }
    text
}

fn lines_with_words(text: &str) -> i64 {
    text.lines().filter(|line| !line.trim().is_empty()).count() as i64
}

/// The phrase a call's row ends on (toolPresentation.ts `summaryOf`).
fn summary(builder: &mut Builder, tool: &Tool, text: &str, live: bool) -> bool {
    if running(tool) && !live {
        builder.say(&w::CHAT_CHAT_TOOL_CARD_INTERRUPTED, &[]);
        return true;
    }
    if tool.status == ToolStatus::Failed {
        match tool.exit_code {
            Some(code) => builder.say(&w::CHAT_TOOL_PRESENTATION_EXIT, &[("code", Arg::N(code))]),
            None => builder.say(&w::CHAT_TOOL_PRESENTATION_FAILED, &[]),
        }
        return true;
    }
    let lower = tool.name.to_ascii_lowercase();
    match lower.as_str() {
        "read" if !text.is_empty() => {
            builder.count(
                &w::CHAT_TOOL_PRESENTATION_LINES,
                lines_with_words(text),
                &[],
            );
            true
        }
        "grep" | "glob" if text.trim().is_empty() && !running(tool) => {
            builder.say(&w::CHAT_TOOL_PRESENTATION_NO_MATCHES, &[]);
            true
        }
        "grep" if !running(tool) => {
            builder.count(
                &w::CHAT_TOOL_PRESENTATION_MATCHES,
                lines_with_words(text),
                &[],
            );
            true
        }
        "glob" if !running(tool) => {
            builder.count(
                &w::CHAT_TOOL_PRESENTATION_FILES,
                lines_with_words(text),
                &[],
            );
            true
        }
        "browser snapshot" if !text.is_empty() => {
            builder.count(
                &w::CHAT_TOOL_PRESENTATION_LINES,
                lines_with_words(text),
                &[],
            );
            true
        }
        _ => match diff_summary(std::slice::from_ref(tool)) {
            Some(diff) => {
                builder.push(&diff);
                true
            }
            None => false,
        },
    }
}

/// `+12 −3` across the calls' diffs; none when they carry none.
fn diff_summary(tools: &[Tool]) -> Option<String> {
    let mut stat = None::<(usize, usize)>;
    for tool in tools {
        for content in tool.content.iter().flatten() {
            if let ToolContent::Diff {
                old_text, new_text, ..
            } = content
            {
                let (added, removed) = diff_lines(old_text.as_deref().unwrap_or(""), new_text)
                    .iter()
                    .fold((0, 0), |(added, removed), (kind, _)| match kind {
                        Line::Added => (added + 1, removed),
                        Line::Removed => (added, removed + 1),
                        Line::Same => (added, removed),
                    });
                let held = stat.get_or_insert((0, 0));
                held.0 += added;
                held.1 += removed;
            }
        }
    }
    stat.map(|(added, removed)| format!("+{added} −{removed}"))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Line {
    Same,
    Added,
    Removed,
}

/// A line diff of two texts: the common head and tail kept as they are, the middle by longest common subsequence where
/// it is small enough to afford, else as all of one removed and all of the other added.
pub fn diff_lines<'a>(old: &'a str, new: &'a str) -> Vec<(Line, &'a str)> {
    let old: Vec<&str> = if old.is_empty() {
        Vec::new()
    } else {
        old.lines().collect()
    };
    let new: Vec<&str> = new.lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..]
        .iter()
        .rev()
        .zip(new[head..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let (a, b) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    let mut lines: Vec<(Line, &str)> = old[..head].iter().map(|line| (Line::Same, *line)).collect();
    if a.len() * b.len() <= 40_000 {
        // Lengths of the longest common subsequence of each pair of suffixes.
        let mut table = vec![0u16; (a.len() + 1) * (b.len() + 1)];
        let width = b.len() + 1;
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                table[i * width + j] = if a[i] == b[j] {
                    table[(i + 1) * width + j + 1] + 1
                } else {
                    table[(i + 1) * width + j].max(table[i * width + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < a.len() || j < b.len() {
            if i < a.len() && j < b.len() && a[i] == b[j] {
                lines.push((Line::Same, a[i]));
                i += 1;
                j += 1;
            } else if i < a.len()
                && (j == b.len() || table[(i + 1) * width + j] >= table[i * width + j + 1])
            {
                // What went before what came, as a diff reads.
                lines.push((Line::Removed, a[i]));
                i += 1;
            } else {
                lines.push((Line::Added, b[j]));
                j += 1;
            }
        }
    } else {
        lines.extend(a.iter().map(|line| (Line::Removed, *line)));
        lines.extend(b.iter().map(|line| (Line::Added, *line)));
    }
    lines.extend(
        old[old.len() - tail..]
            .iter()
            .map(|line| (Line::Same, *line)),
    );
    lines
}

/// One call's row, and under it, when open, what it produced.
fn tool(builder: &mut Builder, tool: &Tool, context: &Context, depth: usize, index: &mut u32) {
    let part = PART_TOOLS + *index;
    *index += 1;
    let text = text_of(tool);
    let failed = tool.status == ToolStatus::Failed;
    let children = tool.children.as_deref().unwrap_or_default();
    let has_diff = tool.content.iter().flatten().any(|content| {
        matches!(
            content,
            ToolContent::Diff { .. } | ToolContent::Image { .. }
        )
    });
    let execute = tool.category == ToolKind::Execute && !delegates(tool);
    let command = tool
        .target
        .as_deref()
        .filter(|target| execute && !target.is_empty());
    let subagent = tool.subagent.as_ref();
    let has_content = !text.trim().is_empty()
        || has_diff
        || command.is_some()
        || !children.is_empty()
        || tool.nested.unwrap_or(0) > 0
        || tool
            .thinking
            .as_deref()
            .is_some_and(|thinking| !thinking.is_empty())
        || subagent.is_some_and(|subagent| subagent.summary.is_some())
        || tool.input.is_some();
    // Open while it runs or once it failed; a press turns that over and keeps it.
    let default_open = running(tool) || failed;
    let open = has_content && (default_open != context.toggled(key(&tool.id, false)));
    let start = line_start(builder, depth);
    let (status, tone) = if running(tool) && context.steps_live() {
        (glyph::SPINNER, TONE_ACCENT)
    } else if running(tool) {
        (glyph::CLOCK, TONE_SUBTLE)
    } else {
        (icon(tool), if failed { TONE_DANGER } else { TONE_SUBTLE })
    };
    builder.icon(status, tone);
    let ink = if failed { TONE_DANGER } else { TONE_MUTED };
    if execute && context.plain {
        // What the agent said it is for, else the act: its command line is under the press.
        let about = tool.description.as_deref().unwrap_or("").trim();
        let at = builder.utf16();
        match about.lines().next() {
            Some(about) => builder.push(&cut(about, COMMAND_CHARS)),
            None => builder.push(&name_of(tool, true)),
        }
        builder.span(at, builder.utf16(), SPAN_TONE, ink);
    } else if let Some(command) = command {
        // A command's row is its command line, the name said nothing more (ChatToolCard's `commandLine`).
        let at = builder.utf16();
        mono(builder, &cut(command_line(command), COMMAND_CHARS));
        builder.span(at, builder.utf16(), SPAN_TONE, ink);
    } else {
        let at = builder.utf16();
        builder.push(&name_of(tool, context.plain));
        builder.span(at, builder.utf16(), SPAN_TONE, ink);
        if let Some(subagent) = subagent {
            let about: Vec<&str> = [
                subagent.kind.as_str(),
                subagent.description.as_deref().unwrap_or(""),
            ]
            .into_iter()
            .filter(|part| !part.is_empty() && *part != "subagent" && *part != "spawned")
            .collect();
            if !about.is_empty() {
                builder.push("  ");
                builder.toned(&cut(&about.join(" · "), TARGET_CHARS), TONE_MUTED);
            }
        } else if let Some(target) = tool.target.as_deref().filter(|target| !target.is_empty()) {
            builder.push("  ");
            let at = builder.utf16();
            mono(builder, &cut(target, TARGET_CHARS));
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
            // Where the call acted, when it names a file: a press opens it.
            if let Some(location) = tool
                .locations
                .as_ref()
                .and_then(|locations| locations.first())
            {
                let line = location
                    .line
                    .map_or(String::new(), |line| format!(":{}", line as i64));
                let target = builder.target(format!("file:{}{line}", location.path));
                builder.span(at, builder.utf16(), SPAN_PRESS, press(ACT_TARGET, target));
            }
        }
    }
    // A subagent still working says what it does now and what it spent.
    let live_subagent = subagent.filter(|subagent| {
        context.steps_live()
            && matches!(subagent.status.as_str(), "running" | "pending" | "blocked")
    });
    if let Some(subagent) = live_subagent {
        if subagent.background == Some(true) {
            builder.push("  ");
            builder.toned(
                &crate::render::words::said(&w::CHAT_CHAT_TOOL_CARD_BACKGROUND, None, &[]),
                TONE_SUBTLE,
            );
        }
        if subagent.status == "blocked" {
            builder.push("  ");
            builder.toned(
                &crate::render::words::said(&w::CHAT_CHAT_TOOL_CARD_NEEDS_INPUT, None, &[]),
                crate::render::TONE_WARNING,
            );
        }
    }
    builder.push("\t");
    let end = builder.utf16();
    let mut said = false;
    if let Some(subagent) = live_subagent {
        if let Some(uses) = subagent.tool_uses.filter(|uses| *uses > 0.0) {
            builder.count(&w::CHAT_CHAT_TOOL_CARD_TOOL_USES, uses as i64, &[]);
            said = true;
        }
        if let Some(tokens) = subagent.tokens.filter(|tokens| *tokens > 0.0) {
            if said {
                builder.push(" · ");
            }
            builder.say(
                &w::CHAT_CHAT_TOOL_CARD_KILO_TOKENS,
                &[("count", Arg::N((tokens / 1000.0).round() as i64))],
            );
            said = true;
        }
    } else {
        said = summary(builder, tool, &text, context.steps_live());
    }
    if let (Some(started), Some(ended)) = (tool.started_at, tool.ended_at)
        && let took = ended.0.saturating_sub(started.0)
        && took >= 1000
    {
        if said {
            builder.push(" · ");
        }
        elapsed(builder, took as f64 / 1000.0);
        said = true;
    }
    if said {
        builder.span(end, builder.utf16(), SPAN_END, 0);
        builder.span(
            end,
            builder.utf16(),
            SPAN_TONE,
            if failed { TONE_DANGER } else { TONE_SUBTLE },
        );
    } else {
        // No phrase: the tab would push nothing.
        builder.trim_tab();
    }
    // The subagent's own conversation, for one the sandbox spawned: a press opens it.
    if let Some(id) = subagent
        .filter(|subagent| subagent.kind == "spawned")
        .and_then(|subagent| subagent.id.as_deref())
    {
        builder.push("  ");
        let at = builder.utf16();
        builder.icon(glyph::ARROW_UP_RIGHT, TONE_SUBTLE);
        builder.say(&w::CHAT_CHAT_TOOL_CARD_OPEN_ITS_CONVERSATION, &[]);
        let target = builder.target(format!("agent:{id}"));
        builder.span(at, builder.utf16(), SPAN_PRESS, press(ACT_TARGET, target));
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    }
    close_line(builder, start, depth, has_content.then_some(part));
    if !open {
        counted(children, index);
        return;
    }
    let hang = HANG + NEST * depth as i32;
    if let Some(subagent) = subagent
        && let Some(summary) = subagent
            .summary
            .as_deref()
            .filter(|summary| !summary.trim().is_empty())
    {
        let at = builder.utf16();
        builder.toned(
            summary.trim(),
            if subagent.error.is_some() {
                TONE_DANGER
            } else {
                TONE_MUTED
            },
        );
        builder.span(at, builder.utf16(), SPAN_SIZE, META);
        builder.span(at, builder.utf16(), SPAN_INDENT, hang);
        builder.push("\n");
    }
    if let Some(thinking) = tool
        .thinking
        .as_deref()
        .filter(|thinking| !thinking.trim().is_empty())
    {
        thinking_whole(builder, thinking, hang);
        builder.push("\n");
    }
    if !children.is_empty() {
        if depth + 1 < TOOL_DEPTH {
            rows(builder, children, context, depth + 1, index);
        } else {
            counted(children, index);
            hidden(
                builder,
                (children.len() as u64).saturating_add(tool.nested.unwrap_or(0)),
                hang,
            );
        }
    } else if let Some(nested) = tool.nested.filter(|nested| *nested > 0) {
        hidden(builder, nested, hang);
    }
    output(builder, tool, &text, command, hang);
}

/// A delegation's calls past the depth drawn, counted.
fn hidden(builder: &mut Builder, count: u64, hang: i32) {
    builder.line();
    let at = builder.utf16();
    more(builder, count);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(at, builder.utf16(), SPAN_SIZE, META);
    builder.span(at, builder.utf16(), SPAN_INDENT, hang);
    builder.push("\n");
}

/// What a call produced: its diffs, its pictures, its command and output, or what it was given.
fn output(builder: &mut Builder, tool: &Tool, text: &str, command: Option<&str>, hang: i32) {
    let target = tool.target.as_deref().unwrap_or("");
    let diffs: Vec<&ToolContent> = tool
        .content
        .iter()
        .flatten()
        .filter(|content| matches!(content, ToolContent::Diff { .. }))
        .collect();
    for content in &diffs {
        let ToolContent::Diff {
            path,
            old_text,
            new_text,
            truncated,
        } = content
        else {
            continue;
        };
        builder.line();
        // The row already names a lone diff's file.
        if diffs.len() > 1 || !(path.ends_with(target) || target.ends_with(path.as_str())) {
            let at = builder.utf16();
            mono(builder, path);
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
            builder.span(at, builder.utf16(), SPAN_SIZE, META);
            builder.span(at, builder.utf16(), SPAN_INDENT, hang);
            builder.push("\n");
        }
        let lines = diff_lines(old_text.as_deref().unwrap_or(""), new_text);
        let start = builder.utf16();
        let mut shown = 0;
        let mut changed = lines
            .iter()
            .enumerate()
            .filter(|(_, (kind, _))| *kind != Line::Same)
            .map(|(at, _)| at)
            .peekable();
        // The line after the last one near a change already passed.
        let mut near = 0;
        for (at, (kind, line)) in lines.iter().enumerate() {
            if changed.next_if_eq(&at).is_some() {
                near = at + AROUND + 1;
            }
            if at >= near && changed.peek().is_none_or(|next| next - at > AROUND) {
                continue;
            }
            if shown == OUTPUT_LINES * 2 {
                break;
            }
            builder.line();
            let from = builder.utf16();
            builder.push(match kind {
                Line::Added => "+ ",
                Line::Removed => "- ",
                Line::Same => "  ",
            });
            builder.push(line);
            match kind {
                Line::Added => builder.span(from, builder.utf16(), SPAN_DIFF, 1),
                Line::Removed => builder.span(from, builder.utf16(), SPAN_DIFF, 2),
                Line::Same => builder.span(from, builder.utf16(), SPAN_TONE, TONE_MUTED),
            }
            shown += 1;
        }
        if *truncated == Some(true) {
            builder.line();
            builder.toned("…", TONE_SUBTLE);
        }
        block(builder, start, hang);
    }
    for content in tool.content.iter().flatten() {
        if let ToolContent::Image { path } = content {
            builder.line();
            let at = builder.utf16();
            builder.icon(glyph::IMAGE, TONE_SUBTLE);
            mono(builder, path.rsplit('/').next().unwrap_or(path));
            let target = builder.target(format!("file:{path}"));
            builder.span(at, builder.utf16(), SPAN_PRESS, press(ACT_TARGET, target));
            builder.span(at, builder.utf16(), SPAN_SIZE, META);
            builder.span(at, builder.utf16(), SPAN_INDENT, hang);
            builder.push("\n");
        }
    }
    let lower = tool.name.to_ascii_lowercase();
    if let Some(command) = command {
        builder.line();
        let start = builder.utf16();
        builder.toned("$ ", TONE_SUBTLE);
        builder.push(command);
        if !text.trim().is_empty() {
            builder.push("\n\n");
            capped(builder, text);
        }
        block(builder, start, hang);
    } else if (lower == "grep" || lower == "glob") && files(builder, text, hang) {
    } else if !text.trim().is_empty() {
        builder.line();
        let start = builder.utf16();
        if lower == "read" {
            capped(builder, &unnumbered(text));
        } else {
            capped(builder, text);
        }
        block(builder, start, hang);
    } else if let Some(input) = tool
        .input
        .as_deref()
        .filter(|input| !input.trim().is_empty())
    {
        builder.line();
        let start = builder.utf16();
        capped(builder, input);
        block(builder, start, hang);
    }
}

/// Lines of output, cut past the web's cap and past a screenful.
fn capped(builder: &mut Builder, text: &str) {
    let text = text.trim_end();
    let total = text.lines().count();
    let mut written = 0;
    for (at, line) in text.lines().enumerate() {
        if at == OUTPUT_LINES || written > TEXT_CAP {
            builder.push("\n");
            let from = builder.utf16();
            more(builder, (total - at) as u64);
            builder.span(from, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
            return;
        }
        if at > 0 {
            builder.push("\n");
        }
        builder.push(line);
        written += line.len();
    }
}

/// A read's lines without the `cat -n` numbers its tool printed them with.
fn unnumbered(text: &str) -> String {
    text.lines()
        .map(|line| {
            let trimmed = line.trim_start();
            let digits = trimmed.chars().take_while(char::is_ascii_digit).count();
            match trimmed[digits..].chars().next() {
                Some('→') if digits > 0 => &trimmed[digits + '→'.len_utf8()..],
                Some('\t') if digits > 0 => &trimmed[digits + 1..],
                _ => line,
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// A search's hits as paths a press opens, when most of its lines read as `path[:line[:text]]`.
fn files(builder: &mut Builder, text: &str, hang: i32) -> bool {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let entries: Vec<(&str, Option<&str>)> = lines
        .iter()
        .filter_map(|line| {
            let mut parts = line.splitn(3, ':');
            let path = parts.next()?;
            let number = parts
                .next()
                .filter(|number| number.chars().all(|c| c.is_ascii_digit()) && !number.is_empty());
            (!path.starts_with('-')
                && !path.contains(' ')
                && (path.contains('/') || path.contains('.')))
            .then_some((path, number))
        })
        .collect();
    if lines.is_empty() || entries.len() * 2 < lines.len() {
        return false;
    }
    for (path, number) in entries.iter().take(FILE_ROWS) {
        builder.line();
        let at = builder.utf16();
        mono(builder, path);
        if let Some(number) = number {
            builder.toned(&format!(":{number}"), TONE_SUBTLE);
        }
        let target = builder.target(match number {
            Some(number) => format!("file:{path}:{number}"),
            None => format!("file:{path}"),
        });
        builder.span(at, builder.utf16(), SPAN_PRESS, press(ACT_TARGET, target));
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
        builder.span(at, builder.utf16(), SPAN_SIZE, META);
        builder.span(at, builder.utf16(), SPAN_INDENT, hang);
        builder.push("\n");
    }
    if entries.len() > FILE_ROWS {
        hidden(builder, (entries.len() - FILE_ROWS) as u64, hang);
    }
    true
}

/// Closes an output block from `start`: the inset, scrolled sideways rather than wrapped, hung under its call.
fn block(builder: &mut Builder, start: usize, hang: i32) {
    builder.trim_newlines();
    let end = builder.utf16();
    builder.span(start, end, SPAN_OUTPUT, 0);
    builder.span(start, end, SPAN_INDENT, hang);
    builder.push("\n");
}
