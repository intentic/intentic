//! A background job as the row that started it draws it: how it is going, off its agent's card (`jobPhase.ts` on the
//! web), and what it printed while the agent worked on, which opens under it (`ChatJobBody.vue`).

use super::layout::Context;
use super::row::{HANG, PART_TOOLS, chevron, clock, cut, elapsed, glyph, mono, opener};
use super::steps::{
    COMMAND_CHARS, OUTPUT_LINES, block, close_line, command_line, key, lines_with_words,
};
use super::stretch::is_named;
use super::tool_words::plain_words;
use super::topics::opens_turn;
use crate::render::catalog as w;
use crate::render::words::{Arg, Word};
use crate::render::{
    Builder, META, SPAN_END, SPAN_INDENT, SPAN_SIZE, SPAN_TONE, TONE_ACCENT, TONE_DANGER,
    TONE_MUTED, TONE_SUBTLE, TONE_SUCCESS, TONE_WARNING,
};
use crate::wire::agents::AgentJob;
use crate::wire::lenient::Millis;
use crate::wire::transcript::{BackgroundJob, JobNews, TranscriptRow};

/// A job a row draws, with how it goes and what was said of it.
#[derive(Debug, Clone)]
pub struct Told {
    pub job: BackgroundJob,
    /// Absent once the card no longer carries it (a daemon restart forgets them): nothing is claimed about how it went.
    pub live: Option<AgentJob>,
    /// Kept only while the row's steps are open, which draw it.
    pub news: Vec<JobNews>,
}

impl Told {
    pub fn running(&self) -> bool {
        self.live.as_ref().is_some_and(|job| job.ended_at.is_none())
    }

    pub fn failed(&self) -> bool {
        self.live.as_ref().is_some_and(|job| {
            job.ended_at.is_some()
                && job.stopped_by.is_none()
                && job.exit_code.is_some_and(|code| code != 0)
        })
    }

    /// News that said something: a wake with nothing new printed is only the clock.
    fn said(&self) -> Vec<&JobNews> {
        self.news.iter().filter(|news| says(news)).collect()
    }
}

fn says(news: &JobNews) -> bool {
    news.output.is_some() || news.skipped.is_some()
}

/// The row that draws the news in row `index`: the one its job was started in, else the first of its news in the turn,
/// which stands for it (noticeLayout.ts `jobGroupsOf`).
pub fn drawn_at(rows: &[TranscriptRow], index: usize) -> Option<usize> {
    let news = rows[index].job_news.as_ref()?;
    let mut first = index;
    for at in (0..index).rev() {
        if opens_turn(rows, at + 1) {
            break;
        }
        let row = &rows[at];
        if row
            .background_job
            .as_ref()
            .is_some_and(|job| job.id == news.job)
        {
            return Some(at);
        }
        if row.job_news.as_ref().is_some_and(|one| one.job == news.job) {
            first = at;
        }
    }
    Some(first)
}

/// Whether row `index` is news another row draws.
pub fn told_elsewhere(rows: &[TranscriptRow], index: usize) -> bool {
    drawn_at(rows, index).is_some_and(|at| at != index)
}

/// The job row `index` draws: the one it marks the start of, or the one its news stands for, whose command nobody can
/// say.
fn job_of(rows: &[TranscriptRow], index: usize) -> Option<BackgroundJob> {
    let row = &rows[index];
    if let Some(job) = &row.background_job {
        return Some(job.clone());
    }
    let news = row.job_news.as_ref()?;
    if told_elsewhere(rows, index) {
        return None;
    }
    let told = row.opened_at.map_or(0, |at| at.0);
    Some(BackgroundJob {
        id: news.job.clone(),
        label: news.label.clone(),
        command: String::new(),
        started_at: Millis(told - elapsed_ms(&news.elapsed)),
    })
}

/// `51s` or `3m`, as the news words it.
fn elapsed_ms(said: &str) -> i64 {
    let digits = said.trim_end_matches(|c: char| !c.is_ascii_digit());
    digits.parse::<i64>().unwrap_or(0) * if said.ends_with('m') { 60_000 } else { 1000 }
}

fn news_from(rows: &[TranscriptRow], index: usize, id: &str) -> impl Iterator<Item = JobNews> {
    let end = (index + 1..rows.len())
        .find(|&at| opens_turn(rows, at))
        .unwrap_or(rows.len());
    rows[index..end]
        .iter()
        .filter_map(|row| row.job_news.clone())
        .filter(move |news| news.job == id)
}

