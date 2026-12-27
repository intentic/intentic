//! What a reply left for the person: the questions it only wrote into its closing, the steps only they can take, and the
//! work it offers to do besides, as the web's dock line answers them (`features/chat/panel/leftOpen`). Answered where it
//! is read, all of it is one message that sets each answer beside what it answers, as the reader would have typed it.

use crate::bridge::{LeftAnswer, LeftItem, LeftKind, LeftOver, LeftPick};
use crate::render::catalog;
use crate::render::words::{Arg, said as word};
use crate::wire::agents::{AgentStatus, AgentSummary, LeftOpenAsks, LeftOpenItem, LeftOpenKind};
use crate::wire::session_acts::{AgentSetAsideLeftOpen, LeftOpenAnswer, LeftOpenPick};
use std::collections::BTreeMap;

/// What a message on its way (`carried`) already names is not offered again: a second press would say it twice.
pub(super) fn left_over(summary: &AgentSummary, carried: &[String]) -> Option<LeftOver> {
    let left = summary.left_open.as_ref()?;
    // The turn under way says it anew at its end.
    if matches!(
        summary.status,
        AgentStatus::Running | AgentStatus::Resuming | AgentStatus::Landing
    ) {
        return None;
    }
    let shown = left.items.iter().filter(|item| {
        item.kind != Some(LeftOpenKind::Rollout)
            && !carried.iter().any(|words| words.contains(&item.text))
    });
    let (offers, waits): (Vec<LeftItem>, Vec<LeftItem>) = shown
        .map(|item| LeftItem {
            id: item.id.clone(),
            text: item.text.clone(),
            kind: kind_of(item),
        })
        .partition(|item| item.kind == LeftKind::Offer);
    let items = [waits, offers].concat();
    (!items.is_empty()).then(|| LeftOver {
        run: left.run.clone(),
        items,
    })
}

fn kind_of(item: &LeftOpenItem) -> LeftKind {
    if item.kind != Some(LeftOpenKind::Owner) {
        return LeftKind::Offer;
    }
    match item.asks {
        Some(LeftOpenAsks::YesNo) => LeftKind::YesNo,
        Some(_) => LeftKind::Open,
        // A sandbox older than 1.474.0 says only that it is the reader's, not that it is a question.
        None if item.text.trim_end().ends_with('?') => LeftKind::Open,
        None => LeftKind::Errand,
    }
}

/// An item with the answer it stands at.
struct Given<'a> {
    item: &'a LeftItem,
    pick: Option<LeftPick>,
    words: &'a str,
}

impl Given<'_> {
    fn is_answered(&self) -> bool {
        self.pick.is_some() || !self.words.is_empty()
    }

    /// Turned down: it comes off the record, and by itself is nothing to send a message about.
    fn is_skipped(&self) -> bool {
        self.pick == Some(LeftPick::Skip)
    }

    fn is_offer(&self) -> bool {
        self.item.kind == LeftKind::Offer
    }
}

/// What answering it comes to: the message, if there is anything to tell the agent, and what goes off the record.
pub(super) struct Answered {
    pub message: Option<String>,
    pub set_aside: AgentSetAsideLeftOpen,
}

/// `None` where none of `answers` is to anything still left.
pub(super) fn answered(agent: &str, left: &LeftOver, answers: &[LeftAnswer]) -> Option<Answered> {
    let given: Vec<Given> = left
        .items
        .iter()
        .map(|item| {
            let answer = answers.iter().rfind(|answer| answer.id == item.id);
            Given {
                item,
                pick: answer.and_then(|answer| answer.pick),
                words: answer.map_or("", |answer| answer.words.trim()),
            }
        })
        .collect();
    if !given.iter().any(Given::is_answered) {
        return None;
    }
    let mut set_aside = AgentSetAsideLeftOpen {
        id: agent.to_owned(),
        items: Vec::new(),
        answers: BTreeMap::new(),
    };
    for one in &given {
        // An offer taken up stays on the record: the next reply says whether it was done.
        if !one.is_answered() || one.is_offer() && !one.is_skipped() {
            continue;
        }
        set_aside.items.push(one.item.id.clone());
        let answer = LeftOpenAnswer {
            pick: one.pick.map(wire_pick),
            words: (!one.words.is_empty()).then(|| one.words.to_owned()),
        };
        set_aside.answers.insert(one.item.id.clone(), answer);
    }
    Some(Answered {
        message: message(&given),
        set_aside,
    })
}

