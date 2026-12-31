//! A transcript row as the conversation list draws it: which view it goes in (`KIND_*`, mirrored by the app's
//! `Spans.kt`) and one string with its spans, drawn the way the web's phone transcript draws the same row
//! (`_editor/web/src/features/chat/transcript`). Interactive parts are presses over the text (`SPAN_PRESS`): a fold
//! opens in place by `Request::Fold`, a link goes where the row's targets say. A card's answer buttons and a page's
//! WebView are the app's; here a card is its title, its words and how it ended.

use super::layout::{Context, is_arrival};
use super::{
    cards, checklist, files, jobs, notices, steps,
    stretch::{Steps, allowed_as_step},
};
use crate::bridge::{CardOption, CardQuestion, CardRow, CardRowKind};
use crate::render::catalog as w;
use crate::render::words::Arg;
use crate::render::{
    ACT_FOLD, ACT_TARGET, Builder, META, Rendered, SPAN_BOLD, SPAN_DAY, SPAN_INDENT, SPAN_LEAD,
    SPAN_MONO, SPAN_PAST, SPAN_PRESS, SPAN_SAID, SPAN_SIZE, SPAN_THINKING, SPAN_TITLE, SPAN_TONE,
    SPAN_TOPIC, TONE_MUTED, TONE_SUBTLE, press,
};
use crate::wire::cards::{CardKind, CardStatus};
use crate::wire::transcript::{Role, Speaker, TranscriptRow};

pub const KIND_USER: i32 = 0;
pub const KIND_ASSISTANT: i32 = 1;
pub const KIND_NOTICE: i32 = 2;
/// A row holding a card; the app adds the card's answer buttons while it is pending.
pub const KIND_CARD: i32 = 3;
/// A page the agent showed: the app draws it in a WebView.
pub const KIND_PAGE: i32 = 4;
/// Something that arrived for the agent (a report, a message, a watch that fired, news of a subagent): framed, with no
/// buttons.
pub const KIND_BOX: i32 = 5;
/// Drawn elsewhere (on its turn's receipt, in an earlier row's block): no height at all.
pub const KIND_HIDDEN: i32 = 6;

// The parts of a row a press opens or folds, one bit each of a slot's `open`. A tool's part is `PART_TOOLS` plus its
// place among the row's calls, depth first.
pub const PART_STEPS: u32 = 0;
pub const PART_DOCUMENTS: u32 = 1;
pub const PART_PROMPT: u32 = 2;
pub const PART_CHECKLIST: u32 = 3;
pub const PART_RECEIPT: u32 = 4;
pub const PART_ARRIVAL: u32 = 5;
pub const PART_DETAILS: u32 = 6;
pub const PART_CARD: u32 = 7;
pub const PART_NOTES: u32 = 8;
/// The notes and the pictures a turn left, as `PART_DOCUMENTS` its documents.
pub const PART_NOTED: u32 = 9;
pub const PART_PICTURES: u32 = 10;
/// A grouped block's members: `PART_MEMBERS + k` opens member k's words, however many there are, since a block has no
/// calls.
pub const PART_MEMBERS: u32 = 16;
pub const PART_TOOLS: u32 = 32;

/// The web's glyphs a row draws, by the names its icon pack gives them (`_editor/ui/src/icons/iconSets.ts`); the app
/// draws each from the same path (`scripts/glyphs.mjs` reads this table). An icon span's `arg` holds the number.
pub mod glyph {
    macro_rules! glyphs {
        ($($name:ident = $id:literal => $web:literal,)*) => {
            $(pub const $name: i32 = $id;)*
            /// Each glyph's number and its name on the web.
            pub const NAMES: &[(i32, &str)] = &[$(($id, $web)),*];
        };
    }

