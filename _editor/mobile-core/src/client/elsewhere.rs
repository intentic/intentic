//! What waits on the person where no card of this conversation's own rows can say it, as the web's dock lists it after its
//! cards (`models/conversations/panel/pendingAsks.ts`): the needs the agent raised and went on without, the
//! conversations calling the person through its card, and the cards of other conversations its last reply pointed at. Read
//! off the roster, so a card answered anywhere leaves the list with the roster's next word.

use crate::bridge::AskElsewhere;
use crate::wire::agents::{AgentSummary, LeftOpenCard, NeedSummary};
use crate::wire::lanes::fold;

/// A gate's ask, kept as a need: its card is drawn by the conversation it was asked in, and by nothing else.
const GATE: &str = "asked";

/// `maintains`: this reader may answer needs.
pub(super) fn elsewhere(
    summary: &AgentSummary,
    all: &[AgentSummary],
    maintains: bool,
) -> Vec<AskElsewhere> {
    let raised = summary
        .needs
        .iter()
        .flatten()
        .filter(|need| maintains && is_open(need) && need.kind != GATE);
    // The very ones that put its card in Attention, by the board's own fold and no rule of this list's.
    let live: Vec<AgentSummary> = all
        .iter()
        .filter(|one| one.archived_at.is_none())
        .cloned()
        .collect();
    let calling = fold(&live).callers.remove(&summary.id).unwrap_or_default();
    let callers = all.iter().filter(|one| calling.contains(&one.id));
    let left = summary
        .left_open
        .as_ref()
        .filter(|_| !super::left::is_writing(summary));
    let cards = left.into_iter().flat_map(|left| &left.items);
    let mut asks: Vec<AskElsewhere> = Vec::new();
    for ask in raised
        .map(|need| need_of(&summary.id, need))
        .chain(callers.map(chat_of))
        .chain(
            cards.filter_map(|item| pointed_at(item.card.as_ref()?, all, &summary.id, maintains)),
        )
    {
        // One ask, whichever way it was come by.
        if !asks
            .iter()
            .any(|one| one.agent == ask.agent && one.need == ask.need)
        {
            asks.push(ask);
        }
    }
    asks
}

/// The cards of its own this conversation waits with that none of its rows held here has (`unloadedAskOf`): a gate's ask is
/// kept as a need under its card's id, `carded` those the rows have, answered or not.
pub(super) fn above(summary: &AgentSummary, carded: &[String]) -> Vec<AskElsewhere> {
    let mine = summary.needs.iter().flatten();
    mine.filter(|need| need.kind == GATE && is_open(need) && !carded.contains(&need.id))
        .map(|need| AskElsewhere {
            above: true,
            ..need_of(&summary.id, need)
        })
        .collect()
}

/// The card another conversation waits with, or the way to that conversation where only it draws the card; none once it is
/// answered, or where this reader is not shown it.
fn pointed_at(
    card: &LeftOpenCard,
    all: &[AgentSummary],
    from: &str,
    maintains: bool,
) -> Option<AskElsewhere> {
    let there = all.iter().find(|one| one.id == card.conversation_id)?;
    let need = there
        .needs
        .iter()
        .flatten()
        .find(|need| Some(&need.id) == card.need.as_ref() && is_open(need));
    match need {
        Some(need) if need.kind != GATE => maintains.then(|| need_of(&there.id, need)),
        // A gate's ask outlives its turn, and then nothing else on the roster says that conversation waits.
        gated => {
            (there.id != from && (gated.is_some() || there.awaiting_user())).then(|| chat_of(there))
        }
    }
}

fn is_open(need: &NeedSummary) -> bool {
    need.status == "open" || need.status == "working"
}

fn need_of(agent: &str, need: &NeedSummary) -> AskElsewhere {
    AskElsewhere {
        agent: agent.to_owned(),
        need: Some(need.id.clone()),
        title: Some(need.title.clone()),
        above: false,
    }
}