/// The job row `index` draws, as `jobs` (its agent's) have it.
pub fn told(rows: &[TranscriptRow], index: usize, jobs: &[AgentJob], open: bool) -> Option<Told> {
    let job = job_of(rows, index)?;
    Some(Told {
        live: jobs.iter().find(|one| one.id == job.id).cloned(),
        news: if open {
            news_from(rows, index, &job.id).collect()
        } else {
            Vec::new()
        },
        job,
    })
}

/// What a press on place `n` of row `index`'s job turns over, in the order [`job`] numbers them by; `at` moves past
/// them.
pub fn key_at(rows: &[TranscriptRow], index: usize, n: u32, at: &mut u32) -> Option<u64> {
    let job = job_of(rows, index)?;
    if *at == n {
        return Some(key(&job.id, true));
    }
    *at += 1;
    let said = news_from(rows, index, &job.id).filter(says).count() as u32;
    if n < *at + said {
        return Some(news_key(&job.id, (n - *at) as usize));
    }
    *at += said;
    None
}

fn news_key(id: &str, at: usize) -> u64 {
    key(&format!("{id}#{at}"), true)
}

/// A job as a step: what it is, and at the far edge when it started, or once it is over how long it took or how it
/// failed. It opens to the words for that, its command, and what it printed.
pub fn job(builder: &mut Builder, told: &Told, context: &Context, index: &mut u32) {
    let part = PART_TOOLS + *index;
    *index += 1;
    builder.line();
    let start = builder.utf16();
    head(builder, told, context);
    let open = context.toggled(key(&told.job.id, true));
    let said = told.said();
    if !said.is_empty() {
        builder.push(" ");
        chevron(builder, open);
    }
    close_line(builder, start, 0, Some(part));
    let first = PART_TOOLS + *index;
    *index += said.len() as u32;
    if !open {
        return;
    }
    if let Some((word, tone)) = ending(told, context.plain) {
        let at = builder.utf16();
        let took = |builder: &mut Builder| elapsed(builder, told.took());
        let code = told.live.as_ref().and_then(|job| job.exit_code);
        builder.say(
            word,
            &[
                ("code", Arg::N(code.unwrap_or(0))),
                ("elapsed", Arg::W(&took)),
            ],
        );
        hung(builder, at, tone);
    }
    if !told.job.command.trim().is_empty() {
        let at = builder.utf16();
        builder.toned("$ ", TONE_SUBTLE);
        builder.push(told.job.command.trim());
        block(builder, at, HANG);
    }
    for (n, news) in said.iter().enumerate() {
        // The newest stands open: how far it got is what a reader comes for.
        let newest = n + 1 == said.len();
        let open = newest != context.toggled(news_key(&told.job.id, n));
        printed(builder, news, open, first + n as u32);
    }
    if let Some(program) = told.news.last().and_then(|news| news.waiting.as_deref()) {
        let at = builder.utf16();
        builder.say(
            &w::CHAT_CHAT_JOB_ROW_WAITS_FOR_INPUT,
            &[("program", Arg::S(program))],
        );
        hung(builder, at, TONE_WARNING);
    } else if !told.news.is_empty() && said.is_empty() {
        let at = builder.utf16();
        builder.say(&w::CHAT_CHAT_JOB_ROW_NOTHING_PRINTED, &[]);
        hung(builder, at, TONE_SUBTLE);
    }
}

/// The jobs of a folded stretch that still run, a line each under its band: what they do is still news.
pub fn still_running(builder: &mut Builder, jobs: &[Told], context: &Context) {
    for told in jobs.iter().filter(|told| told.running()) {
        builder.push("\n");
        let start = builder.utf16();
        head(builder, told, context);
        builder.span(start, builder.utf16(), SPAN_INDENT, HANG);
    }
}

impl Told {
    /// How long it ran, in seconds.
    fn took(&self) -> f64 {
        self.live.as_ref().map_or(0.0, |job| {
            job.ended_at.map_or(0, |ended| ended.0 - job.started_at.0) as f64 / 1000.0
        })
    }
}

