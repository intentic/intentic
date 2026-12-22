use std::process::Command;
use std::time::Duration;

use intentic_bounded::Reach;

use crate::{Line, StopReader, EVENTS_ENV};

/// How a short `ic` call ended.
#[derive(Debug, Clone, PartialEq)]
pub struct Ran {
    /// None when the limit or a signal ended it.
    pub code: Option<i32>,
    pub timed_out: bool,
    /// What it answered on stdout, without the events it told on the way.
    pub answer: String,
    /// Every word it said, stderr's first, as a person reads them.
    pub said: String,
    why: Option<String>,
}

impl Ran {
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }

    /// Why it failed: its stop, else the last thing it said beside its answer, else that `what` failed.
    pub fn why(&self, what: &str) -> String {
        self.why.clone().unwrap_or_else(|| format!("{what} failed"))
    }

    pub fn read(ran: intentic_bounded::Captured) -> Ran {
        let mut reader = StopReader::default();
        let (mut answer, mut said) = (String::new(), String::new());
        for line in ran.stderr.lines().map(Line::read) {
            reader.hear(&line, true);
            said.push_str(&line.text);
            said.push('\n');
        }
        for raw in ran.stdout.lines() {
            let line = Line::read(raw);
            said.push_str(&line.text);
            said.push('\n');
            // The answer is never why it failed: it can be a credential, and a reason is shown and logged.
            if line.event.is_none() && line.text == raw {
                answer.push_str(raw);
                answer.push('\n');
            } else {
                reader.hear(&line, false);
            }
        }
        Ran {
            code: ran.code,
            timed_out: ran.timed_out,
            why: reader.last_words(),
            answer,
            said,
        }
    }
}

/// Run `ic`, already given its arguments, and answer how it ended, or kill it and everything it started at `limit`.
/// BLOCKING. `Err` only when it would not start.
pub fn ask(mut ic: Command, limit: Duration) -> std::io::Result<Ran> {
    ic.env(EVENTS_ENV, "1");
    intentic_bounded::capture(ic, limit, Reach::Tree).map(Ran::read)
}

/// [`ask`], with `input` on its stdin: a secret that must not ride on a command line.
pub fn ask_with_input(mut ic: Command, input: &[u8], limit: Duration) -> std::io::Result<Ran> {
    ic.env(EVENTS_ENV, "1");
    intentic_bounded::capture_with_input(ic, input, limit, Reach::Tree).map(Ran::read)
}
