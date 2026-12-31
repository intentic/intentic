//! Acting on agents: what a message and a card's answer are to the daemon, stopping a running turn, and what
//! a board card's menu does. Sending is outbox.rs's.

use super::Client;
use super::daemon::Way;
use super::id_words::{LETTERS, WORDS};
use crate::bridge::{
    AgentHit, CardAnswer, CheckKind, NextWay, OfferKind, Outcome, PermissionDecision, SendOptions,
};
use crate::net::HttpError;
use crate::session::SessionError;
use crate::wire::Endpoint;
use crate::wire::act::{
    ARCHIVE, ARCHIVED, AUTO_APPROVE, AgentAutoApprove, AgentIds, AgentReact, AgentRename,
    AgentSearchResult, AgentStopFamily, AgentStopWatching, AgentsArchived, AgentsMoved,
    AgentsRemoved, AutoApproved, Decision, FamilyStopped, FreshKind, FreshOf, FromBranch,
    ModelPick, NEW_TOPIC, PURGE, Placement, REACT, RENAME, Reply, SEARCH, STOP, STOP_FAMILY,
    STOP_WATCHING, SendMessage, StopAnswer, StopResult, StopTurn, UNARCHIVE, search_query,
};
use crate::wire::agents::{AgentSummary, AgentsList};
use crate::wire::lenient::True;
use crate::wire::session_acts::AgentId;
use crate::wire::transcript::TranscriptRow;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

/// A message kept until the daemon takes it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Outgoing {
    pub(super) agent: String,
    pub(super) message_id: String,
    pub(super) text: String,
    pub(super) attachments: Vec<String>,
    /// A fork's first send (area 4): kept with it, so a resend still says where it was cut from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) fork_of: Option<crate::wire::act::ForkOf>,
    /// The composer's choices; absent in what an older app kept.
    #[serde(default)]
    pub(super) options: SendOptions,
}

impl Outgoing {
    /// Its row, until the daemon's copy comes.
    pub(super) fn row(&self) -> TranscriptRow {
        serde_json::from_value(serde_json::json!({
            "role": "user",
            "text": self.text,
            "messageId": self.message_id,
            "attachments": self.attachments,
        }))
        .expect("a message is a row")
    }

    /// When it goes, for its place among the messages that wait: 0 as soon as it can, else the moment it is booked for,
    /// and last where that is the end of another agent's work, which nobody knows.
    pub(super) fn goes(&self) -> u64 {
        if self.options.send_after.is_some() {
            return u64::MAX;
        }
        booked_for(&self.options).unwrap_or(0)
    }
}

/// The moment the composer booked, where it is one.
fn booked_for(options: &SendOptions) -> Option<u64> {
    options
        .send_at
        .filter(|at| at.is_finite() && *at > 0.0)
        .map(|at| at as u64)
}

/// The id of a conversation started here, as the web client draws one (`conversation-ids.ts` newConversationId): a word
/// and four more characters, `otter-k7mq`. It is the agent's branch and folder, and the name its card wears before it
/// has a title. Until 2026-12-28 it was a UUID here.
pub(crate) fn conversation_id() -> Result<String, SessionError> {
    let mut id = format!("{}-", WORDS[below(WORDS.len())?]);
    for _ in 0..4 {
        id.push(char::from(LETTERS[below(LETTERS.len())?]));
    }
    Ok(id)
}

/// One of the numbers from 0 up to `bound`, each as likely as another: a draw past the last whole run of them is drawn
/// again.
fn below(bound: usize) -> Result<usize, SessionError> {
    let bound = bound as u64;
    let limit = (1 << 32) / bound * bound;
    loop {
        let mut bytes = [0u8; 4];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| no_randomness())?;
        let drawn = u64::from(u32::from_be_bytes(bytes));
        if drawn < limit {
            return Ok((drawn % bound) as usize);
        }
    }
}

fn no_randomness() -> SessionError {
    SessionError::Http(HttpError::Network(
        "the system has no randomness to give".into(),
    ))
}

/// A random (version 4) UUID, the id shape the web client gives messages.
pub(crate) fn uuid() -> Result<String, SessionError> {
    uuid_of(|bytes| SystemRandom::new().fill(bytes).is_ok())
}

