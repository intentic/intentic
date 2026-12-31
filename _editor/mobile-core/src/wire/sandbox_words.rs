//! Another sandbox's words, read off a row the record holds as the prompt it was (sandbox-contract
//! `events/arrivals/sandbox-words.ts`, whose header says why the record keeps it so): a contact's task, a follow-up to one, or a
//! message to the conversations that hear it. An agent over there wrote them, so the row is drawn as what arrived, never as
//! the owner's own message. `golden/sandbox-words.json` holds this reader to the web's answers.

use super::transcript::{AgentWords, Role, SandboxSender, Speaker, TranscriptRow};

enum Named {
    /// An address in brackets.
    Address,
    /// The person the sandbox acted for.
    Person,
    Nobody,
}

/// One opening line a prompt can have: `before`, the sandbox's name, `after`, whom it names, `close`.
struct Opening {
    sent: &'static str,
    before: &'static str,
    after: &'static str,
    named: Named,
    close: &'static str,
    /// Nothing follows `close` on the line.
    whole: bool,
}

const OPENINGS: [Opening; 9] = [
    Opening {
        sent: "task",
        before: "Task from \"",
        after: "\" (",
        named: Named::Address,
        close: "), a sandbox this one keeps as a contact, which handed it here ",
        whole: false,
    },
    Opening {
        sent: "task",
        before: "Task from the sandbox \"",
        after: "\", where an agent working for ",
        named: Named::Person,
        close: " handed it here as them",
        whole: false,
    },
    Opening {
        sent: "task",
        before: "Task from the linked sandbox \"",
        after: "\"",
        named: Named::Nobody,
        close: ": another of your owner's sandboxes, which handed it here over a link",
        whole: false,
    },
    Opening {
        sent: "followUp",
        before: "Follow-up from the contact \"",
        after: "\" (",
        named: Named::Address,
        close: "):",
        whole: true,
    },
    Opening {
        sent: "followUp",
        before: "Follow-up from the sandbox \"",
        after: "\", acting for ",
        named: Named::Person,
        close: ":",
        whole: true,
    },
    Opening {
        sent: "followUp",
        before: "Follow-up from the sandbox \"",
        after: "\", for ",
        named: Named::Person,
        close: ":",
        whole: true,
    },
    Opening {
        sent: "followUp",
        before: "Follow-up from the linked sandbox \"",
        after: "\"",
        named: Named::Nobody,
        close: ":",
        whole: true,
    },
    Opening {
        sent: "note",
        before: "A message from the contact \"",
        after: "\" (",
        named: Named::Address,
        close: "):",
        whole: true,
    },
    Opening {
        sent: "note",
        before: "A message from the sandbox \"",
        after: "\", sent as ",
        named: Named::Person,
        close: ":",
        whole: true,
    },
];

/// The longest opening line that is read: a name, an address and the words around them.
const LINE_MAX: usize = 4096;

impl Opening {
    /// The sandbox's name and whom the line names (empty for nobody), if `line` opens this way. A name may hold the
    /// words that follow it, so the last place they fit ends it.
    fn read<'a>(&self, line: &'a str) -> Option<(&'a str, &'a str)> {
        let rest = line.strip_prefix(self.before)?;
        rest.rmatch_indices(self.after).find_map(|(at, after)| {
            let tail = &rest[at + after.len()..];
            let named = if self.whole {
                tail.strip_suffix(self.close)?
            } else {
                &tail[..tail.find(self.close)?]
            };
            let fits = match self.named {
                Named::Address => !named.is_empty() && !named.contains(['(', ')']),
                Named::Person => !named.is_empty() && !named.contains(char::is_whitespace),
                Named::Nobody => named.is_empty(),
            };
            (fits && at > 0).then_some((&rest[..at], named))
        })
    }
}

/// How many files a note left waiting in Messages, off the line before its last.
fn files(prompt: &str) -> Option<u64> {
    prompt
        .rsplit('\n')
        .nth(1)?
        .strip_prefix("Its ")?
        .split_once(" file(s) wait with it: ")?
        .0
        .parse()
        .ok()
}

/// Which other sandbox's words a stored prompt is; `None` for every other prompt.
fn words_of(prompt: &str) -> Option<AgentWords> {
    let line = prompt
        .split('\n')
        .next()
        .filter(|line| line.len() <= LINE_MAX)?;
    let (opening, (label, named)) = OPENINGS
        .iter()
        .find_map(|opening| Some((opening, opening.read(line)?)))?;
    let address = matches!(opening.named, Named::Address).then(|| named.to_owned());
    Some(AgentWords {
        kind: "peer".into(),
        from: address.clone().unwrap_or_else(|| label.to_owned()),
        title: Some(label.to_owned()),
        sandbox: Some(SandboxSender {
            sent: opening.sent.into(),
            address,
            person: matches!(opening.named, Named::Person).then(|| named.to_owned()),
            files: (opening.sent == "note").then(|| files(prompt)).flatten(),
        }),
        failed: None,
        stopped: None,
        machine: None,
        review: None,
        sent: prompt.to_owned(),
    })
}

