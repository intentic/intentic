//! What a reply left for the person: the questions it only wrote into its closing, the steps only they can take, and the
//! work it offers to do besides, as the web's dock line answers them (`features/chat/panel/leftOpen`). Answered where it
//! is read, all of it is one message that sets each answer beside what it answers, as the reader would have typed it.

use crate::bridge::{LeftAnswer, LeftItem, LeftKind, LeftOver, LeftPick};
use crate::render::catalog;
use crate::render::words::{Arg, said as word};
use crate::wire::agents::{AgentStatus, AgentSummary, LeftOpenAsks, LeftOpenItem, LeftOpenKind};
use crate::wire::session_acts::{AgentSetAsideLeftOpen, LeftOpenAnswer, LeftOpenPick};
use std::collections::BTreeMap;

/// What a message on its way (`carried`) already names is not offered again: a second press would say it twice. `secrets`:
/// this reader may answer with one; to anyone else a password is a step like any other.
pub(super) fn left_over(
    summary: &AgentSummary,
    carried: &[String],
    secrets: bool,
) -> Option<LeftOver> {
    let left = summary.left_open.as_ref()?;
    // The turn under way says it anew at its end.
    if is_writing(summary) {
        return None;
    }
    // One that only asks to have a card answered is that card's (elsewhere.rs).
    let shown = left.items.iter().filter(|item| {
        item.kind != Some(LeftOpenKind::Rollout)
            && item.card.is_none()
            && !carried.iter().any(|words| words.contains(&item.text))
    });
    let (offers, waits): (Vec<LeftItem>, Vec<LeftItem>) = shown
        .map(|item| {
            let secret = secrets && item.secret.is_some();
            LeftItem {
                id: item.id.clone(),
                text: item.text.clone(),
                kind: kind_of(item, secret),
                secret,
                ends: item.ends.is_some(),
            }
        })
        .partition(|item| item.kind == LeftKind::Offer);
    let items = [waits, offers].concat();
    (!items.is_empty()).then(|| LeftOver {
        run: left.run.clone(),
        items,
    })
}

pub(super) fn is_writing(summary: &AgentSummary) -> bool {
    matches!(
        summary.status,
        AgentStatus::Running | AgentStatus::Resuming | AgentStatus::Landing
    )
}

fn kind_of(item: &LeftOpenItem, secret: bool) -> LeftKind {
    if item.kind != Some(LeftOpenKind::Owner) {
        return LeftKind::Offer;
    }
    if secret {
        return LeftKind::Secret;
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

    fn is_skipped(&self) -> bool {
        self.pick == Some(LeftPick::Skip)
    }

    /// Answered with nothing for the agent to do about it: turned down, or what `ends` says. It comes off the record, and by
    /// itself is nothing to send a message about. Words beside it are.
    fn is_settled(&self) -> bool {
        self.is_skipped()
            || self.item.ends
                && self.words.is_empty()
                && matches!(self.pick, Some(LeftPick::Done | LeftPick::No))
    }

    fn is_offer(&self) -> bool {
        self.item.kind == LeftKind::Offer
    }
}

/// A secret among the answers: which of them gives it, what was asked, and the value.
pub(super) struct GivenSecret {
    pub at: usize,
    pub asked: String,
    pub value: String,
}

/// The values to store before `answers` can go: none of one that is turned down, or to nothing still left.
pub(super) fn secrets_in(left: &LeftOver, answers: &[LeftAnswer]) -> Vec<GivenSecret> {
    answers
        .iter()
        .enumerate()
        .filter(|(_, answer)| answer.pick != Some(LeftPick::Skip))
        .filter_map(|(at, answer)| {
            let value = answer
                .secret
                .clone()
                .filter(|value| !value.trim().is_empty())?;
            let item = left.items.iter().find(|item| item.id == answer.id)?;
            Some(GivenSecret {
                at,
                asked: item.text.clone(),
                value,
            })
        })
        .collect()
}

/// The answer with what names its secret in the value's place, after the person's own words.
pub(super) fn with_reference(answer: &LeftAnswer, reference: &str) -> LeftAnswer {
    LeftAnswer {
        id: answer.id.clone(),
        pick: answer.pick,
        words: match answer.words.trim() {
            "" => reference.to_owned(),
            words => format!("{words} {reference}"),
        },
        secret: None,
    }
}

/// What answering it comes to: the message, if there is anything to tell the agent, and what goes off the record.
pub(super) struct Answered {
    pub message: Option<String>,
    pub set_aside: AgentSetAsideLeftOpen,
}

/// `None` where none of `answers` is to anything still left. `note`: words of the reader's own sent along, which the
/// answers go before.
pub(super) fn answered(
    agent: &str,
    left: &LeftOver,
    answers: &[LeftAnswer],
    note: Option<&str>,
) -> Option<Answered> {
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
        message: message(&given, note),
        set_aside,
    })
}