/// The id `random` fills. With no randomness there is none: two messages under one id are one to the daemon, and the
/// second would be lost.
fn uuid_of(random: impl FnOnce(&mut [u8]) -> bool) -> Result<String, SessionError> {
    let mut bytes = [0u8; 16];
    if !random(&mut bytes) {
        return Err(no_randomness());
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

impl Client {
    pub(super) async fn open_sandbox(&self) -> Result<String, SessionError> {
        self.state()
            .await
            .open
            .clone()
            .ok_or(SessionError::NoAddress)
    }

    /// Posts to a route of the open `sandbox`'s daemon.
    pub(super) async fn call<O: serde::de::DeserializeOwned>(
        &self,
        sandbox: &str,
        path: &str,
        body: &impl Serialize,
    ) -> Result<O, SessionError> {
        self.post(sandbox, Way::Held, path, body).await
    }

    pub(super) async fn stop(&self, agent: String) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let run = self.conversation(&agent).and_then(|rows| {
            rows.lock()
                .ok()
                .and_then(|held| held.run().map(str::to_owned))
        });
        let stop = match run {
            Some(run) => StopTurn::Run {
                conversation_id: agent,
                run,
            },
            None => StopTurn::Live {
                conversation_id: agent,
                live: True,
            },
        };
        let _: StopResult = self.call(&sandbox, STOP.path, &stop).await?;
        Ok(Outcome::Done)
    }
}

/// The daemon's message for what the outbox kept, with Auto's `pick` (when it made one) in place of the model picks.
/// Pure. The choices read only from a conversation's first message ride every send: the daemon ignores them after it.
pub(super) fn message_for(outgoing: &Outgoing, pick: Option<ModelPick>) -> SendMessage {
    let options = &outgoing.options;
    let some = |list: &Vec<String>| (!list.is_empty()).then(|| list.clone());
    let starts_elsewhere = options.from_branch.is_some() || options.from_copy.is_some();
    let mut message = SendMessage {
        prompt: outgoing.text.clone(),
        conversation_id: Some(outgoing.agent.clone()),
        message_id: Some(outgoing.message_id.clone()),
        attachments: some(&outgoing.attachments),
        mentions: some(&options.mentions),
        provider: options.provider.clone(),
        model: options.model.clone(),
        effort: options.effort.clone(),
        thinking: options.thinking,
        fast: options.fast,
        harness: options
            .harness
            .as_ref()
            .and_then(|harness| serde_json::from_value(serde_json::json!(harness)).ok()),
        account: options.account.clone(),
        account_picked: options.account.as_ref().map(|_| true),
        acts_as: options.acts_as.clone(),
        // A start from a branch or another agent's copy needs a private copy of its own.
        isolated: if starts_elsewhere {
            Some(true)
        } else {
            options.isolated
        },
        placement: options.runner.clone().map(|id| Placement::Runner { id }),
        private: options.private,
        conversation_auto_land: options.lands,
        from_branch: options.from_branch.as_ref().map(|start| FromBranch {
            repo: start.repo.clone(),
            branch: start.branch.clone(),
        }),
        fresh_of: options
            .from_copy
            .clone()
            .filter(|_| options.from_branch.is_none())
            .map(|conversation_id| FreshOf {
                conversation_id,
                kind: match options.check {
                    Some(CheckKind::Review) => FreshKind::Review,
                    Some(CheckKind::Test) => FreshKind::Test,
                    None => FreshKind::Ask,
                },
            }),
        send_at: booked_for(options),
        send_at_reopen: (options.send_at_reopen && booked_for(options).is_some()).then_some(True),
        send_after: options.send_after.clone(),
        send_after_turn: (options.send_after.is_some() && options.send_after_turn).then_some(True),
        start_fresh: (options.next_way == Some(NextWay::Fresh)).then_some(True),
        carry_whole: (options.next_way == Some(NextWay::Carry)).then_some(True),
        fork_of: outgoing.fork_of.clone(),
        ..SendMessage::default()
    };
    if let Some(pick) = pick {
        message.provider = Some(pick.provider);
        message.model = Some(pick.model);
        message.effort = pick.effort.or(message.effort);
        message.account = pick.account;
        message.account_picked = None;
        message.auto_picked = Some(true);
    }
    message
}

// Area 1 (board & navigation): acting on agents by id.
impl Client {
    /// Posts `input` to `endpoint` the way oRPC's OpenAPI handler reads it: each `{name}` of the path filled from the
    /// input's field of that name, which leaves the body.
    pub(super) async fn post_input<O: serde::de::DeserializeOwned>(
        &self,
        sandbox: &str,
        endpoint: Endpoint,
        input: &impl Serialize,
    ) -> Result<O, SessionError> {
        let (path, body) = path_and_body(endpoint, input)?;
        self.call(sandbox, &path, &body).await
    }

    pub(super) async fn read<O: serde::de::DeserializeOwned>(
        &self,
        sandbox: &str,
        path_and_query: &str,
    ) -> Result<O, SessionError> {
        self.get(sandbox, Way::Held, path_and_query).await
    }

    /// The cards a write answered with, put on the kept board in place of what they were.
    fn cards_answered(&self, sandbox: &str, answered: Vec<AgentSummary>) {
        self.board_patched(sandbox, |board| {
            for card in answered {
                match board.iter_mut().find(|held| held.id == card.id) {
                    Some(held) => *held = card,
                    None => board.push(card),
                }
            }
        });
    }

    pub(super) async fn archive(&self, agents: Vec<String>) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let answer: AgentsArchived = self
            .post_input(&sandbox, ARCHIVE, &AgentIds { ids: agents })
            .await?;
        let moved: Vec<String> = answer.moved.iter().map(|card| card.id.clone()).collect();
        self.board_patched(&sandbox, |board| {
            board.retain(|card| !moved.contains(&card.id))
        });
        Ok(match answer.failed.first() {
            Some(refused) if moved.is_empty() => Outcome::Failed {
                message: refused.reason.clone(),
                code: Some("ARCHIVE_REFUSED".into()),
            },
            None if moved.is_empty() => Outcome::Failed {
                message: "nothing to archive".into(),
                code: Some("NOTHING_TO_ARCHIVE".into()),
            },
            _ => Outcome::Done,
        })
    }

    pub(super) async fn restore(&self, agents: Vec<String>) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let answer: AgentsMoved = self
            .post_input(&sandbox, UNARCHIVE, &AgentIds { ids: agents })
            .await?;
        let moved = answer
            .moved
            .into_iter()
            .map(|mut card| {
                card.archived_at = None;
                card
            })
            .collect();
        self.cards_answered(&sandbox, moved);
        Ok(Outcome::Done)
    }

    pub(super) async fn rename(
        &self,
        agent: String,
        title: String,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let title: String = title.trim().chars().take(80).collect();
        let card: AgentSummary = self
            .post_input(&sandbox, RENAME, &AgentRename { id: agent, title })
            .await?;
        self.cards_answered(&sandbox, vec![card]);
        Ok(Outcome::Done)
    }

    pub(super) async fn new_topic(&self, agent: String) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let _: serde::de::IgnoredAny = self
            .post_input(&sandbox, NEW_TOPIC, &AgentId { id: agent })
            .await?;
        Ok(Outcome::Done)
    }

    pub(super) async fn react(
        &self,
        agent: String,
        emoji: String,
        on: bool,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let card: AgentSummary = self
            .post_input(
                &sandbox,
                REACT,
                &AgentReact {
                    id: agent,
                    emoji,
                    on,
                },
            )
            .await?;
        self.cards_answered(&sandbox, vec![card]);
        Ok(Outcome::Done)
    }

    pub(super) async fn auto_approve(
        &self,
        agents: Vec<String>,
        on: bool,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let answer: AutoApproved = self
            .post_input(
                &sandbox,
                AUTO_APPROVE,
                &AgentAutoApprove { ids: agents, on },
            )
            .await?;
        self.cards_answered(&sandbox, answer.agents);
        Ok(Outcome::Done)
    }

    pub(super) async fn stop_family(&self, agent: String) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let stopped: FamilyStopped = self
            .post_input(
                &sandbox,
                STOP_FAMILY,
                &AgentStopFamily {
                    id: agent,
                    run: None,
                },
            )
            .await?;
        Ok(Outcome::FamilyStopped {
            turn: stopped.turn,
            agents: stopped.agents,
            runs: stopped.runs,
        })
    }

    pub(super) async fn stop_watching(
        &self,
        agent: String,
        watch: Option<String>,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let answer: StopAnswer = self
            .post_input(
                &sandbox,
                STOP_WATCHING,
                &AgentStopWatching {
                    id: agent,
                    watch_id: watch,
                },
            )
            .await?;
        self.cards_answered(&sandbox, vec![answer.card]);
        Ok(Outcome::Done)
    }

    pub(super) async fn search_agents(
        &self,
        query: String,
        match_case: bool,
    ) -> Result<Outcome, SessionError> {
        // The daemon's own floor: two characters besides spaces.
        if query.trim().chars().count() < 2 {
            return Ok(Outcome::AgentHits {
                hits: Vec::new(),
                indexing: false,
            });
        }
        let sandbox = self.open_sandbox().await?;
        let found: AgentSearchResult = self
            .read(
                &sandbox,
                &format!("{}{}", SEARCH.path, search_query(&query, match_case)),
            )
            .await?;
        Ok(Outcome::AgentHits {
            hits: found
                .matches
                .into_iter()
                .map(|hit| AgentHit {
                    id: hit.id,
                    by_user: hit
                        .snippet
                        .as_ref()
                        .is_some_and(|snippet| snippet.speaker == "user"),
                    more: hit
                        .snippet
                        .as_ref()
                        .and_then(|snippet| snippet.messages)
                        .filter(|all| *all > 1)
                        .map(|all| all - 1),
                    snippet: hit.snippet.map(|snippet| snippet.text),
                })
                .collect(),
            indexing: found.indexing,
        })
    }

    pub(super) async fn purge_archive(&self) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let _: AgentsRemoved = self
            .post_input(&sandbox, PURGE, &serde_json::json!({}))
            .await?;
        Ok(Outcome::Done)
    }

    pub(super) async fn archived_agents(&self) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let list: AgentsList = self.read(&sandbox, ARCHIVED.path).await?;
        let me: Option<String> = self.stored(|store| store.get(super::EMAIL));
        Ok(Outcome::Cards {
            cards: super::board::archived(&list.agents, me.as_deref(), self.is_plain(&sandbox)),
        })
    }
}

