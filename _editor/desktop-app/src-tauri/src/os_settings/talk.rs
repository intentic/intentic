//! A VERB OF `ic os` THAT TALKS: its lines as they come, with its standard input held open, which is how it knows that
//! somebody is still there, and how it is told a word or a password.

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};

pub struct Talk {
    child: Child,
    pub hand: Option<ChildStdin>,
}

/// How one ended: its exit code, and the last thing it said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ended {
    pub code: Option<i32>,
    pub why: String,
}

impl Talk {
    /// Starts it, with its lines on a channel that ends with it. It leads a process group of its own, as what stops one by
    /// its number expects ([`Talk::number`]).
    pub fn start(mut command: Command) -> Result<(Talk, Receiver<String>), String> {
        intentic_bounded::own_group(&mut command);
        intentic_bounded::no_window(&mut command);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|error| format!("ic os would not run: {error}"))?;
        let (said, lines) = channel();
        if let Some(out) = child.stdout.take() {
            std::thread::spawn(move || {
                for line in BufReader::new(out).lines().map_while(Result::ok) {
                    if said.send(line).is_err() {
                        return;
                    }
                }
            });
        }
        let hand = child.stdin.take();
        Ok((Talk { child, hand }, lines))
    }

    /// What `intentic_bounded::kill_tree` knows it by.
    pub fn number(&self) -> u32 {
        self.child.id()
    }

    pub fn says(&mut self, word: &str) {
        if let Some(hand) = &mut self.hand {
            // One that has ended says why itself.
            let _ = writeln!(hand, "{word}").and_then(|()| hand.flush());
        }
    }

    /// Its end, once its lines have ended.
    pub fn ended(mut self, what: &str) -> Ended {
        drop(self.hand.take());
        let mut said = String::new();
        if let Some(mut err) = self.child.stderr.take() {
            let _ = err.read_to_string(&mut said);
        }
        match self.child.wait() {
            Ok(status) => Ended {
                code: status.code(),
                why: last_words(&said).unwrap_or_else(|| format!("{what}: {status}")),
            },
            Err(error) => Ended {
                code: None,
                why: format!("{what}: {error}"),
            },
        }
    }

    /// The same where only a good end is one: `Err` with ic's words for a failure.
    pub fn end(self, what: &str) -> Result<(), String> {
        match self.ended(what) {
            Ended { code: Some(0), .. } => Ok(()),
            Ended { why, .. } => Err(why),
        }
    }
}

/// What ic said last before it failed. Pure.
fn last_words(said: &str) -> Option<String> {
    said.lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .map(|line| {
            line.trim_start_matches("ic: ")
                .trim_start_matches("error: ")
                .to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn why_it_failed_is_the_last_thing_ic_said() {
        assert_eq!(
            last_words("looking…\n\nerror: Could not pair: wrong code.\n"),
            Some("Could not pair: wrong code.".into())
        );
        assert_eq!(last_words(" \n"), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_verb_that_talks_hears_what_the_person_says() {
        let sh = |script: &str| {
            let mut command = Command::new("sh");
            command.args(["-c", script]);
            command
        };
        let (mut talk, lines) =
            Talk::start(sh("echo one; read said; echo \"$said\"; exit 0")).unwrap();
        assert_eq!(lines.recv().unwrap(), "one");
        talk.says("yes");
        assert_eq!(lines.recv().unwrap(), "yes");
        assert!(lines.recv().is_err());
        assert_eq!(talk.end("it"), Ok(()));
        let (talk, lines) = Talk::start(sh("echo 'error: It did not.' >&2; exit 9")).unwrap();
        assert!(lines.recv().is_err());
        assert_eq!(
            talk.ended("it"),
            Ended {
                code: Some(9),
                why: "It did not.".into()
            }
        );
    }
}
