//! What a notification reads and says with nothing open (redesign area 7): one agent's card, fresh from its daemon,
//! so the notification can offer what the card would; a Reply that answers no card, said to the agent as a message; and
//! Decline on a live call that rings. Each reaches any sandbox the way an answer does ([`Client::on_daemon`]), from a core a notification just
//! started too.

use super::Client;
use super::daemon::Way;
use crate::bridge::Outcome;
use crate::net::HttpError;
use crate::session::SessionError;
use crate::wire::act::{Accepted, MessageReceipt, SEND, SendMessage};
use crate::wire::agents::{AGENT, AgentSummary};
use crate::wire::push::DECLINE_CALL;

impl Client {
    /// `agent`'s card in `sandbox` (`Request::NotifyCard`), none when the daemon has no such agent or it is archived,
    /// and the words to say it in.
    pub(super) async fn notify_card(
        &self,
        sandbox: String,
        agent: String,
    ) -> Result<Outcome, SessionError> {
        let path = AGENT.path_with(&[("id", &agent)]);
        let read: Result<AgentSummary, SessionError> = self.get(&sandbox, Way::Any, &path).await;
        let summary = match read {
            Ok(summary) => summary,
            Err(SessionError::Http(HttpError::Status { status: 404, .. })) => {
                return Ok(Outcome::Card {
                    card: None,
                    hands_off: false,
                });
            }
            Err(error) => return Err(error),
        };
        let me: Option<String> = self.stored(|store| store.get(super::EMAIL));
        let hands_off = self.runs_hands_off(&sandbox).await;
        Ok(Outcome::Card {
            card: super::board::cards(&[summary], me.as_deref(), hands_off)
                .pop()
                .map(Box::new),
            hands_off,
        })
    }

    /// Says `text` to `agent` in `sandbox` as a message (`Request::NotifyMessage`), under an id of its own.
    pub(super) async fn notify_message(
        &self,
        sandbox: String,
        agent: String,
        text: String,
    ) -> Result<Outcome, SessionError> {
        let message = SendMessage {
            prompt: text,
            conversation_id: Some(agent.clone()),
            message_id: Some(super::act::uuid()?),
            // As act.rs sends it: a conversation cleared since the notification is opened again by the reply.
            isolated: (self.assistant(&sandbox).as_ref() == Some(&agent)).then_some(true),
            ..SendMessage::default()
        };
        let _: MessageReceipt = self.post(&sandbox, Way::Any, SEND.path, &message).await?;
        Ok(Outcome::Sent {
            agent,
            queued: false,
        })
    }

    /// Turns the live call `call` ringing in `sandbox` away (`Request::DeclineCall`). One the daemon no longer has was
    /// answered, or given up, first.
    pub(super) async fn decline_call(
        &self,
        sandbox: String,
        call: String,
    ) -> Result<Outcome, SessionError> {
        let path = DECLINE_CALL.path_with(&[("id", &call)]);
        let told: Result<Accepted, SessionError> = self
            .post(&sandbox, Way::Any, &path, &serde_json::json!({}))
            .await;
        match told {
            Ok(_) | Err(SessionError::Http(HttpError::Status { status: 404, .. })) => {
                Ok(Outcome::Done)
            }
            Err(error) => Err(error),
        }
    }
}
