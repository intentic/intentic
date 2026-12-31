//! What a card says of itself past its title, as the web's card of its kind composes it (`transcript/cards/*.vue`): what a
//! yes covers, why to be careful, what it would change, and what its answers are called. The transcript's card
//! (`cards.rs`) draws the same facts.

use super::cards::{inner, lane, offer_text, plan_parts, title};
use super::steps::{changes, diff_lines};
use crate::bridge::{AskCard, AskDocument, AskFact};
use crate::render::Builder;
use crate::render::catalog as w;
use crate::render::words::{Arg, Word, said};
use crate::wire::cards::{Card, CardKind};
use crate::wire::endpoint::encode;
use crate::wire::transcript::{ToolContent, TranscriptRow};
use serde_json::Value;

/// The card's title as the transcript draws it, as plain text.
pub fn title_of(kind: CardKind, card: &Card) -> String {
    let mut builder = Builder::default();
    title(&mut builder, kind, card);
    builder.finish().text.trim().to_owned()
}

/// Fills in what `ask`, made of `card` in `row`, says past its title and its words.
pub fn fill_ask(ask: &mut AskCard, row: &TranscriptRow, kind: CardKind, card: &Card) {
    ask.facts = facts_of(kind, card);
    ask.caution = caution_of(kind, card);
    ask.document = card.payload.get("document").and_then(document_of);
    let offer = |name| offer_text(card, name);
    match kind {
        CardKind::Permission => {
            ask.change = change_of(row, card);
            ask.accept = child_move(card).map(|move_| worded(move_.allow));
            ask.repoints = inner(card, "child", "move") == "spawn";
        }
        CardKind::CapabilityOffer => {
            ask.accept = Some(said(
                &w::CHAT_CHAT_MESSAGE_VIEW_CONNECT,
                None,
                &[("name", Arg::S(offer("name")))],
            ));
            ask.refuse = Some(worded(&w::CHAT_CHAT_MESSAGE_VIEW_NOT_NOW));
            ask.opens = Some(setup_at(card));
        }
        CardKind::PaymentOffer => {
            ask.accept = Some(said(
                &w::CHAT_CHAT_MESSAGE_VIEW_PAY2,
                None,
                &[("amountUsd", Arg::S(offer("amountUsd")))],
            ));
            ask.refuse = Some(worded(&w::CHAT_CHAT_MESSAGE_VIEW_SKIP_FREE));
        }
        CardKind::CardOffer => {
            if offer("rail") == "link" {
                ask.facts
                    .push(line_of(worded(&w::WALLET_PURCHASE_LINK_ASKS)));
            }
            ask.accept = Some(said(
                &w::CHAT_CARD_OFFER_APPROVE,
                None,
                &[("amount", Arg::S(&money(card)))],
            ));
            ask.refuse = Some(worded(&w::CHAT_CARD_OFFER_SKIP));
        }
        CardKind::CredentialOffer => {
            ask.accept = Some(worded(&w::CHAT_CHAT_MESSAGE_VIEW_RELEASE));
            ask.refuse = Some(worded(&w::UI_ACTION_SKIP));
        }
        CardKind::BrowserHelp => {
            let session = encode(card.text("session").unwrap_or(""));
            ask.opens = Some(format!("/browsers/{session}"));
        }
        _ => {}
    }
}

/// The web's page where the connection an offer names is set up.
pub fn setup_at(card: &Card) -> String {
    format!("/connections/{}", encode(offer_text(card, "entry")))
}

/// What a card's own words say under its title: what it buys and the agent's case for it, where a secret goes, what the
/// agent needs a person to do. Markdown, and nothing for a card whose facts are all it says.
pub fn case_of(kind: CardKind, card: &Card) -> String {
    let mut parts: Vec<String> = Vec::new();
    match kind {
        CardKind::CredentialOffer => parts.push(worded(lane(
            offer_text(card, "lane"),
            offer_text(card, "kind"),
        ))),
        CardKind::BrowserHelp | CardKind::TerminalHelp => {
            parts.push(card.text("message").unwrap_or("").to_owned());
        }
        CardKind::Other => parts.extend(other_words(card)),
        _ => {}
    }
    if matches!(
        kind,
        CardKind::CapabilityOffer
            | CardKind::PaymentOffer
            | CardKind::CardOffer
            | CardKind::CredentialOffer
    ) {
        parts.extend(["description", "why"].map(|name| offer_text(card, name).to_owned()));
    }
    parts.retain(|part| !part.trim().is_empty());
    parts.join("\n\n")
}

