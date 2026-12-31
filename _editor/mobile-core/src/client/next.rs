//! What a conversation's next message starts from (`composer/next/composerNext.ts`). A large chat gone cold reads its whole
//! context again, so the sandbox clears old tool output from it by itself, and a person may ask for all of it or a fresh
//! start instead. The sandbox judges the ways; it is asked only where the roster says there may be a choice, since it reads
//! the whole session to answer.

use super::Client;
use super::daemon::Way;
use super::link::now;
use crate::bridge::{NextMessage, NextStart, NextWay, Outcome};
use crate::wire::act::{HandoffOffer, NEXT_MESSAGE, NextMessage as Measured};
use crate::wire::agents::{AgentSummary, FreshPays};
use crate::wire::endpoint::query;

/// How long past its clock a cache is taken to be cold: an expiry edge stays whole.
const COLD_GRACE_MS: i64 = 30_000;
/// The longest a cache the sandbox keeps a clock for lives: past it, a chat whose clock is gone is cold whatever it was.
const LONGEST_CACHE_MS: i64 = 60 * 60_000;
/// The context over which a chat on a runner is trimmed once cold. Its card never says that a fresh start pays.
const CARRY_UNDER: f64 = 100_000.0;

/// When the cache the next message would read is gone. At once, where a pick of another account or model leaves it behind.
fn cold_at(summary: &AgentSummary) -> i64 {
    let gone = match &summary.prompt_cache {
        None => summary.updated_at.0 + LONGEST_CACHE_MS,
        Some(cache) if cache.left.is_some() => return 0,
        Some(cache) => cache.at.0 + cache.ttl_ms,
    };
    gone + COLD_GRACE_MS
}

/// Whether to ask the sandbox now, and when to look again where only the clock is missing.
fn due(summary: &AgentSummary, now: i64) -> (bool, Option<i64>) {
    if summary.turn_in_flight() {
        return (false, None);
    }
    let on_runner = summary.runner.is_some()
        && summary
            .context_tokens
            .is_some_and(|held| held > CARRY_UNDER);
    if summary.fresh_pays.is_none() && !on_runner {
        return (false, None);
    }
    let cold = cold_at(summary);
    let again = (cold > now).then_some(cold);
    (
        again.is_none() || summary.fresh_pays == Some(FreshPays::Now),
        again,
    )
}

/// The sandbox's answer as the composer says it, the ways in the web's one order. None where it names no other way on.
fn next(offer: &HandoffOffer, cold: bool) -> Option<NextMessage> {
    let start = |way, tokens| NextStart {
        way,
        tokens,
        cleared: None,
        summarized: false,
    };
    let carry = (offer.carry.as_ref()).map(|carry| start(NextWay::Carry, carry.tokens));
    let trim = offer.trim.as_ref().map(|trim| NextStart {
        cleared: Some(trim.cleared),
        ..start(NextWay::Trim, Some(trim.tokens))
    });
    let fresh = offer.summary.as_ref().map(|summary| NextStart {
        summarized: summary.reads.is_some(),
        ..start(NextWay::Fresh, Some(summary.tokens))
    });
    let ways: Vec<NextStart> = [carry, trim, fresh].into_iter().flatten().collect();
    let suggested = match offer.suggested.as_str() {
        "trim" => NextWay::Trim,
        "summary" => NextWay::Fresh,
        _ => NextWay::Carry,
    };
    (ways.len() > 1).then_some(NextMessage {
        suggested,
        ways,
        cold: cold || offer.trim.is_some(),
    })
}

impl Client {
    pub(super) async fn next_message(&self, agent: &str) -> Outcome {
        let none = Outcome::NextMessage {
            next: None,
            again_at: None,
        };
        let Ok(sandbox) = self.open_sandbox().await else {
            return none;
        };
        let all = self.roster(&sandbox);
        let Some(summary) = all.iter().find(|summary| summary.id == agent) else {
            return none;
        };
        let (ask, again) = due(summary, now().0);
        let named = query(&[("conversationId", Some(agent.to_owned()))]);
        let path = format!("{}{named}", NEXT_MESSAGE.path);
        // A sandbox older than the question, or out of reach, offers no choice.
        let offer = match ask {
            true => (self.get::<Measured>(&sandbox, Way::Held, &path).await)
                .ok()
                .and_then(|measured| measured.offer),
            false => None,
        };
        Outcome::NextMessage {
            next: offer.and_then(|offer| next(&offer, again.is_none())),
            again_at: again.map(|at| at as f64),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::agents::PromptCache;
    use crate::wire::lenient::True;
    use serde_json::json;

    const HOUR: i64 = 60 * 60_000;

    fn large(pays: Option<FreshPays>) -> AgentSummary {
        let mut summary = super::super::tests::agent("cnv_1", "idle");
        summary.updated_at.0 = 1_000 * HOUR;
        summary.fresh_pays = pays;
        summary.prompt_cache = Some(PromptCache {
            at: summary.updated_at,
            ttl_ms: 5 * 60_000,
            left: None,
        });
        summary
    }

    #[test]
    fn a_large_chat_is_asked_about_at_once_and_a_middling_one_only_once_it_is_cold() {
        let at = 1_000 * HOUR;
        let cold = at + 5 * 60_000 + COLD_GRACE_MS;
        assert_eq!(due(&large(None), at + HOUR), (false, None));
        assert_eq!(due(&large(Some(FreshPays::Now)), at), (true, Some(cold)));
        assert_eq!(due(&large(Some(FreshPays::Cold)), at), (false, Some(cold)));
        assert_eq!(due(&large(Some(FreshPays::Cold)), cold), (true, None));
        // Another account picked has no cache of it.
        let mut moved = large(Some(FreshPays::Cold));
        moved.prompt_cache.as_mut().unwrap().left = Some(True);
        assert_eq!(due(&moved, at), (true, None));
        // With no clock it is cold an hour after its last word.
        let mut clockless = large(Some(FreshPays::Cold));
        clockless.prompt_cache = None;
        assert_eq!(due(&clockless, at).1, Some(at + HOUR + COLD_GRACE_MS));
        // One on a runner is trimmed there, though its card says nothing of a fresh start.
        let mut away = large(None);
        away.runner = Some("rig".into());
        away.context_tokens = Some(120_000.0);
        assert_eq!(due(&away, cold), (true, None));
        away.status = serde_json::from_value(json!("running")).unwrap();
        assert_eq!(due(&away, cold), (false, None));
    }

    #[test]
    fn the_ways_stand_in_one_order_whatever_is_suggested() {
        let offer: HandoffOffer = serde_json::from_value(json!({
            "suggested": "trim", "basis": "size",
            "carry": { "tokens": 312_000 },
            "trim": { "tokens": 96_000, "cleared": 41 },
            "summary": { "tokens": 14_000 },
        }))
        .unwrap();
        let said = next(&offer, false).unwrap();
        assert_eq!((said.suggested, said.cold), (NextWay::Trim, true));
        let ways: Vec<_> = (said.ways.iter())
            .map(|one| (one.way, one.tokens, one.cleared, one.summarized))
            .collect();
        assert_eq!(
            ways,
            [
                (NextWay::Carry, Some(312_000.0), None, false),
                (NextWay::Trim, Some(96_000.0), Some(41), false),
                (NextWay::Fresh, Some(14_000.0), None, false),
            ]
        );
        let one: HandoffOffer =
            serde_json::from_value(json!({ "suggested": "carry", "basis": "size", "carry": {} }))
                .unwrap();
        assert_eq!(next(&one, true), None);
    }
}