    glyphs! {
        CHEVRON_RIGHT = 1 => "chevron-right",
        CHEVRON_DOWN = 2 => "chevron-down",
        CHEVRON_UP = 3 => "chevron-up",
        FILE = 4 => "file",
        FILE_EDIT = 5 => "file-edit",
        SEARCH = 6 => "search",
        CODE = 7 => "code",
        USERS = 8 => "users",
        GLOBE = 9 => "globe",
        COG = 10 => "cog",
        TRASH = 11 => "trash",
        FORWARD = 12 => "forward",
        SPARKLES = 13 => "sparkles",
        BOOK = 14 => "book",
        LIST_CHECK = 15 => "list-check",
        QUESTION_CIRCLE = 16 => "question-circle",
        CHECK_CIRCLE = 17 => "check-circle",
        CIRCLE = 18 => "circle",
        CIRCLE_FILL = 19 => "circle-fill",
        CLOCK = 20 => "clock",
        SPINNER = 21 => "spinner",
        ARROW_RIGHT = 22 => "arrow-right",
        CHECK = 23 => "check",
        TIMES = 24 => "times",
        PENCIL = 25 => "pencil",
        STOP = 26 => "stop",
        EYE = 27 => "eye",
        SHIELD = 28 => "shield",
        TERMINAL = 29 => "terminal",
        KEY = 30 => "key",
        CREDIT_CARD = 31 => "credit-card",
        COMMENTS = 32 => "comments",
        DESKTOP = 33 => "desktop",
        BOLT = 34 => "bolt",
        EXCLAMATION_CIRCLE = 35 => "exclamation-circle",
        EXCLAMATION_TRIANGLE = 36 => "exclamation-triangle",
        INFO_CIRCLE = 37 => "info-circle",
        PAPERCLIP = 38 => "paperclip",
        IMAGE = 39 => "image",
        ARROW_UP_RIGHT = 40 => "arrow-up-right",
        WRENCH = 41 => "wrench",
        REFRESH = 42 => "refresh",
        ARROW_DOWN_LEFT = 43 => "arrow-down-left",
        DOWNLOAD = 44 => "download",
        REPEAT = 45 => "repeat",
        ARROW_DOWN = 46 => "arrow-down",
        PLAY = 47 => "play",
        LINK_BROKEN = 48 => "link-broken",
        GIT_BRANCH = 49 => "git-branch",
        FILE_PDF = 50 => "file-pdf",
        COPY = 51 => "copy",
        PAUSE = 52 => "pause",
        SERVER = 53 => "server",
    }

    /// Glyph `id`'s name on the web.
    pub fn name(id: i32) -> Option<&'static str> {
        NAMES
            .iter()
            .find(|(held, _)| *held == id)
            .map(|(_, name)| *name)
    }
}

/// How long a prompt stays before it folds behind its chevron, as the web clamps a long one.
const PROMPT_LINES: usize = 12;
const PROMPT_CHARS: usize = 600;
pub const HANG: i32 = 15;
const ROOM_STEPS: i32 = 80;
const NOTE_CHARS: usize = 36;