/// The fields a card of a kind this build does not know may be titled by, and say itself in: its own, else those of what
/// it holds.
const TITLES: [&str; 5] = ["title", "name", "subject", "question", "displayName"];
const WORDS: [&str; 7] = [
    "text",
    "message",
    "description",
    "explain",
    "detail",
    "why",
    "reason",
];

/// The title of a card of a kind this build does not know; empty for one that has none.
pub fn other_title(card: &Card) -> &str {
    first_words(card, &TITLES)
}

/// What it says besides its title.
pub fn other_words(card: &Card) -> Option<String> {
    let words = first_words(card, &WORDS);
    (!words.is_empty() && words != other_title(card)).then(|| words.to_owned())
}

fn first_words<'a>(card: &'a Card, fields: &[&str]) -> &'a str {
    let mut own = fields.iter().filter_map(|field| card.text(field));
    let mut within = card.payload.values().flat_map(|value| {
        fields
            .iter()
            .filter_map(|field| value.get(field).and_then(Value::as_str))
    });
    let written = |text: &&str| !text.trim().is_empty();
    own.find(written)
        .or_else(|| within.find(written))
        .unwrap_or("")
        .trim()
}

/// What a yes to the card covers, or what it is asked about: where the money goes, who may release a secret, where a
/// command runs, what a subagent runs on.
pub fn facts_of(kind: CardKind, card: &Card) -> Vec<AskFact> {
    let mut facts = Vec::new();
    let offer = |name| offer_text(card, name);
    match kind {
        CardKind::Permission => {
            if let Some(child) = card.payload.get("child") {
                run_facts(&mut facts, child);
            }
            if let Some(program) = card.payload.get("program") {
                place_facts(&mut facts, program);
            }
        }
        CardKind::PaymentOffer => {
            code_fact(&mut facts, Some(&w::CHAT_CARD_FACTS_ENDPOINT), offer("url"));
            code_fact(
                &mut facts,
                Some(&w::CHAT_CARD_FACTS_PAYS_TO),
                offer("payTo"),
            );
            let spent = said(
                &w::CHAT_CARD_FACTS_SPENT_OF,
                None,
                &[
                    ("spent", Arg::S(offer("spentTodayUsd"))),
                    ("cap", Arg::S(offer("dailyCapUsd"))),
                ],
            );
            fact(&mut facts, &w::CHAT_CARD_FACTS_SPENT_TODAY, &spent);
        }
        CardKind::CardOffer => {
            code_fact(
                &mut facts,
                Some(&w::WALLET_PURCHASE_MERCHANT),
                offer("merchantHost"),
            );
            code_fact(
                &mut facts,
                Some(&w::WALLET_PURCHASE_PAGE),
                offer("merchantUrl"),
            );
            let most = format!(
                "{} {}",
                offer("limit"),
                offer("currency").to_ascii_uppercase()
            );
            let limit = said(
                &w::WALLET_PURCHASE_LIMIT_VALUE,
                None,
                &[("limit", Arg::S(&most))],
            );
            fact(&mut facts, &w::WALLET_PURCHASE_LIMIT, &limit);
            let rail = if offer("rail") == "link" {
                &w::WALLET_PURCHASE_RAIL_LINK
            } else {
                &w::WALLET_PURCHASE_RAIL_ISSUING
            };
            fact(&mut facts, &w::WALLET_PURCHASE_CARD, &worded(rail));
        }
        CardKind::CredentialOffer => {
            code_fact(&mut facts, None, offer("detail"));
            let approvers: Vec<&str> = card
                .payload
                .get("offer")
                .and_then(|offer| offer.get("approvers"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            fact(
                &mut facts,
                &w::CHAT_CARD_FACTS_APPROVERS,
                &approvers.join(", "),
            );
            let covers = if offer("scope") == "conversation" {
                &w::CHAT_CARD_FACTS_COVERS_CONVERSATION
            } else {
                &w::CHAT_CARD_FACTS_COVERS_ONE_USE
            };
            fact(&mut facts, &w::CHAT_CARD_FACTS_COVERS, &worded(covers));
        }
        _ => {}
    }
    facts
}

/// A subagent the request would start, message or answer: its model, how hard it thinks, whose allowance pays and which
/// machine it runs on, and the words it would be told.
fn run_facts(facts: &mut Vec<AskFact>, child: &Value) {
    let text = |name: &str| child.get(name).and_then(Value::as_str).unwrap_or("");
    let mut run = vec![text("model").to_owned(), text("effort").to_owned()];
    if child.get("fast").and_then(Value::as_bool) == Some(true) {
        run.push(worded(&w::CHAT_CHAT_CHILD_AGENT_ASK_FAST));
    }
    if !text("account").is_empty() {
        run.push(said(
            &w::CHAT_CHAT_CHILD_AGENT_ASK_ACCOUNT,
            None,
            &[("account", Arg::S(text("account")))],
        ));
    }
    match text("on") {
        "" => {}
        "here" => run.push(worded(&w::CHAT_CHAT_CHILD_AGENT_ASK_ON_HERE)),
        runner => run.push(said(
            &w::CHAT_CHAT_CHILD_AGENT_ASK_ON_RUNNER,
            None,
            &[("runner", Arg::S(runner))],
        )),
    }
    run.retain(|part| !part.is_empty());
    let move_ = Move::of(text("move"));
    // Titled by its task, what is asked about it is said here.
    if !text("task").trim().is_empty() {
        facts.push(line_of(worded(move_.kind)));
    }
    fact(facts, &w::SHARED_MODEL, &run.join(" · "));
    fact(facts, move_.words, &plain(text("message")));
}

/// What a held call would do with a subagent, as the web's card words it (`ChatPermissionCard.vue` MOVES).
pub struct Move {
    pub title: &'static Word,
    kind: &'static Word,
    allow: &'static Word,
    /// What the words it would be told are called.
    words: &'static Word,
}

impl Move {
    fn of(move_: &str) -> Self {
        match move_ {
            "send" => Move {
                title: &w::CHAT_CHAT_CHILD_AGENT_ASK_SEND_TITLE,
                kind: &w::CHAT_CHAT_CHILD_AGENT_ASK_SEND_KIND,
                allow: &w::CHAT_CHAT_CHILD_AGENT_ASK_SEND,
                words: &w::CHAT_CHAT_CHILD_AGENT_ASK_MESSAGE,
            },
            "answer" => Move {
                title: &w::CHAT_CHAT_CHILD_AGENT_ASK_ANSWER_TITLE,
                kind: &w::CHAT_CHAT_CHILD_AGENT_ASK_ANSWER_KIND,
                allow: &w::CHAT_CHAT_CHILD_AGENT_ASK_ANSWER,
                words: &w::CHAT_CHAT_CHILD_AGENT_ASK_ANSWERS,
            },
            _ => Move {
                title: &w::CHAT_CHAT_CHILD_AGENT_ASK_SPAWN_TITLE,
                kind: &w::CHAT_CHAT_CHILD_AGENT_ASK_SPAWN_KIND,
                allow: &w::CHAT_CHAT_CHILD_AGENT_ASK_SPAWN,
                words: &w::CHAT_CHAT_CHILD_AGENT_ASK_PROMPT,
            },
        }
    }
}

/// The move a permission is about; `None` for one about anything but a subagent.
pub fn child_move(card: &Card) -> Option<Move> {
    let child = card.payload.get("child")?;
    Some(Move::of(
        child.get("move").and_then(Value::as_str).unwrap_or(""),
    ))
}

/// Where a held command would run, where its call named that (`CommandPlace.vue`).
fn place_facts(facts: &mut Vec<AskFact>, program: &Value) {
    let text = |name: &str| program.get(name).and_then(Value::as_str).unwrap_or("");
    let line = match text("in") {
        "" => None,
        "wsl" => Some(worded(&w::NEEDS_QUEUED_IN_WSL_DEFAULT)),
        "windows" => Some(worded(&w::NEEDS_QUEUED_IN_WINDOWS)),
        named => Some(
            match named.strip_prefix("wsl:").filter(|name| !name.is_empty()) {
                Some(distro) => said(&w::NEEDS_QUEUED_IN_WSL, None, &[("distro", Arg::S(distro))]),
                None => said(
                    &w::NEEDS_QUEUED_IN_NAMED,
                    None,
                    &[("environment", Arg::S(named))],
                ),
            },
        ),
    };
    facts.extend(line.map(line_of));
    code_fact(facts, Some(&w::NEEDS_QUEUED_IN_FOLDER), text("cwd"));
}

/// Outside content in the turn, where that is why a subagent's start is asked about; the rest of why is worded for the
/// agent.
pub fn caution_of(kind: CardKind, card: &Card) -> Option<String> {
    let outside = card.text("outside").map(str::trim)?;
    (kind == CardKind::Permission && card.payload.contains_key("child") && !outside.is_empty())
        .then(|| {
            let asked = worded(&w::CHAT_CHAT_CHILD_AGENT_ASK_OUTSIDE);
            format!("{asked} {outside}.")
        })
}

/// What the edit a permission holds would change, off the step it is about: asked before it is made, so a yes is to the
/// change rather than to a file's name.
fn change_of(row: &TranscriptRow, card: &Card) -> Option<String> {
    let call = card.text("call")?;
    let step = row.tools.iter().flatten().find(|tool| tool.id == call)?;
    let mut builder = Builder::default();
    for piece in step.content.iter().flatten() {
        if let ToolContent::Diff {
            old_text, new_text, ..
        } = piece
        {
            changes(
                &mut builder,
                &diff_lines(old_text.as_deref().unwrap_or(""), new_text),
            );
        }
    }
    Some(builder.finish().text).filter(|text| !text.trim().is_empty())
}

fn document_of(shown: &Value) -> Option<AskDocument> {
    let text = |name: &str| shown.get(name).and_then(Value::as_str);
    let written = text("markdown").filter(|written| !written.trim().is_empty())?;
    let mut words = plain(plan_parts(written).1);
    if shown.get("truncated").and_then(Value::as_bool) == Some(true) {
        words.push_str("\n…");
    }
    Some(AskDocument {
        title: text("title").unwrap_or("").to_owned(),
        text: words,
    })
}

/// Markdown as the words it reads as: a list's marks are followed by a space, for they stand at no tab stop here.
pub fn plain(text: &str) -> String {
    let words = crate::render::markdown(text).text;
    let words = words.replace(".\t", ". ").replace('\t', "  ");
    words.trim().to_owned()
}

/// The amount a card purchase is for: "23.40 EUR".
pub fn money(card: &Card) -> String {
    let currency = offer_text(card, "currency").to_ascii_uppercase();
    format!("{} {currency}", offer_text(card, "amount"))
}

fn fact(facts: &mut Vec<AskFact>, label: &Word, value: &str) {
    if !value.trim().is_empty() {
        facts.push(AskFact {
            label: Some(worded(label)),
            value: value.trim().to_owned(),
            code: false,
        });
    }
}

fn code_fact(facts: &mut Vec<AskFact>, label: Option<&Word>, value: &str) {
    if !value.trim().is_empty() {
        facts.push(AskFact {
            label: label.map(worded),
            value: value.trim().to_owned(),
            code: true,
        });
    }
}

/// A fact that is a sentence by itself.
fn line_of(value: String) -> AskFact {
    AskFact {
        label: None,
        value,
        code: false,
    }
}

fn worded(word: &Word) -> String {
    said(word, None, &[])
}
