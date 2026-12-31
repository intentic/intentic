//! A card a turn parked on a person, as the web's transcript draws it (`transcript/cards`, `components/ChatCard.vue`):
//! its glyph, its title, and once settled how it ended in the card's own word (cardStatus.ts) at the far edge; under
//! them what it asks. A live card wears its tone; a settled one drops to the ink of the words around it. The answers
//! themselves are the app's (`CardButtons`), drawn under the row or in the dock over the composer.

use super::asked::{caution_of, child_move, facts_of, money, other_title, other_words};
use super::layout::Context;
use super::row::{HANG, PART_CARD, chevron, cut, folds, glyph, mono};
use crate::render::catalog as w;
use crate::render::words::{Arg, Word};
use crate::render::{
    Builder, META, ROOM_UNDER, SPAN_END, SPAN_SIZE, SPAN_TITLE, SPAN_TONE, TONE_ACCENT,
    TONE_CONTENT, TONE_LINK, TONE_MUTED, TONE_SUBTLE, TONE_SUCCESS, TONE_WARNING,
};
use crate::wire::cards::{Card, CardKind, CardStatus};
use crate::wire::transcript::TranscriptRow;
use serde_json::Value;

const QUESTION_CHARS: usize = 72;

fn field<'a>(value: &'a Value, name: &str) -> Option<&'a str> {
    value.get(name)?.as_str()
}

/// How a settled card ended, and whether that was the thing happening (`true`) or not.
fn status(kind: CardKind, card: &Card) -> Option<(&'static Word, bool)> {
    let night = card.payload.get("night");
    Some(match (kind, &card.status) {
        (_, CardStatus::Pending) => return None,
        (CardKind::Plan, CardStatus::Approved) if night.is_some() => {
            (&w::CHAT_CARD_STATUS_APPROVED_FOR_YOU, true)
        }
        (CardKind::Plan, CardStatus::Approved) => (&w::CHAT_CARD_STATUS_APPROVED, true),
        (CardKind::Plan, CardStatus::Rejected) => (&w::CHAT_CARD_STATUS_KEPT_PLANNING, false),
        (CardKind::Plan, CardStatus::Cancelled) => (&w::CHAT_CARD_STATUS_STOPPED, false),
        (CardKind::Question | CardKind::PageAsk, CardStatus::Answered) => {
            match night.and_then(|night| field(night, "outcome")) {
                Some("picked") => (&w::CHAT_CARD_STATUS_PICKED_FOR_YOU, true),
                Some("saved") => (&w::CHAT_CARD_STATUS_SAVED_FOR_YOU, false),
                _ => (&w::CHAT_CARD_STATUS_ANSWERED, true),
            }
        }
        (CardKind::Question | CardKind::PageAsk, CardStatus::Cancelled) => {
            (&w::CHAT_CARD_STATUS_DISMISSED, false)
        }
        (CardKind::Permission, CardStatus::Allowed) => (&w::CHAT_CARD_STATUS_ALLOWED, true),
        (CardKind::Permission, CardStatus::Always) => (&w::CHAT_CARD_STATUS_ALWAYS_ALLOWED, true),
        (CardKind::Permission, CardStatus::Everything) => {
            (&w::CHAT_CARD_STATUS_EVERYTHING_ALLOWED, true)
        }
        (CardKind::Permission, CardStatus::Denied) => (&w::CHAT_CARD_STATUS_DENIED, false),
        (CardKind::Permission, CardStatus::Cancelled) => (&w::CHAT_CARD_STATUS_STOPPED, false),
        (CardKind::BrowserHelp | CardKind::TerminalHelp, CardStatus::Helped) => {
            (&w::CHAT_CARD_STATUS_HELPED, true)
        }
        (CardKind::BrowserHelp | CardKind::TerminalHelp, CardStatus::Declined) => {
            (&w::CHAT_CARD_STATUS_COULDNT_HELP, false)
        }
        (CardKind::BrowserHelp | CardKind::TerminalHelp, CardStatus::Cancelled) => {
            (&w::CHAT_CARD_STATUS_STOPPED, false)
        }
        (CardKind::CapabilityOffer, _) if card.payload.get("outcome").is_some() => {
            match card
                .payload
                .get("outcome")
                .and_then(|outcome| field(outcome, "outcome"))
            {
                Some("connected") => (&w::SHARED_CONNECTED, true),
                _ => (&w::CHAT_CARD_STATUS_SETUP_DIDNT_FINISH, false),
            }
        }
        (CardKind::CapabilityOffer, CardStatus::Connecting) => return None,
        (CardKind::CardOffer, _) if inner(card, "receipt", "outcome") == "failed" => {
            (&w::CHAT_CARD_STATUS_NO_CARD, false)
        }
        (_, CardStatus::Approved) => (&w::CHAT_CARD_STATUS_APPROVED, true),
        (_, CardStatus::Skipped) => (&w::CHAT_CARD_STATUS_SKIPPED, false),
        (_, CardStatus::Cancelled) => (&w::CHAT_CARD_STATUS_NOT_ANSWERED, false),
        _ => return None,
    })
}