pub fn render(row: &TranscriptRow, context: &Context) -> (i32, Rendered) {
    let mut builder = Builder::with_capacity(row.text.len() + 64);
    if context.hidden {
        return (KIND_HIDDEN, builder.finish());
    }
    let kind = if let Some((kind, card)) = row.card().filter(|_| !allowed_as_step(row)) {
        lead(&mut builder, context);
        cards::card(&mut builder, row, kind, card, context);
        KIND_CARD
    } else if row.page.is_some() {
        lead(&mut builder, context);
        let title = row
            .page
            .as_ref()
            .and_then(|page| page.get("title"))
            .and_then(|title| title.as_str())
            .unwrap_or("Page");
        titled(&mut builder, title);
        if !row.text.trim().is_empty() {
            builder.block(false);
            builder.markdown(&row.text);
        }
        KIND_PAGE
    } else if is_arrival(row) {
        notices::arrival(&mut builder, row, context);
        KIND_BOX
    } else if row.child_news.is_some() {
        notices::news(&mut builder, row, context);
        KIND_BOX
    } else if row.need_wake.is_some() {
        notices::need_wake(&mut builder, row);
        KIND_NOTICE
    } else if row.role == Role::User
        && (row.errand.is_some() || matches!(row.speaker, Some(Speaker::Sandbox { .. })))
        && notices::errand(&mut builder, row, context)
    {
        KIND_NOTICE
    } else {
        match row.role {
            Role::User => {
                user(&mut builder, row, context);
                KIND_USER
            }
            Role::Notice
                if row
                    .need
                    .as_ref()
                    .is_some_and(|need| notices::need(&mut builder, need)) =>
            {
                KIND_NOTICE
            }
            Role::Notice if row.job_news.is_some() => {
                if let Some(told) = &context.job {
                    jobs::job(&mut builder, told, context, &mut 0);
                    builder.trim_newlines();
                }
                KIND_ASSISTANT
            }
            Role::Notice if !matches!(context.steps, Steps::None) => {
                steps::steps(&mut builder, context);
                KIND_ASSISTANT
            }
            Role::Notice => {
                if context.receipt.is_none() {
                    if !context.lined {
                        notices::notice(&mut builder, row, context);
                    }
                    // A conversation that started fresh holds here what its fresh session was told, summary and all.
                    if has_notes(row) {
                        if !context.lined {
                            builder.push("\n");
                        }
                        let start = builder.utf16();
                        notes(&mut builder, row, context);
                        builder.span(start, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
                        builder.span(start, builder.utf16(), SPAN_SIZE, META);
                        told_before(&mut builder, row, context);
                    }
                }
                KIND_NOTICE
            }
            _ => {
                assistant(&mut builder, row, context);
                KIND_ASSISTANT
            }
        }
    };
    if let Some(receipt) = &context.receipt {
        notices::receipt(&mut builder, receipt, context);
    }
    if let Some(day) = context.day {
        builder.span(0, builder.utf16(), SPAN_DAY, day);
    }
    if context.topic {
        builder.span(0, builder.utf16(), SPAN_TOPIC, 0);
    }
    if context.past {
        builder.span(0, builder.utf16(), SPAN_PAST, 0);
    }
    (kind, builder.finish())
}

/// The steps above the frame of a card or page.
fn lead(builder: &mut Builder, context: &Context) {
    if matches!(context.steps, Steps::Here(_)) {
        steps::steps(builder, context);
        builder.span(0, builder.utf16(), SPAN_LEAD, 0);
        builder.push("\n");
    }
}

/// A prompt's attachments, the words, then one line for the clock and notes.
fn user(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    for path in row.attachments.iter().flatten() {
        let name = path.rsplit('/').next().unwrap_or(path);
        let start = builder.utf16();
        builder.icon(
            if is_picture(name) {
                glyph::IMAGE
            } else {
                glyph::PAPERCLIP
            },
            TONE_SUBTLE,
        );
        builder.push(name);
        let target = builder.target(format!("file:{path}"));
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_TARGET, target),
        );
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
        builder.hung(start, 2);
        builder.push("\n");
    }
    let text = row.text.trim_end();
    let long = text.lines().count() > PROMPT_LINES || text.chars().count() > PROMPT_CHARS;
    let opened = context.is_open(PART_PROMPT);
    let said = builder.utf16();
    if long && !opened {
        let cut = text
            .lines()
            .take(PROMPT_LINES)
            .collect::<Vec<_>>()
            .join("\n");
        builder.linkified(&self::cut(&cut, PROMPT_CHARS));
    } else {
        builder.linkified(text);
    }
    builder.span(said, builder.utf16(), SPAN_SAID, 0);
    let author = author(row).filter(|_| context.named);
    if author.is_none() && row.sent_at.is_none() && !has_notes(row) && !long {
        return;
    }
    builder.line();
    let start = builder.utf16();
    if let Some((email, name)) = author {
        builder.push(&cut(name.unwrap_or(email), NOTE_CHARS));
        if row.sent_at.is_some() {
            builder.push("   ");
        }
    }
    if let Some(sent) = row.sent_at {
        clock(builder, sent.0, context.clock_offset);
    }
    if long {
        builder.push(" ");
        chevron(builder, opened);
        folds(builder, said, PART_PROMPT);
    }
    if has_notes(row) {
        if builder.utf16() > start {
            builder.push("   ");
        }
        notes(builder, row, context);
    }
    builder.span(start, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(start, builder.utf16(), SPAN_SIZE, 80);
    told_before(builder, row, context);
}

