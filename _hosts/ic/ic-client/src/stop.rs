use serde::{Deserialize, Serialize};

use crate::{Event, Line};

/// Why a run stopped: what did not happen, why, and the one thing to do. A stop that found several things in the way has
/// one item for each.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export_to = "ic-event-types.ts"))]
#[serde(rename_all = "camelCase", default)]
pub struct Stop {
    pub headline: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub fix: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional, as = "Option<Vec<StopItem>>"))]
    pub items: Vec<StopItem>,
    /// The message as `ic` laid it out for a terminal, kept for the plain line.
    #[serde(skip)]
    pub(crate) message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export_to = "ic-event-types.ts"))]
#[serde(rename_all = "camelCase", default)]
pub struct StopItem {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub fix: Option<String>,
}

/// The most of a stop a card or a report carries (processReport.ts `text(600)`, installTelemetry.ts).
const WORDS: usize = 600;

/// What a line under a stop's headline is. A list's item is numbered ("1. Docker").
enum Under<'a> {
    Problem(&'a str),
    Fix(&'a str),
    Item(&'a str),
    Other,
}

fn under(line: &str) -> Under<'_> {
    let line = line.trim();
    if let Some(problem) = line.strip_prefix("problem:") {
        return Under::Problem(problem.trim());
    }
    if let Some(fix) = line.strip_prefix("fix:") {
        return Under::Fix(fix.trim());
    }
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    match line[digits..].strip_prefix(". ") {
        Some(name) if digits > 0 => Under::Item(name.trim()),
        _ => Under::Other,
    }
}

impl Stop {
    /// The stop a message says: its first line, then the indented `problem:` and `fix:` lines under it or under each
    /// numbered item (ic's ui.blood `explain`, checks.blood `failure_summary`). Any other line is prose for the terminal.
    pub fn of(message: &str) -> Stop {
        let mut lines = message.lines();
        let mut stop = Stop {
            headline: lines.next().unwrap_or_default().trim().to_string(),
            message: message.to_string(),
            ..Stop::default()
        };
        for line in lines {
            let (problem, fix) = match stop.items.last_mut() {
                Some(item) => (&mut item.problem, &mut item.fix),
                None => (&mut stop.problem, &mut stop.fix),
            };
            match under(line) {
                Under::Problem(said) => *problem = Some(said.to_string()),
                Under::Fix(said) => *fix = Some(said.to_string()),
                Under::Item(name) => stop.items.push(StopItem {
                    name: name.to_string(),
                    ..StopItem::default()
                }),
                Under::Other => {}
            }
        }
        stop
    }

    /// The stop for a card: the headline, then its problem and its fix, one per line, cut at 600 characters.
    pub fn words(&self) -> String {
        let mut lines = vec![self.headline.clone()];
        let mut tell = |problem: &Option<String>, fix: &Option<String>, name: Option<String>| {
            lines.extend(name);
            lines.extend(problem.as_ref().map(|said| format!("problem: {said}")));
            lines.extend(fix.as_ref().map(|said| format!("fix:     {said}")));
        };
        tell(&self.problem, &self.fix, None);
        for (index, item) in self.items.iter().enumerate() {
            let name = format!("{}. {}", index + 1, item.name);
            tell(&item.problem, &item.fix, Some(name));
        }
        let said = lines.join("\n");
        if said.chars().count() <= WORDS {
            return said;
        }
        let kept: String = said.chars().take(WORDS - 1).collect();
        format!("{kept}…")
    }
}

/// Why a run stopped, read as its lines arrive: the last stop it said, else the last thing on its stderr, which is all a
/// script or a program that died some other way leaves.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StopReader {
    stop: Option<Stop>,
    /// The message of a plain `error:` block still being printed, by an `ic` or a script that writes no events.
    open: Option<String>,
    last: Option<String>,
    last_out: Option<String>,
}

impl StopReader {
    pub fn hear(&mut self, line: &Line, stderr: bool) {
        match &line.event {
            Some(Event::Stop(stop)) => {
                self.stop = Some(stop.clone());
                self.open = None;
                return;
            }
            // A step after a stop: the run went on after all.
            Some(Event::Step { .. }) => {
                self.stop = None;
                self.open = None;
                return;
            }
            _ => {}
        }
        let said = line.text.trim();
        if !stderr {
            // What a program is told is no last word for a person.
            let words = matches!(
                line.event,
                None | Some(Event::Note { .. } | Event::Stage { .. } | Event::Result { .. })
            );
            if words && !said.is_empty() {
                self.last_out = Some(said.to_string());
            }
            return;
        }
        if let Some(headline) = said.strip_prefix("error:").map(str::trim) {
            if !headline.is_empty() {
                self.open = Some(headline.to_string());
                self.stop = Some(Stop::of(headline));
            }
        } else if let Some(message) = self.open.as_mut() {
            let listed = self
                .stop
                .as_ref()
                .is_some_and(|stop| !stop.items.is_empty());
            if matches!(under(said), Under::Other) {
                // A blank line, and the long form under a list's item, still leave the block open.
                if !said.is_empty() && !listed {
                    self.open = None;
                }
            } else {
                message.push('\n');
                message.push_str(said);
                self.stop = Some(Stop::of(message));
            }
        }
        if !said.is_empty() {
            self.last = Some(said.to_string());
        }
    }

    pub fn stop(&self) -> Option<&Stop> {
        self.stop.as_ref()
    }

    /// The stop's words, else the last thing said on stderr.
    pub fn why(&self) -> Option<String> {
        self.stop
            .as_ref()
            .map(Stop::words)
            .or_else(|| self.last.clone())
    }

    /// [`StopReader::why`], else the last thing said at all.
    pub fn last_words(&self) -> Option<String> {
        self.why().or_else(|| self.last_out.clone())
    }
}