fn chat_of(there: &AgentSummary) -> AskElsewhere {
    AskElsewhere {
        agent: there.id.clone(),
        need: None,
        title: there.title.clone(),
        above: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn agent(id: &str, extra: Value) -> AgentSummary {
        let mut card = json!({
            "id": id, "title": format!("The {id} one"), "status": "landed", "provider": "claude", "harness": "native", "updatedAt": 1,
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
        });
        for (key, value) in extra.as_object().unwrap() {
            card[key] = value.clone();
        }
        serde_json::from_value(card).unwrap()
    }

    fn asking(what: &str) -> Value {
        let mut attention = json!({"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false});
        attention[what] = true.into();
        attention
    }

    fn need(id: &str, kind: &str, status: &str) -> Value {
        json!({"id": id, "kind": kind, "title": format!("Give {id}"), "status": status})
    }

    fn pointing(cards: Value) -> AgentSummary {
        let items: Vec<Value> = cards
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(at, card)| json!({"id": format!("i{at}"), "text": "answer that card", "kind": "owner", "card": card}))
            .collect();
        agent(
            "a",
            json!({"leftOpen": {"at": 1, "run": "r1", "items": items}}),
        )
    }

    /// Each as `agent`, or `agent/need`.
    fn named(asks: &[AskElsewhere]) -> Vec<String> {
        asks.iter()
            .map(|ask| match &ask.need {
                Some(need) => format!("{}/{need}", ask.agent),
                None => ask.agent.clone(),
            })
            .collect()
    }

    #[test]
    fn a_card_asked_further_up_than_the_rows_held_is_listed_until_a_row_has_it() {
        let me = agent(
            "a",
            json!({"needs": [need("n1", "asked", "open"), need("n2", "asked", "met"), need("n3", "secret", "open")]}),
        );
        let asks = above(&me, &[]);
        assert_eq!(named(&asks), ["a/n1"]);
        assert!(asks[0].above);
        assert!(above(&me, &["n1".to_owned()]).is_empty());
    }

    #[test]
    fn needs_it_went_on_without_and_whoever_calls_through_its_card() {
        let raised = json!({"needs": [need("n1", "secret", "open"), need("n2", "grant", "working"), need("n3", "secret", "met"), need("n4", "asked", "open")]});
        let me = agent("a", raised);
        let child = |id: &str, asks: &str| {
            agent(
                id,
                json!({"startedBy": "agent:a", "status": "awaiting", "attention": asking(asks)}),
            )
        };
        let mut gone = child("c3", "permission");
        gone.archived_at = Some(crate::wire::Millis(5));
        // A subagent's subagent, with a need and no card up: on 2026-12-28 nine of these left "Needs you" over an empty chat.
        let mut deep = agent(
            "c4",
            json!({"startedBy": "agent:c1", "needs": [need("n5", "asked", "open")]}),
        );
        deep.attention.need = Some(true);
        let all = [
            me.clone(),
            child("c1", "permission"),
            child("c2", "question"),
            gone,
            agent(
                "other",
                json!({"status": "awaiting", "attention": asking("permission")}),
            ),
            deep,
        ];
        let asks = elsewhere(&me, &all, true);
        assert_eq!(named(&asks), ["a/n1", "a/n2", "c1", "c2", "c4"]);
        // What its parent can answer, the parent does, while it is at work.
        let mut working = me.clone();
        working.status = crate::wire::agents::AgentStatus::Running;
        let busy = [working, child("c1", "permission"), child("c2", "question")];
        assert_eq!(named(&elsewhere(&me, &busy, false)), ["c1"]);
        assert_eq!(asks[0].title.as_deref(), Some("Give n1"));
        assert_eq!(asks[2].title.as_deref(), Some("The c1 one"));
        // A reader who may not answer a need is not asked to.
        assert_eq!(named(&elsewhere(&me, &all, false)), ["c1", "c2", "c4"]);
    }

    #[test]
    fn the_cards_the_last_reply_pointed_at_while_they_wait() {
        let me = pointing(json!([
            {"conversationId": "b", "need": "n1"}, {"conversationId": "b", "need": "n1"}, {"conversationId": "c"},
            {"conversationId": "d", "need": "n9"}, {"conversationId": "e"}, {"conversationId": "gone", "need": "n2"},
        ]));
        let b = |status: &str| agent("b", json!({"needs": [need("n1", "secret", status)]}));
        let c = agent("c", json!({"status": "awaiting"}));
        // A gate's ask is answered in the conversation it was asked in, after its turn too.
        let d = agent("d", json!({"needs": [need("n9", "asked", "open")]}));
        let quiet = agent("e", json!({}));
        let all = [me.clone(), b("open"), c.clone(), d, quiet.clone()];
        assert_eq!(named(&elsewhere(&me, &all, true)), ["b/n1", "c", "d"]);
        // Answered, in either: gone.
        let all = [me.clone(), b("met"), agent("c", json!({})), quiet];
        assert!(elsewhere(&me, &all, true).is_empty());
        // The turn under way says at its end what it asks.
        let mut writing = me.clone();
        writing.status = crate::wire::agents::AgentStatus::Running;
        assert!(elsewhere(&writing, &[b("open"), c], true).is_empty());
    }
}