/// The person who wrote a prompt, by address and name; none for a program's, an agent's or the sandbox's words.
pub fn author(row: &TranscriptRow) -> Option<(&str, Option<&str>)> {
    match &row.speaker {
        Some(Speaker::Person { email, name }) if row.role == Role::User => {
            Some((email, name.as_deref()))
        }
        _ => None,
    }
}

/// Whether two or more people wrote in `rows`: in a chat of one a name says nothing (the web's `severalPeopleIn`).
pub fn several_wrote(rows: &[TranscriptRow]) -> bool {
    let mut people = rows.iter().filter_map(author).map(|(email, _)| email);
    let Some(first) = people.next() else {
        return false;
    };
    people.any(|email| email.to_lowercase() != first.to_lowercase())
}

pub fn has_notes(row: &TranscriptRow) -> bool {
    row.notes.as_ref().is_some_and(|notes| !notes.is_empty())
}

fn notes(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    let notes = row.notes.as_deref().unwrap_or_default();
    let Some(first) = notes.first() else { return };
    let start = builder.utf16();
    builder.icon(glyph::INFO_CIRCLE, TONE_SUBTLE);
    builder.push(&cut(&first.title, NOTE_CHARS));
    if notes.len() > 1 {
        builder.push(" +");
        builder.number(notes.len() as i64 - 1);
    }
    builder.push(" ");
    chevron(builder, context.is_open(PART_NOTES));
    folds(builder, start, PART_NOTES);
}

/// What the sandbox put before the message, under each note's title.
fn told_before(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    if !context.is_open(PART_NOTES) {
        return;
    }
    for note in row.notes.iter().flatten() {
        builder.block(false);
        let start = builder.utf16();
        builder.toned(&note.title, TONE_MUTED);
        builder.span(start, builder.utf16(), SPAN_BOLD, 0);
        builder.push("\n");
        builder.toned(note.text.trim(), TONE_MUTED);
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
    }
}

pub fn chevron(builder: &mut Builder, open: bool) {
    builder.icon(
        if open {
            glyph::CHEVRON_UP
        } else {
            glyph::CHEVRON_DOWN
        },
        TONE_SUBTLE,
    );
    builder.trim_space();
}

pub fn opener(builder: &mut Builder, open: bool) {
    builder.icon(
        if open {
            glyph::CHEVRON_DOWN
        } else {
            glyph::CHEVRON_RIGHT
        },
        TONE_SUBTLE,
    );
}

pub fn folds(builder: &mut Builder, start: usize, part: u32) {
    builder.span(
        start,
        builder.utf16(),
        SPAN_PRESS,
        press(ACT_FOLD, part as i32),
    );
}

fn is_picture(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".svg"]
        .iter()
        .any(|extension| lower.ends_with(extension))
}

/// Leave more room under the steps so the answer stands apart from the work that led to it.
fn assistant(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    steps::steps(builder, context);
    let steps = builder.utf16();
    let under = |builder: &mut Builder| {
        if builder.utf16() == steps {
            builder.room(ROOM_STEPS);
        } else {
            builder.block(false);
        }
    };
    if row.todos.as_ref().is_some_and(|todos| !todos.is_empty()) && !context.unmoved {
        under(builder);
        checklist::checklist(builder, row, context);
    }
    if !row.text.trim().is_empty() {
        under(builder);
        builder.name(row.artifacts.clone().unwrap_or_default());
        match &context.settled {
            Some(settled) => builder.markdown_after(settled, &row.text),
            None => builder.markdown(&row.text),
        }
    }
    if row.placed == Some(true) {
        builder.block(false);
        let start = builder.utf16();
        builder.icon(glyph::PENCIL, TONE_SUBTLE);
        builder.say(&w::CHAT_CHAT_MESSAGE_VIEW_PLACED_BY, &[]);
        builder.span(
            start,
            builder.utf16(),
            crate::render::SPAN_TONE,
            TONE_SUBTLE,
        );
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
    }
    if let Some(review) = &row.review {
        under(builder);
        notices::review(builder, review);
    }
    if let Some(need) = &row.need {
        under(builder);
        notices::need(builder, need);
    }
    files::files(builder, context);
}