/// A job's glyph, its name, and at the far edge where it stands.
fn head(builder: &mut Builder, told: &Told, context: &Context) {
    let live = told.live.as_ref();
    let ended = live.is_some_and(|job| job.ended_at.is_some());
    let stopped = live.is_some_and(|job| job.stopped_by.is_some());
    let failed = told.failed();
    let (icon, tone) = match live {
        None => (glyph::TERMINAL, TONE_SUBTLE),
        Some(_) if stopped => (glyph::STOP, TONE_SUBTLE),
        Some(_) if !ended => (glyph::SPINNER, TONE_ACCENT),
        Some(_) if failed => (glyph::TIMES, TONE_DANGER),
        Some(job) if job.exit_code.is_some() => (glyph::CHECK, TONE_SUCCESS),
        Some(_) => (glyph::TERMINAL, TONE_SUBTLE),
    };
    builder.icon(icon, tone);
    let at = builder.utf16();
    let job = &told.job;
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
    if stopped && !ended {
        builder.say(&w::CHAT_CHAT_JOB_ROW_STOPPING, &[]);
    } else if ended {
        if let Some(code) = live.and_then(|job| job.exit_code)
            && failed
            && !context.plain
        {
            builder.say(&w::CHAT_TOOL_PRESENTATION_EXIT, &[("code", Arg::N(code))]);
            builder.push(" · ");
        }
        elapsed(builder, told.took());
    } else {
        // A server left for the reader says where it listens.
        for port in live
            .filter(|job| job.handed == Some(true))
            .and_then(|job| job.ports.as_deref())
            .unwrap_or_default()
        {
            builder.push(":");
            builder.number(i64::from(*port));
            builder.push(" · ");
        }
        clock(builder, job.started_at.0, context.clock_offset);
    }
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(
        end,
        builder.utf16(),
        SPAN_TONE,
        if failed { TONE_DANGER } else { TONE_SUBTLE },
    );
}

/// How a job that is over ended, in the web's words.
fn ending(told: &Told, plain: bool) -> Option<(&'static Word, i32)> {
    let job = told.live.as_ref().filter(|job| job.ended_at.is_some())?;
    Some(match (job.stopped_by.as_deref(), job.exit_code) {
        (Some("turn"), _) => (&w::CHAT_CHAT_JOB_ROW_STOPPED_BY_TURN, TONE_SUBTLE),
        (Some("person"), _) => (&w::CHAT_CHAT_JOB_ROW_STOPPED_BY_YOU, TONE_SUBTLE),
        (Some(_), _) => (&w::CHAT_CHAT_JOB_ROW_STOPPED_BY_AGENT, TONE_SUBTLE),
        (None, None) => (&w::CHAT_CHAT_JOB_ROW_ENDED, TONE_SUBTLE),
        (None, Some(0)) => (&w::CHAT_CHAT_JOB_ROW_FINISHED, TONE_SUBTLE),
        (None, Some(_)) if plain => (&w::CHAT_CHAT_JOB_ROW_FAILED_PLAIN, TONE_DANGER),
        (None, Some(_)) => (&w::CHAT_CHAT_JOB_ROW_FAILED, TONE_DANGER),
    })
}

/// What a job printed between two times the agent was told of it, under a line saying when.
fn printed(builder: &mut Builder, news: &JobNews, open: bool, part: u32) {
    let output = news.output.as_deref().unwrap_or("").trim_end();
    let skipped = news.skipped.unwrap_or(0);
    builder.line();
    let start = builder.utf16();
    opener(builder, open);
    let at = builder.utf16();
    builder.say(
        &w::CHAT_CHAT_JOB_ROW_AFTER,
        &[("elapsed", Arg::S(&news.elapsed))],
    );
    builder.push("\t");
    let end = builder.utf16();
    builder.count(
        &w::CHAT_TOOL_PRESENTATION_LINES,
        lines_with_words(output) + skipped as i64,
        &[],
    );
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    close_line(builder, start, 1, Some(part));
    if !open {
        return;
    }
    let lines: Vec<&str> = output.lines().collect();
    let from = lines.len().saturating_sub(OUTPUT_LINES);
    let start = builder.utf16();
    let earlier = skipped as i64 + from as i64;
    if earlier > 0 {
        let at = builder.utf16();
        builder.count(&w::CHAT_CHAT_JOB_ROW_EARLIER_LINES, earlier, &[]);
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
        builder.push("\n");
    }
    builder.push(&lines[from..].join("\n"));
    block(builder, start, 2 * HANG);
}

/// Ends a line of words hung under the job.
fn hung(builder: &mut Builder, start: usize, tone: i32) {
    builder.span(start, builder.utf16(), SPAN_TONE, tone);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.span(start, builder.utf16(), SPAN_INDENT, HANG);
    builder.push("\n");
}