/// Each question with its answer under it, one still unanswered said to be, so the agent can ask again; then the offers
/// to take up and the ones not to. An offer left alone is not named. `None` where all that was said is what is not
/// needed.
fn message(given: &[Given]) -> Option<String> {
    if !given
        .iter()
        .any(|one| one.is_answered() && !one.is_skipped())
    {
        return None;
    }
    let mut parts: Vec<String> = given
        .iter()
        .filter(|one| !one.is_offer())
        .map(|one| format!("{}\n→ {}", one.item.text, said(one)))
        .collect();
    for (skipped, whole) in [
        (false, &catalog::CHAT_CHAT_LEFT_OPEN_DO_WITH),
        (true, &catalog::CHAT_CHAT_LEFT_OPEN_LEAVE_OUT),
    ] {
        let lines: Vec<String> = given
            .iter()
            .filter(|one| one.is_offer() && one.is_answered() && one.is_skipped() == skipped)
            .map(|one| match one.words {
                "" => format!("- {}", one.item.text),
                words => format!("- {} → {words}", one.item.text),
            })
            .collect();
        if !lines.is_empty() {
            parts.push(word(whole, None, &[("items", Arg::S(&lines.join("\n")))]));
        }
    }
    Some(parts.join("\n\n"))
}

/// The press's word and the reader's own: "Yes. Keep the export though."
fn said(one: &Given) -> String {
    let pressed = one.pick.map(|pick| {
        let pressed = match pick {
            LeftPick::Yes => &catalog::CHAT_CHAT_LEFT_OPEN_YES,
            LeftPick::No => &catalog::CHAT_CHAT_LEFT_OPEN_NO,
            LeftPick::Decide => &catalog::CHAT_CHAT_LEFT_OPEN_YOU_DECIDE,
            LeftPick::Done => &catalog::CHAT_CHAT_LEFT_OPEN_DONE,
            LeftPick::DoIt => &catalog::CHAT_CHAT_LEFT_OPEN_YOU_DO_IT,
            LeftPick::Do => &catalog::CHAT_CHAT_LEFT_OPEN_DO_IT,
            LeftPick::Skip => &catalog::CHAT_CHAT_LEFT_OPEN_SKIP,
        };
        word(pressed, None, &[])
    });
    match (pressed, one.words) {
        (Some(pressed), "") => format!("{pressed}."),
        (Some(pressed), words) => format!("{pressed}. {words}"),
        (None, "") => word(&catalog::CHAT_CHAT_LEFT_OPEN_NO_ANSWER_YET, None, &[]),
        (None, words) => words.to_owned(),
    }
}

fn wire_pick(pick: LeftPick) -> LeftOpenPick {
    match pick {
        LeftPick::Yes => LeftOpenPick::Yes,
        LeftPick::No => LeftOpenPick::No,
        LeftPick::Decide => LeftOpenPick::Decide,
        LeftPick::Done => LeftOpenPick::Done,
        LeftPick::DoIt => LeftOpenPick::DoIt,
        LeftPick::Do => LeftOpenPick::Do,
        LeftPick::Skip => LeftOpenPick::Skip,
    }
}