/// `row` as a reader draws it: another sandbox's words as a notice that keeps its place, its moment and the point the
/// chat can go back to above it. A row a signed-in person or this sandbox itself spoke, and every other row, stays.
pub fn read(mut row: TranscriptRow) -> TranscriptRow {
    if row.role != Role::User
        || matches!(
            row.speaker,
            Some(Speaker::Person { .. } | Speaker::Sandbox { .. })
        )
    {
        return row;
    }
    let Some(words) = words_of(&row.text) else {
        return row;
    };
    let task = words
        .sandbox
        .as_ref()
        .is_some_and(|sandbox| sandbox.sent == "task");
    row.role = Role::Notice;
    row.text = format!(
        "{} from the sandbox \"{}\".",
        if task { "Task" } else { "Message" },
        words.title.as_deref().unwrap_or(&words.from)
    );
    row.opened_at = row.sent_at.take().or(row.opened_at);
    row.speaker = None;
    row.errand = None;
    row.agent_words = Some(words);
    row
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(json: serde_json::Value) -> TranscriptRow {
        serde_json::from_value(json).unwrap()
    }

    /// The contract's file, which a checkout of this package alone does not have.
    fn golden() -> Option<serde_json::Value> {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../_shared/sandbox-contract/golden/sandbox-words.json"
        );
        Some(serde_json::from_str(&std::fs::read_to_string(file).ok()?).unwrap())
    }

    #[test]
    fn reads_every_opening_the_golden_file_holds_as_the_web_does() {
        let Some(golden) = golden() else {
            return;
        };
        let cases = golden["cases"].as_array().unwrap();
        assert!(cases.len() > 10);
        for case in cases {
            let prompt = case["prompt"].as_str().unwrap();
            let read = words_of(prompt);
            let want = &case["words"];
            if want.is_null() {
                assert_eq!(read, None, "{prompt}");
                continue;
            }
            let read = read.unwrap_or_else(|| panic!("not read: {prompt}"));
            assert_eq!(read.title.as_deref(), want["title"].as_str(), "{prompt}");
            assert_eq!(Some(read.from.as_str()), want["from"].as_str(), "{prompt}");
            assert_eq!(
                serde_json::to_value(&read.sandbox).unwrap(),
                want["sandbox"],
                "{prompt}"
            );
        }
    }

    #[test]
    fn a_name_holding_the_words_after_it_ends_at_the_last_place_they_fit() {
        let words = words_of(
            "Follow-up from the contact \"lab\" (north) \"b\" (b.example.com):\n\nGo on.\n\nThe rules hold.",
        )
        .unwrap();
        assert_eq!(words.title.as_deref(), Some("lab\" (north) \"b"));
        assert_eq!(words.from, "b.example.com");
    }

    #[test]
    fn keeps_the_rows_place_moment_and_rewind_point_and_lets_go_of_who_typed_it() {
        let text = "Follow-up from the contact \"intentic\" (sandbox-1.example.com):\n\nCarry on.\n\nThe rules hold.";
        let read = read(row(serde_json::json!({
            "role": "user", "text": text, "run": "r1", "messageId": "m1", "sentAt": 1000,
            "rewindIndex": 4, "checkpointId": "c1", "speaker": {"kind": "program", "token": "intentic (contact)"},
        })));
        assert_eq!(
            serde_json::to_value(&read).unwrap(),
            serde_json::json!({
                "role": "notice", "text": "Message from the sandbox \"intentic\".", "run": "r1", "messageId": "m1",
                "openedAt": 1000, "rewindIndex": 4, "checkpointId": "c1",
                "agentWords": {
                    "kind": "peer", "from": "sandbox-1.example.com", "title": "intentic",
                    "sandbox": {"sent": "followUp", "address": "sandbox-1.example.com"}, "sent": text,
                },
            })
        );
    }

    #[test]
    fn leaves_a_persons_own_words_alone_even_word_for_word_the_same() {
        let text = "Follow-up from the contact \"intentic\" (sandbox-1.example.com):\n\nCarry on.\n\nThe rules hold.";
        for own in [
            serde_json::json!({"role": "user", "text": text, "speaker": {"kind": "person", "email": "ada@example.com"}}),
            serde_json::json!({"role": "user", "text": text, "speaker": {"kind": "sandbox"}}),
            serde_json::json!({"role": "assistant", "text": text}),
        ] {
            assert_eq!(read(row(own.clone())), row(own));
        }
    }

    // The names in an opening line are looked for from each quote on: a long line of quotes would take minutes.
    #[test]
    fn a_line_longer_than_any_opening_is_nobodys_opening() {
        let (sent, heard) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let line = format!("Task from the linked sandbox \"{}", "\"".repeat(2_000_000));
            sent.send(words_of(&format!("{line}\n\nGo on."))).ok();
        });
        assert_eq!(
            heard.recv_timeout(std::time::Duration::from_secs(5)),
            Ok(None)
        );
    }
}