/// An input's path and body as oRPC's OpenAPI handler reads them: each `{name}` of the path from the field of that
/// name, the rest the JSON body.
pub(super) fn path_and_body(
    endpoint: Endpoint,
    input: &impl Serialize,
) -> Result<(String, serde_json::Value), SessionError> {
    let mut body = serde_json::to_value(input)
        .map_err(|error| SessionError::Http(HttpError::Decode(error.to_string())))?;
    let mut params: Vec<(String, String)> = Vec::new();
    if let Some(fields) = body.as_object_mut() {
        for name in endpoint
            .path
            .split('{')
            .skip(1)
            .filter_map(|rest| rest.split_once('}').map(|(name, _)| name))
        {
            if let Some(serde_json::Value::String(value)) = fields.remove(name) {
                params.push((name.to_owned(), value));
            }
        }
    }
    let pairs: Vec<(&str, &str)> = params
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    Ok((endpoint.path_with(&pairs), body))
}

/// The daemon's reply for `answer`. `approval` is the owner's approval of a payment on the platform, which only a yes on
/// a payment carries.
pub(super) fn reply(answer: CardAnswer, approval: Option<String>) -> Reply {
    match answer {
        CardAnswer::Plan {
            request_id,
            approve,
            feedback,
        } => Reply::Plan {
            request_id,
            approve,
            feedback,
        },
        CardAnswer::Question {
            request_id,
            answers,
            cancelled,
            ..
        } => Reply::Question {
            request_id,
            answers: (!cancelled).then(|| answers.into_iter().collect()),
            attachments: None,
            cancelled: cancelled.then_some(true),
        },
        CardAnswer::Permission {
            request_id,
            decision,
            feedback,
            keep,
        } => Reply::Permission {
            request_id,
            decision: match decision {
                PermissionDecision::Once => Decision::Once,
                PermissionDecision::Always => Decision::Always,
                PermissionDecision::Everything => Decision::Everything,
                PermissionDecision::Deny => Decision::Deny,
            },
            feedback,
            keep: keep.then_some(True),
            child: None,
        },
        CardAnswer::Help {
            request_id,
            terminal: false,
            helped,
        } => Reply::BrowserHelp {
            request_id,
            helped,
            note: None,
        },
        CardAnswer::Help {
            request_id,
            terminal: true,
            helped,
        } => Reply::TerminalHelp {
            request_id,
            helped,
            note: None,
        },
        CardAnswer::Offer {
            request_id,
            offer: OfferKind::Capability,
            accept,
        } => Reply::CapabilityOffer {
            request_id,
            connect: accept,
        },
        CardAnswer::Offer {
            request_id,
            offer: OfferKind::Payment,
            accept,
        } => Reply::PaymentOffer {
            request_id,
            approve: accept,
            approval_id: approval.filter(|_| accept),
        },
        CardAnswer::Offer {
            request_id,
            offer: OfferKind::Card,
            accept,
        } => Reply::CardOffer {
            request_id,
            approve: accept,
            approval_id: approval.filter(|_| accept),
        },
        CardAnswer::Offer {
            request_id,
            offer: OfferKind::Credential,
            accept,
        } => Reply::CredentialOffer {
            request_id,
            approve: accept,
        },
        CardAnswer::Page {
            request_id,
            value,
            cancelled,
        } => Reply::PageAsk {
            request_id,
            value,
            cancelled: cancelled.then_some(true),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_takes_its_fields_out_of_the_body() {
        let (path, body) = path_and_body(
            RENAME,
            &AgentRename {
                id: "crisp basin".into(),
                title: "Fix it".into(),
            },
        )
        .unwrap();
        assert_eq!(path, "/agents/crisp%20basin/rename");
        assert_eq!(body, serde_json::json!({ "title": "Fix it" }));
        let (path, body) = path_and_body(
            ARCHIVE,
            &AgentIds {
                ids: vec!["a".into()],
            },
        )
        .unwrap();
        assert_eq!(path, "/agents/archive");
        assert_eq!(body, serde_json::json!({ "ids": ["a"] }));
    }

    #[test]
    fn names_a_conversation_as_the_web_client_does_by_a_word_and_four_characters() {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..200 {
            let id = conversation_id().unwrap();
            let (word, tail) = id.split_once('-').unwrap();
            assert!(WORDS.contains(&word), "{id}");
            assert_eq!(tail.len(), 4, "{id}");
            assert!(tail.bytes().all(|one| LETTERS.contains(&one)), "{id}");
            seen.insert(word.to_owned());
        }
        // Drawn from the whole list: 200 draws of one word in 560 leave far more than this many apart.
        assert!(seen.len() > 100);
    }

    #[test]
    fn mints_version_4_uuids() {
        let id = uuid().unwrap();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(id, uuid().unwrap());
        assert!(
            uuid_of(|_| false).is_err(),
            "no randomness, no id: all zeros would be every message's"
        );
    }

    fn outgoing(options: SendOptions) -> Outgoing {
        Outgoing {
            agent: "cnv_1".into(),
            message_id: "msg_1".into(),
            text: "Profile the export".into(),
            attachments: vec![".intentic/records/artifacts/attachments/a/shot.png".into()],
            options,
            fork_of: None,
        }
    }

    #[test]
    fn sends_every_choice_the_composer_made() {
        let options = SendOptions {
            mentions: vec!["src/export.ts".into()],
            provider: Some("codex".into()),
            model: Some("gpt-6.1".into()),
            effort: Some("high".into()),
            fast: Some(false),
            harness: Some("codex".into()),
            account: Some("codex-pro".into()),
            acts_as: Some("perf-reviewer".into()),
            runner: Some("build-server".into()),
            private: Some(true),
            lands: Some(false),
            from_branch: Some(crate::bridge::StartBranch {
                repo: "root".into(),
                branch: "feature/annual-copy".into(),
            }),
            send_at: Some(1_765_000_000_000.0),
            send_after: Some("cnv_auth".into()),
            send_after_turn: true,
            send_at_reopen: true,
            next_way: Some(NextWay::Fresh),
            ..SendOptions::default()
        };
        assert_eq!(
            serde_json::to_value(message_for(&outgoing(options), None)).unwrap(),
            serde_json::json!({
                "prompt": "Profile the export",
                "conversationId": "cnv_1",
                "messageId": "msg_1",
                "attachments": [".intentic/records/artifacts/attachments/a/shot.png"],
                "mentions": ["src/export.ts"],
                "agent": "codex",
                "model": "gpt-6.1",
                "effort": "high",
                "fast": false,
                "harness": "codex",
                "account": "codex-pro",
                "accountPicked": true,
                "actsAs": "perf-reviewer",
                "isolated": true,
                "placement": {"kind": "runner", "id": "build-server"},
                "private": true,
                "conversationAutoLand": false,
                "fromBranch": {"repo": "root", "branch": "feature/annual-copy"},
                "sendAt": 1_765_000_000_000u64,
                "sendAfter": "cnv_auth",
                "sendAfterTurn": true,
                "startFresh": true,
                "sendAtReopen": true
            })
        );
    }

    #[test]
    fn goes_as_soon_as_it_can_or_when_it_is_booked_for_or_last_after_another_agents_work() {
        let goes = |send_at: Option<f64>, send_after: Option<&str>| {
            outgoing(SendOptions {
                send_at,
                send_after: send_after.map(Into::into),
                ..SendOptions::default()
            })
            .goes()
        };
        assert_eq!(goes(None, None), 0);
        assert_eq!(goes(Some(0.0), None), 0);
        assert_eq!(goes(Some(1_765_000_000_000.0), None), 1_765_000_000_000);
        assert_eq!(goes(Some(1_765_000_000_000.0), Some("cnv_auth")), u64::MAX);
    }

    #[test]
    fn starts_from_another_agents_copy_as_the_persons_ask() {
        let options = SendOptions {
            from_copy: Some("cnv_stripe".into()),
            ..SendOptions::default()
        };
        let message = message_for(&outgoing(options), None);
        assert_eq!(
            message.fresh_of,
            Some(FreshOf {
                conversation_id: "cnv_stripe".into(),
                kind: FreshKind::Ask
            })
        );
        assert_eq!(message.isolated, Some(true));
        let review = message_for(
            &outgoing(SendOptions {
                from_copy: Some("cnv_stripe".into()),
                check: Some(CheckKind::Review),
                ..SendOptions::default()
            }),
            None,
        );
        assert_eq!(review.fresh_of.unwrap().kind, FreshKind::Review);
        // A plain message names nothing it was not given.
        let plain =
            serde_json::to_value(message_for(&outgoing(SendOptions::default()), None)).unwrap();
        assert_eq!(
            plain.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["attachments", "conversationId", "messageId", "prompt"]
        );
    }

    #[test]
    fn autos_reading_replaces_the_model_picks() {
        let options = SendOptions {
            auto: true,
            provider: Some("claude".into()),
            model: Some("claude-sonnet-5".into()),
            effort: Some("medium".into()),
            ..SendOptions::default()
        };
        let pick = ModelPick {
            provider: "claude".into(),
            model: "claude-opus-5-5".into(),
            effort: None,
            account: Some("acc_max".into()),
        };
        let message = message_for(&outgoing(options.clone()), Some(pick));
        assert_eq!(message.model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(message.effort.as_deref(), Some("medium"));
        assert_eq!(message.account.as_deref(), Some("acc_max"));
        assert_eq!(message.account_picked, None);
        assert_eq!(message.auto_picked, Some(true));
        // No reading: it goes on what it carried, not marked as Auto's.
        let unread = message_for(&outgoing(options), None);
        assert_eq!(unread.model.as_deref(), Some("claude-sonnet-5"));
        assert_eq!(unread.auto_picked, None);
    }

    #[test]
    fn reads_what_an_older_app_kept_in_its_outbox() {
        let kept: Outgoing = serde_json::from_value(serde_json::json!({
            "agent": "cnv_1", "message_id": "msg_1", "text": "Hi", "attachments": []
        }))
        .unwrap();
        assert_eq!(kept.options, SendOptions::default());
    }

    #[test]
    fn answers_a_question_card_in_the_contracts_shape() {
        let answer = CardAnswer::Question {
            request_id: "q1".into(),
            answers: [("Which?".to_owned(), vec!["A".to_owned()])].into(),
            cancelled: false,
            secrets: None,
        };
        assert_eq!(
            serde_json::to_value(reply(answer, None)).unwrap(),
            serde_json::json!({"kind": "question", "requestId": "q1", "answers": {"Which?": ["A"]}})
        );
    }

    #[test]
    fn a_payments_yes_carries_the_owners_approval_and_a_skip_never_does() {
        let offer = |accept| CardAnswer::Offer {
            request_id: "pay_1".into(),
            offer: OfferKind::Payment,
            accept,
        };
        assert_eq!(
            serde_json::to_value(reply(offer(true), Some("wap_1".into()))).unwrap(),
            serde_json::json!({"kind": "payment_offer", "requestId": "pay_1", "approve": true, "approvalId": "wap_1"})
        );
        // A card from a daemon before approvals: the yes it always took.
        assert_eq!(
            serde_json::to_value(reply(offer(true), None)).unwrap(),
            serde_json::json!({"kind": "payment_offer", "requestId": "pay_1", "approve": true})
        );
        assert_eq!(
            serde_json::to_value(reply(offer(false), Some("wap_1".into()))).unwrap(),
            serde_json::json!({"kind": "payment_offer", "requestId": "pay_1", "approve": false})
        );
    }
}