/// What a reply left for the person, and the message their answers make: the web's `leftAnswers.test.ts`, on the phone.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::words::in_locale;
    use serde_json::{Value, json};

    fn card(status: &str, items: Value) -> AgentSummary {
        serde_json::from_value(json!({
            "id": "a", "status": status, "provider": "claude", "harness": "native", "updatedAt": 1,
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
            "leftOpen": {"at": 1, "run": "r1", "items": items},
        }))
        .unwrap()
    }

    fn asked() -> AgentSummary {
        card(
            "landed",
            json!([
                {"id": "docs", "text": "Write the docs", "kind": "work"},
                {"id": "merge", "text": "Merge it now?", "kind": "owner", "asks": "yes-no"},
                {"id": "name", "text": "What should it be called", "kind": "owner", "asks": "open"},
                {"id": "key", "text": "Rotate the API key", "kind": "owner"},
                {"id": "ship", "text": "It deploys with the next release", "kind": "rollout"},
                {"id": "tests", "text": "Cover the export"},
            ]),
        )
    }

    fn kinds(left: Option<LeftOver>) -> Vec<(String, LeftKind)> {
        let items = left.map(|left| left.items).unwrap_or_default();
        items.into_iter().map(|one| (one.id, one.kind)).collect()
    }

    fn answer(id: &str, pick: Option<LeftPick>, words: &str) -> LeftAnswer {
        LeftAnswer {
            id: id.to_owned(),
            pick,
            words: words.to_owned(),
        }
    }

    #[test]
    fn what_waits_on_the_person_comes_first_and_what_it_offers_after() {
        let named = |list: &[(&str, LeftKind)]| -> Vec<(String, LeftKind)> {
            list.iter()
                .map(|(id, kind)| (id.to_string(), *kind))
                .collect()
        };
        assert_eq!(
            kinds(left_over(&asked(), &[])),
            named(&[
                ("merge", LeftKind::YesNo),
                ("name", LeftKind::Open),
                ("key", LeftKind::Errand),
                ("docs", LeftKind::Offer),
                ("tests", LeftKind::Offer),
            ])
        );
        // A turn that writes says it anew at its end.
        let running = card("running", json!([{"id": "docs", "text": "Write the docs"}]));
        assert_eq!(left_over(&running, &[]), None);
        // A message on its way that names one answers it.
        let carried = ["Do this too:\n- Write the docs".to_owned()];
        assert!(
            !kinds(left_over(&asked(), &carried))
                .iter()
                .any(|(id, _)| id == "docs")
        );
        // An older sandbox does not say which of the person's items are questions.
        let older = card(
            "idle",
            json!([{"id": "q", "text": "Keep it?", "kind": "owner"}]),
        );
        assert_eq!(
            kinds(left_over(&older, &[])),
            named(&[("q", LeftKind::Open)])
        );
    }

    #[test]
    fn the_answers_go_as_one_message_each_beside_what_it_answers() {
        let left = left_over(&asked(), &[]).unwrap();
        let answers = [
            answer("merge", Some(LeftPick::Yes), "Keep the export though."),
            answer("name", None, " Vault "),
            answer("docs", Some(LeftPick::Do), ""),
            answer("tests", Some(LeftPick::Skip), ""),
        ];
        let said = answered("a", &left, &answers).unwrap();
        assert_eq!(
            said.message.as_deref(),
            Some(
                "Merge it now?\n→ Yes. Keep the export though.\n\nWhat should it be called\n→ Vault\n\nRotate the API key\n→ No answer yet.\n\nDo this too:\n- Write the docs\n\nNot needed:\n- Cover the export"
            )
        );
        // The offer taken up stays on the record, for the next reply to say whether it was done.
        assert_eq!(
            serde_json::to_value(&said.set_aside).unwrap(),
            json!({"id": "a", "items": ["merge", "name", "tests"], "answers": {
                "merge": {"pick": "yes", "words": "Keep the export though."}, "name": {"words": "Vault"}, "tests": {"pick": "skip"},
            }})
        );
    }

    #[test]
    fn what_is_only_turned_down_sends_no_message() {
        let left = left_over(&asked(), &[]).unwrap();
        let answers = [
            answer("merge", Some(LeftPick::Skip), ""),
            answer("tests", Some(LeftPick::Skip), ""),
        ];
        let said = answered("a", &left, &answers).unwrap();
        assert_eq!(said.message, None);
        assert_eq!(said.set_aside.items, ["merge", "tests"]);
        // An answer to nothing that is left is none.
        assert!(answered("a", &left, &[answer("gone", Some(LeftPick::Yes), "")]).is_none());
        assert!(answered("a", &left, &[answer("merge", None, "  ")]).is_none());
    }

    #[test]
    fn the_answers_are_in_the_readers_language() {
        let asked = card(
            "idle",
            json!([{"id": "m", "text": "Scalić teraz?", "kind": "owner", "asks": "yes-no"}]),
        );
        let left = left_over(&asked, &[]).unwrap();
        in_locale("pl", || {
            let said = answered("a", &left, &[answer("m", Some(LeftPick::Yes), "")]).unwrap();
            assert_eq!(said.message.as_deref(), Some("Scalić teraz?\n→ Tak."));
        });
    }
}