/// A thought's latest paragraph on one line.
pub fn latest(thinking: &str) -> String {
    thinking
        .trim_end()
        .rsplit("\n\n")
        .next()
        .unwrap_or("")
        .replace('\n', " ")
        .trim()
        .to_owned()
}

/// The whole of a reasoning, hung under the line that opened it.
pub fn thinking_whole(builder: &mut Builder, thinking: &str, indent: i32) {
    builder.line();
    let start = builder.utf16();
    builder.push(thinking.trim());
    builder.span(start, builder.utf16(), SPAN_THINKING, 0);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.span(start, builder.utf16(), SPAN_INDENT, indent);
}

/// The day an instant (epoch milliseconds) is on, counted from the epoch at the phone's offset from UTC.
pub fn day_of(at: i64, offset_minutes: i32) -> i64 {
    (at.div_euclid(60_000) + i64::from(offset_minutes)).div_euclid(24 * 60)
}

/// `at` (epoch milliseconds) as the wall clock's minute, `15:45`, at the phone's offset from UTC.
pub fn clock(builder: &mut Builder, at: i64, offset_minutes: i32) {
    let minutes = at.div_euclid(60_000) + i64::from(offset_minutes);
    let of_day = minutes.rem_euclid(24 * 60);
    let (hours, minutes) = (of_day / 60, of_day % 60);
    builder.number(hours);
    builder.push(if minutes < 10 { ":0" } else { ":" });
    builder.number(minutes);
}

/// A span of seconds as the web says one (`formatElapsed`): its two largest units, `12m 8s`, `3h`, `2d 4h`.
pub fn elapsed(builder: &mut Builder, seconds: f64) {
    let mut left = seconds.max(0.0).floor() as i64;
    let units = [("d", 86_400), ("h", 3_600), ("m", 60), ("s", 1)];
    let mut said = 0;
    for (unit, size) in units {
        let amount = left / size;
        left -= amount * size;
        if said == 0 && amount == 0 {
            continue;
        }
        if said == 1 && amount == 0 {
            break;
        }
        if said == 1 {
            builder.push(" ");
        }
        builder.number(amount);
        builder.push(unit);
        said += 1;
        if said == 2 {
            break;
        }
    }
    if said == 0 {
        builder.push("0s");
    }
}

/// A code-faced piece: a path, a command.
pub fn mono(builder: &mut Builder, text: &str) {
    builder.styled(text, SPAN_MONO, 0);
}