/// A plan's own heading as its title, and the rest as its body (title.ts `planParts`).
pub fn plan_parts(text: &str) -> (Option<&str>, &str) {
    let trimmed = text.trim_start();
    let hashes = trimmed.chars().take_while(|c| *c == '#').count();
    if (1..=6).contains(&hashes) && trimmed[hashes..].starts_with([' ', '\t']) {
        let line_end = trimmed.find('\n').unwrap_or(trimmed.len());
        let title = trimmed[hashes..line_end].trim();
        if !title.is_empty() {
            return (Some(title), trimmed[line_end..].trim_start());
        }
    }
    (None, text)
}

/// Text field `name` of what an offer offers.
pub fn offer_text<'a>(card: &'a Card, name: &str) -> &'a str {
    inner(card, "offer", name)
}

pub fn inner<'a>(card: &'a Card, of: &str, name: &str) -> &'a str {
    card.payload
        .get(of)
        .and_then(|value| field(value, name))
        .unwrap_or("")
}

fn questions_of(card: &Card) -> &[Value] {
    card.payload
        .get("questions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

pub fn title(builder: &mut Builder, kind: CardKind, card: &Card) {
    let offer = |name| Arg::S(offer_text(card, name));
    match kind {
        CardKind::Plan => match card.text("text").and_then(|text| plan_parts(text).0) {
            Some(title) => builder.coded(title),
            None => builder.say(&w::CHAT_CHAT_PLAN_CARD_PROPOSED_PLAN, &[]),
        },
        CardKind::Question => match questions_of(card) {
            [one] => builder.coded(field(one, "question").unwrap_or("").trim()),
            _ => builder.say(&w::CHAT_CHAT_QUESTION_CARD_FEW_QUESTIONS, &[]),
        },
        CardKind::Permission => {
            // A subagent's start is titled by what it is for, the line one such card is told from the next by.
            if let Some(move_) = child_move(card) {
                match inner(card, "child", "task").trim() {
                    "" => builder.say(move_.title, &[]),
                    task => builder.coded(task),
                }
                return;
            }
            builder.coded(
                ["title", "displayName", "toolName"]
                    .iter()
                    .find_map(|name| card.text(name).filter(|text| !text.is_empty()))
                    .unwrap_or(""),
            );
        }
        CardKind::BrowserHelp => builder.say(
            &w::CHAT_CHAT_MESSAGE_VIEW_AGENTS_BROWSER_NEEDS,
            &[("account", Arg::S(card.text("account").unwrap_or("")))],
        ),
        CardKind::TerminalHelp => {
            builder.say(&w::CHAT_CHAT_MESSAGE_VIEW_AGENTS_TERMINAL_NEEDS, &[])
        }
        CardKind::CapabilityOffer => builder.say(
            &w::CHAT_CHAT_MESSAGE_VIEW_ISNT_CONNECTED_YET,
            &[("name", offer("name"))],
        ),
        CardKind::PaymentOffer => builder.say(
            &w::CHAT_CHAT_MESSAGE_VIEW_PAY,
            &[
                ("amountUsd", offer("amountUsd")),
                ("assetName", offer("assetName")),
            ],
        ),
        CardKind::CardOffer => builder.say(
            &w::CHAT_CARD_OFFER_TITLE,
            &[("amount", Arg::S(&money(card)))],
        ),
        CardKind::CredentialOffer => builder.say(
            &w::CHAT_CHAT_MESSAGE_VIEW_RELEASE_TO_AGENT,
            &[("subject", offer("subject"))],
        ),
        CardKind::PageAsk => builder.push(
            card.payload
                .get("page")
                .and_then(|page| field(page, "title"))
                .unwrap_or("Page"),
        ),
        CardKind::Other => match other_title(card) {
            "" => builder.say(&w::CHAT_ASK_DOCK_KIND_OTHER, &[]),
            named => builder.coded(named),
        },
    }
}

/// Writes what became of a payment or a card purchase said yes to; false while nothing has.
fn became(builder: &mut Builder, kind: CardKind, card: &Card) -> bool {
    let receipt = |name| inner(card, "receipt", name);
    match (receipt("outcome"), kind) {
        ("paid", _) if !receipt("amountUsd").is_empty() => builder.say(
            &w::CHAT_CHAT_MESSAGE_VIEW_PAID,
            &[("amount", Arg::S(receipt("amountUsd")))],
        ),
        // The signature left and nobody confirmed it: never "nothing was spent".
        ("uncertain", _) => builder.say(&w::CHAT_CHAT_MESSAGE_VIEW_PAYMENT_UNCERTAIN, &[]),
        ("failed", CardKind::PaymentOffer) => {
            builder.say(&w::CHAT_CHAT_MESSAGE_VIEW_PAYMENT_DIDNT_GO_THROUGH, &[]);
        }
        ("issued", _) => match receipt("last4") {
            "" => builder.say(&w::CHAT_CARD_OFFER_ISSUED_BARE, &[]),
            last4 => builder.say(&w::CHAT_CARD_OFFER_ISSUED, &[("last4", Arg::S(last4))]),
        },
        ("failed", CardKind::CardOffer) => match receipt("reason") {
            "" => builder.say(&w::CHAT_CARD_OFFER_FAILED_BARE, &[]),
            reason => builder.say(&w::CHAT_CARD_OFFER_FAILED, &[("reason", Arg::S(reason))]),
        },
        _ => return false,
    }
    true
}

/// What a yes covers, a line each: what it is in the quiet ink, then its value.
fn fact_lines(body: &mut Builder, kind: CardKind, card: &Card) {
    for fact in facts_of(kind, card) {
        body.line();
        let at = body.utf16();
        if let Some(label) = &fact.label {
            body.toned(label, TONE_SUBTLE);
            body.push("  ");
        }
        if fact.code {
            mono(body, &fact.value);
        } else {
            body.toned(&cut(&fact.value, FACT_CHARS), TONE_MUTED);
        }
        body.span(at, body.utf16(), SPAN_SIZE, META);
    }
}

/// How much of a fact's words the transcript's card gives; the card over the composer has them whole.
const FACT_CHARS: usize = 160;

/// Where a released credential goes, in words.
pub fn lane(lane: &str, kind: &str) -> &'static Word {
    match lane {
        "shell" => &w::CHAT_CARD_STATUS_LANE_SHELL,
        "code" => &w::CHAT_CARD_STATUS_LANE_CODE,
        "browser" => &w::CHAT_CARD_STATUS_LANE_BROWSER,
        "otp" => &w::CHAT_CARD_STATUS_LANE_OTP,
        "gateway" => &w::CHAT_CARD_STATUS_LANE_GATEWAY,
        "ssh" => &w::CHAT_CARD_STATUS_LANE_SSH,
        "mcp" => &w::CHAT_CARD_STATUS_LANE_MCP,
        _ if kind == "capability" => &w::CHAT_CARD_STATUS_LANE_CAPABILITY,
        _ => &w::CHAT_CARD_STATUS_LANE_CREDENTIAL,
    }
}

pub fn card(
    builder: &mut Builder,
    _row: &TranscriptRow,
    kind: CardKind,
    card: &Card,
    context: &Context,
) {
    let payload = Value::Object(card.payload.clone());
    let questions = questions_of(card);
    let settled = status(kind, card);
    let live = card.status.is_pending();
    let icon = match kind {
        CardKind::Plan => glyph::LIST_CHECK,
        CardKind::Question => glyph::COMMENTS,
        CardKind::Permission => glyph::SHIELD,
        CardKind::BrowserHelp => glyph::DESKTOP,
        CardKind::TerminalHelp => glyph::TERMINAL,
        CardKind::CapabilityOffer => glyph::BOLT,
        CardKind::PaymentOffer | CardKind::CardOffer => glyph::CREDIT_CARD,
        CardKind::CredentialOffer => glyph::KEY,
        CardKind::PageAsk => glyph::GLOBE,
        CardKind::Other => glyph::COMMENTS,
    };
    let tone = match (live, kind) {
        (false, _) => TONE_SUBTLE,
        (true, CardKind::Plan) => TONE_LINK,
        (true, _) => TONE_ACCENT,
    };
    let start = builder.utf16();
    builder.icon(icon, tone);
    let at = builder.utf16();
    title(builder, kind, card);
    builder.span(at, builder.utf16(), SPAN_TITLE, 0);
    if let Some((word, done)) = settled {
        builder.push("\t");
        let end = builder.utf16();
        builder.say(word, &[]);
        builder.span(end, builder.utf16(), SPAN_END, 0);
        builder.span(
            end,
            builder.utf16(),
            SPAN_TONE,
            if done { TONE_SUCCESS } else { TONE_SUBTLE },
        );
        builder.span(end, builder.utf16(), SPAN_SIZE, META);
    }
    // A settled card opens only if its question differs from its outcome.
    let mut body = Builder::default();
    match kind {
        CardKind::Plan => {
            let text = card.text("text").map_or("", |text| plan_parts(text).1);
            if !text.trim().is_empty() {
                body.markdown(text);
            }
        }
        CardKind::Question => question_body(&mut body, &payload, questions),
        CardKind::Permission => {
            if let Some(why) = caution_of(kind, card) {
                body.line();
                body.toned(&why, TONE_WARNING);
            }
            // A subagent's reason is worded for the agent.
            let said: &[&str] = if child_move(card).is_some() {
                &["description", "explain"]
            } else {
                &["description", "explain", "reason"]
            };
            for name in said {
                if let Some(text) = card.text(name).filter(|text| !text.trim().is_empty()) {
                    body.line();
                    body.toned(text.trim(), TONE_MUTED);
                }
            }
            fact_lines(&mut body, kind, card);
            if let Some(path) = card.text("path") {
                body.line();
                let at = body.utf16();
                mono(&mut body, path);
                body.span(at, body.utf16(), SPAN_TONE, TONE_SUBTLE);
            }
        }
        CardKind::BrowserHelp | CardKind::TerminalHelp => {
            if let Some(message) = card.text("message").filter(|text| !text.trim().is_empty()) {
                body.markdown(message);
            }
        }
        CardKind::CapabilityOffer | CardKind::PaymentOffer | CardKind::CardOffer => {
            for name in ["description", "why"] {
                muted_line(&mut body, offer_text(card, name));
            }
            fact_lines(&mut body, kind, card);
            let mut came = Builder::default();
            if became(&mut came, kind, card) {
                body.line();
                body.toned(&came.finish().text, TONE_CONTENT);
            }
        }
        CardKind::CredentialOffer => {
            body.styled_say(
                lane(offer_text(card, "lane"), offer_text(card, "kind")),
                TONE_MUTED,
            );
            muted_line(&mut body, offer_text(card, "why"));
            fact_lines(&mut body, kind, card);
        }
        CardKind::PageAsk => {}
        CardKind::Other => {
            if let Some(words) = other_words(card) {
                body.markdown(&words);
            }
        }
    }
    let mut body = body.finish();
    if !live {
        let mut out = Builder::default();
        if !became(&mut out, kind, card) && kind == CardKind::Question {
            answers(&mut out, &payload, questions);
        }
        let out = out.finish();
        let opens = !body.text.trim().is_empty() && body.text != out.text;
        let open = opens && context.is_open(PART_CARD);
        if opens {
            builder.push(" ");
            chevron(builder, open);
            folds(builder, start, PART_CARD);
        }
        if !open {
            body = out;
        }
    }
    builder.hung(start, 2);
    if body.text.trim().is_empty() {
        builder.span(start, builder.utf16(), SPAN_SIZE, 100);
        return;
    }
    builder.room(ROOM_UNDER);
    builder.append(body, HANG);
}

/// A line of a card's own words, muted; nothing for words that are not there.
fn muted_line(body: &mut Builder, text: &str) {
    if !text.trim().is_empty() {
        body.line();
        body.toned(text.trim(), TONE_MUTED);
    }
}

fn picks<'a>(payload: &'a Value, question: &str) -> Vec<&'a str> {
    payload
        .get("answers")
        .and_then(|answers| answers.get(question))
        .and_then(Value::as_array)
        .map(|picks| picks.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

/// Several questions share the title, so each answer names its question.
fn answers(body: &mut Builder, payload: &Value, questions: &[Value]) {
    for question in questions {
        let text = field(question, "question").unwrap_or("");
        let chosen = picks(payload, text);
        if chosen.is_empty() {
            continue;
        }
        if questions.len() > 1 {
            body.line();
            let at = body.utf16();
            body.toned(
                &cut(
                    field(question, "header").unwrap_or(text).trim(),
                    QUESTION_CHARS,
                ),
                TONE_SUBTLE,
            );
            body.span(at, body.utf16(), SPAN_SIZE, META);
        }
        for label in chosen {
            choice(body, label, true, None);
        }
    }
}

/// A question card's questions: each one's words (its header over it where there are several), its options, and once
/// answered what was chosen.
fn question_body(body: &mut Builder, payload: &Value, questions: &[Value]) {
    let several = questions.len() > 1;
    for (index, question) in questions.iter().enumerate() {
        if index > 0 {
            body.push("\n\n");
        }
        let text = field(question, "question").unwrap_or("");
        if several {
            if let Some(header) = field(question, "header").filter(|header| !header.is_empty()) {
                let at = body.utf16();
                body.toned(header, TONE_SUBTLE);
                body.span(at, body.utf16(), SPAN_SIZE, META);
                body.push("\n");
            }
            body.toned(text.trim(), TONE_CONTENT);
        }
        let chosen = picks(payload, text);
        let mut offered = std::collections::HashSet::new();
        for option in question
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let label = field(option, "label").unwrap_or("");
            offered.insert(label);
            choice(
                body,
                label,
                chosen.contains(&label),
                field(option, "description"),
            );
        }
        // A person can answer in their own words.
        for own in chosen {
            if !offered.contains(own) {
                choice(body, own, true, None);
            }
        }
    }
}

fn choice(body: &mut Builder, label: &str, picked: bool, description: Option<&str>) {
    body.line();
    let at = body.utf16();
    body.icon(
        if picked {
            glyph::CHECK_CIRCLE
        } else {
            glyph::CIRCLE
        },
        if picked { TONE_SUCCESS } else { TONE_SUBTLE },
    );
    body.toned(label, if picked { TONE_CONTENT } else { TONE_MUTED });
    if let Some(description) = description.filter(|text| !text.is_empty()) {
        body.toned(" — ", TONE_SUBTLE);
        body.toned(description, TONE_SUBTLE);
    }
    body.span(at, body.utf16(), SPAN_SIZE, META);
    body.hung(at, 2);
}
