//! Where a conversation's topics begin in the rows held, by the sandbox's own rule
//! (`_shared/sandbox-contract/src/events/topic.ts`). The row that marks one stands below what opened it: the message, or
//! the report, that set its turn off. What stands above the last topic is past: kept to read, and no longer known to the
//! agent.

use super::layout::{notice_code, starts_turn};
use super::notices::{params, text};
use crate::wire::transcript::{Role, TranscriptRow};

/// Whether a row marks a new topic.
pub fn marks_topic(row: &TranscriptRow) -> bool {
    notice_code(row) == Some("freshStart") && text(params(row), "why") == Some("topic")
}

/// The row the topic marked at `mark` opens on: the first of its run, or, where rows name no run, of the words said just
/// above it. Where a turn starts among those, the row that starts it.
pub fn topic_start(rows: &[TranscriptRow], mark: usize) -> usize {
    let run = &rows[mark].run;
    let from = (0..mark)
        .rev()
        .take_while(|&at| match run {
            Some(_) => rows[at].run == *run,
            None => rows[at].role == Role::User,
        })
        .last()
        .unwrap_or(mark);
    (from..mark)
        .find(|&at| starts_turn(&rows[at]))
        .unwrap_or(from)
}

/// Whether row `index` opens a topic that has rows above it to leave behind.
pub fn opens_topic(rows: &[TranscriptRow], index: usize) -> bool {
    let run = &rows[index].run;
    index > 0
        && (index..rows.len())
            .take_while(|&at| {
                at == index
                    || rows[at].run == *run && (run.is_some() || rows[at - 1].role == Role::User)
            })
            .find(|&at| marks_topic(&rows[at]))
            .is_some_and(|mark| topic_start(rows, mark) == index)
}

/// Whether row `index` starts a turn of its own: one that starts any ([`starts_turn`]), or a report that opened a topic,
/// which joined the last turn of the topic before it.
pub fn opens_turn(rows: &[TranscriptRow], index: usize) -> bool {
    starts_turn(&rows[index])
        || index > 0
            && (rows[index].run.is_none() || rows[index].run != rows[index - 1].run)
            && opens_topic(rows, index)
}

/// Where the topic the conversation is on begins; 0 with nothing above it.
pub fn topic_now(rows: &[TranscriptRow]) -> usize {
    rows.iter()
        .rposition(marks_topic)
        .map_or(0, |mark| topic_start(rows, mark))
}