/// Each question with its answer under it, one still unanswered said to be, so the agent can ask again; then the offers
/// to take up and the ones not to. An offer left alone is not named. `None` where every answer settles by itself.
///
/// Before a `note` a no or a done is what the note is about, so only skips are left unsaid; and a question with no answer
/// goes unnamed, since the note may well be its answer.
fn message(given: &[Given], note: Option<&str>) -> Option<String> {
    let unsaid = |one: &Given| match note {
        Some(_) => one.is_skipped(),
        None => one.is_settled(),
    };
    if !given.iter().any(|one| one.is_answered() && !unsaid(one)) {
        return note.map(str::to_owned);
    }
    let mut parts: Vec<String> = given
        .iter()
        .filter(|one| !one.is_offer() && (one.is_answered() || note.is_none()))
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
    parts.extend(note.filter(|note| !note.is_empty()).map(str::to_owned));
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
            secret: None,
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
            kinds(left_over(&asked(), &[], true)),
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
        assert_eq!(left_over(&running, &[], true), None);
        // A message on its way that names one answers it.
        let carried = ["Do this too:\n- Write the docs".to_owned()];
        assert!(
            !kinds(left_over(&asked(), &carried, true))
                .iter()
                .any(|(id, _)| id == "docs")
        );
        // An older sandbox does not say which of the person's items are questions.
        let older = card(
            "idle",
            json!([{"id": "q", "text": "Keep it?", "kind": "owner"}]),
        );
        assert_eq!(
            kinds(left_over(&older, &[], true)),
            named(&[("q", LeftKind::Open)])
        );
    }

    #[test]
    fn the_answers_go_as_one_message_each_beside_what_it_answers() {
        let left = left_over(&asked(), &[], true).unwrap();
        let answers = [
            answer("merge", Some(LeftPick::Yes), "Keep the export though."),
            answer("name", None, " Vault "),
            answer("docs", Some(LeftPick::Do), ""),
            answer("tests", Some(LeftPick::Skip), ""),
        ];
        let said = answered("a", &left, &answers, None).unwrap();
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
        let left = left_over(&asked(), &[], true).unwrap();
        let answers = [
            answer("merge", Some(LeftPick::Skip), ""),
            answer("tests", Some(LeftPick::Skip), ""),
        ];
        let said = answered("a", &left, &answers, None).unwrap();
        assert_eq!(said.message, None);
        assert_eq!(said.set_aside.items, ["merge", "tests"]);
        // An answer to nothing that is left is none.
        assert!(answered("a", &left, &[answer("gone", Some(LeftPick::Yes), "")], None).is_none());
        assert!(answered("a", &left, &[answer("merge", None, "  ")], None).is_none());
    }

    #[test]
    fn words_of_the_readers_own_go_after_the_answers_already_given() {
        let left = left_over(&asked(), &[], true).unwrap();
        let sent = |answers: &[LeftAnswer], note: &str| {
            answered("a", &left, answers, Some(note)).unwrap().message
        };
        // What has no answer yet goes unnamed: the words may be it.
        let answers = [
            answer("merge", Some(LeftPick::Yes), ""),
            answer("docs", Some(LeftPick::Do), ""),
        ];
        assert_eq!(
            sent(&answers, "But keep the old logo.").as_deref(),
            Some(
                "Merge it now?\n→ Yes.\n\nDo this too:\n- Write the docs\n\nBut keep the old logo."
            )
        );
        // Files alone go under the answers with no words.
        assert_eq!(
            sent(&answers[..1], "").as_deref(),
            Some("Merge it now?\n→ Yes.")
        );
        // What is only turned down is still left unsaid.
        let skipped = [answer("merge", Some(LeftPick::Skip), "")];
        assert_eq!(sent(&skipped, "Later.").as_deref(), Some("Later."));
    }

    #[test]
    fn the_answers_are_in_the_readers_language() {
        let asked = card(
            "idle",
            json!([{"id": "m", "text": "Scalić teraz?", "kind": "owner", "asks": "yes-no"}]),
        );
        let left = left_over(&asked, &[], true).unwrap();
        in_locale("pl", || {
            let said = answered("a", &left, &[answer("m", Some(LeftPick::Yes), "")], None).unwrap();
            assert_eq!(said.message.as_deref(), Some("Scalić teraz?\n→ Tak."));
        });
    }

    fn secret_items() -> AgentSummary {
        card(
            "landed",
            json!([
                {"id": "pass", "text": "Give the database password", "kind": "owner", "asks": "open", "secret": true},
                {"id": "rotate", "text": "Rotate the key", "kind": "work", "secret": true},
                {"id": "card", "text": "answer the release chat's approval card", "kind": "owner", "card": {"conversationId": "b", "need": "n1"}},
            ]),
        )
    }

    #[test]
    fn a_secret_asked_for_is_one_to_give_and_an_item_that_names_a_card_is_that_cards() {
        let kept = |secrets: bool| -> Vec<(String, LeftKind, bool)> {
            let left = left_over(&secret_items(), &[], secrets).unwrap();
            let items = left.items.into_iter();
            items.map(|one| (one.id, one.kind, one.secret)).collect()
        };
        assert_eq!(
            kept(true),
            [
                ("pass".to_owned(), LeftKind::Secret, true),
                ("rotate".to_owned(), LeftKind::Offer, true)
            ]
        );
        // A reader who may not give one answers it as any other step or question.
        assert_eq!(
            kept(false),
            [
                ("pass".to_owned(), LeftKind::Open, false),
                ("rotate".to_owned(), LeftKind::Offer, false)
            ]
        );
    }

    #[test]
    fn what_is_stored_before_the_answers_go() {
        let left = left_over(&secret_items(), &[], true).unwrap();
        let with = |mut answer: LeftAnswer, secret: &str| {
            answer.secret = Some(secret.to_owned());
            answer
        };
        let answers = [
            with(answer("pass", None, ""), " not one "),
            with(
                answer("rotate", Some(LeftPick::Do), " In staging: "),
                "nor this",
            ),
        ];
        let given: Vec<(usize, String, String)> = secrets_in(&left, &answers)
            .into_iter()
            .map(|one| (one.at, one.asked, one.value))
            .collect();
        assert_eq!(
            given,
            [
                (
                    0,
                    "Give the database password".to_owned(),
                    " not one ".to_owned()
                ),
                (1, "Rotate the key".to_owned(), "nor this".to_owned()),
            ]
        );
        // Turned down, left blank, or of an item that is gone: nothing to store.
        let none = [
            with(answer("pass", Some(LeftPick::Skip), ""), "not one"),
            with(answer("rotate", None, ""), "  "),
            with(answer("gone", None, ""), "not one"),
        ];
        assert!(secrets_in(&left, &none).is_empty());
        // The message carries what names it, after the person's own words.
        let sent = [
            with_reference(&answers[0], "<A>"),
            with_reference(&answers[1], "<B>"),
        ];
        assert_eq!(
            answered("a", &left, &sent, None)
                .unwrap()
                .message
                .as_deref(),
            Some(
                "Give the database password\n→ <A>\n\nDo this too:\n- Rotate the key → In staging: <B>"
            )
        );
    }
}