/// What a card row's buttons need: its kind, its request id, and a question's questions or a permission's
/// always-label.
pub fn card_row(row: &TranscriptRow) -> Option<CardRow> {
    let (kind, card) = row.card()?;
    let text = |value: &serde_json::Value, field: &str| {
        value
            .get(field)
            .and_then(|text| text.as_str())
            .map(str::to_owned)
    };
    let questions = card
        .payload
        .get("questions")
        .and_then(|questions| questions.as_array())
        .map(|questions| {
            questions
                .iter()
                .map(|question| CardQuestion {
                    question: text(question, "question").unwrap_or_default(),
                    header: text(question, "header"),
                    multi_select: question
                        .get("multiSelect")
                        .and_then(|multi| multi.as_bool())
                        .unwrap_or(false),
                    options: question
                        .get("options")
                        .and_then(|options| options.as_array())
                        .map(|options| {
                            options
                                .iter()
                                .map(|option| {
                                    let label = text(option, "label").unwrap_or_default();
                                    let marked = without_recommended(&label);
                                    CardOption {
                                        shown: Some(marked.unwrap_or(&label).to_owned()),
                                        recommended: Some(marked.is_some()),
                                        description: text(option, "description"),
                                        preview: text(option, "preview"),
                                        label,
                                    }
                                })
                                .collect()
                        })
                        .unwrap_or_default(),
                    secret: question
                        .get("secret")
                        .and_then(|secret| secret.as_bool())
                        .unwrap_or(false),
                })
                .collect()
        })
        .unwrap_or_default();
    Some(CardRow {
        kind: match kind {
            CardKind::Plan => CardRowKind::Plan,
            CardKind::Question => CardRowKind::Question,
            CardKind::Permission => CardRowKind::Permission,
            CardKind::BrowserHelp => CardRowKind::BrowserHelp,
            CardKind::TerminalHelp => CardRowKind::TerminalHelp,
            CardKind::CapabilityOffer => CardRowKind::CapabilityOffer,
            CardKind::PaymentOffer => CardRowKind::PaymentOffer,
            CardKind::CardOffer => CardRowKind::CardOffer,
            CardKind::CredentialOffer => CardRowKind::CredentialOffer,
            CardKind::PageAsk => CardRowKind::PageAsk,
            CardKind::Other => CardRowKind::Other,
        },
        request_id: card.request_id.clone(),
        pending: card.status.is_pending(),
        questions,
        always_label: card.text("alwaysLabel").map(str::to_owned),
        page_id: card
            .payload
            .get("page")
            .and_then(|page| page.get("id"))
            .and_then(|id| id.as_str())
            .map(str::to_owned),
        setup: (card.status == CardStatus::Connecting && !card.payload.contains_key("outcome"))
            .then(|| super::asked::setup_at(card)),
    })
}

/// `label` without the "(Recommended)" the web writes after the choice it recommends, or `None` when it carries none.
pub(crate) fn without_recommended(label: &str) -> Option<&str> {
    const MARK: &str = "(recommended)";
    let trimmed = label.trim_end();
    let cut = trimmed.len().checked_sub(MARK.len())?;
    let tail = trimmed.get(cut..)?;
    tail.eq_ignore_ascii_case(MARK)
        .then(|| trimmed[..cut].trim_end())
        .filter(|shown| !shown.is_empty())
}

/// A page row's page id: the web shows it full-screen at `/agents/<id>/pages/<page_id>`, always its latest drawing.
pub fn page_id(row: &TranscriptRow) -> Option<String> {
    row.page.as_ref()?.get("id")?.as_str().map(str::to_owned)
}

/// Where row `index`'s press `n` goes: a web address, `file:<path>`, or `agent:<id>`.
pub fn target(rendered: &Rendered, n: usize) -> Option<&str> {
    rendered.targets.get(n).map(String::as_str)
}

pub fn titled(builder: &mut Builder, title: &str) {
    let start = builder.utf16();
    builder.push(title);
    builder.span(start, builder.utf16(), SPAN_TITLE, 0);
}

pub fn muted(builder: &mut Builder, text: &str) {
    builder.toned(text, TONE_MUTED);
}

/// `text` cut to `chars` characters, an ellipsis standing for the rest.
pub fn cut(text: &str, chars: usize) -> String {
    if chars == 0 && !text.is_empty() {
        return "…".into();
    }
    match text.char_indices().nth(chars.saturating_sub(1)) {
        Some((at, _)) if text[at..].chars().nth(1).is_some() => {
            let mut cut = text[..at].to_owned();
            cut.push('…');
            cut
        }
        _ => text.to_owned(),
    }
}

/// `text`'s first line with words, as a one-line preview: markdown's marks left out.
pub fn gist(text: &str) -> Option<&str> {
    text.lines()
        .map(|line| {
            line.trim_start_matches([' ', '#', '>', '*', '-', '\t'])
                .trim()
        })
        .find(|line| !line.is_empty())
}

/// A muted count of `n` calls, `+3 calls`, cut from a delegation's depth.
pub fn more(builder: &mut Builder, hidden: u64) {
    builder.count(
        &w::CHAT_CHAT_TOOL_CARD_MORE,
        hidden as i64,
        &[("hidden", Arg::N(hidden as i64))],
    );
}

#[cfg(test)]
mod tests;
