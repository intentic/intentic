//! What a notification reads and says with nothing open (redesign area 7): one agent's card, fresh from its daemon,
//! so the notification can offer what the card would; and a Reply that answers no card, said to the agent as a
//! message. Both reach any sandbox the way an answer does ([`Client::on_daemon`]), from a core a notification just
//! started too.

use super::Client;
use crate::bridge::Outcome;
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::act::{MessageReceipt, SEND, SendMessage};
use crate::wire::agents::{AGENT, AgentSummary};

impl Client {
    /// `agent`'s card in `sandbox` (`Request::NotifyCard`): the one card, or none when the daemon has no such agent or
    /// it is archived.
    pub(super) async fn notify_card(
        &self,
        sandbox: String,
        agent: String,
    ) -> Result<Outcome, SessionError> {
        let path = AGENT.path_with(&[("id", &agent)]);
        let read: Result<AgentSummary, SessionError> = self
            .on_daemon(&sandbox, |base, token| {
                let url = format!("{base}{path}");
                async move {
                    self.http
                        .json::<AgentSummary>(
                            reqwest::Method::GET,
                            &url,
                            Auth::Bearer(&token),
                            &[],
                            None::<&()>,
                        )
                        .await
                        .map(|answer| answer.value)
                }
            })
            .await;
        let summary = match read {
            Ok(summary) => summary,
            Err(SessionError::Http(HttpError::Status { status: 404, .. })) => {
                return Ok(Outcome::Cards { cards: Vec::new() });
            }
            Err(error) => return Err(error),
        };
        let me: Option<String> = self.stored(|store| store.get(super::EMAIL));
        Ok(Outcome::Cards {
            cards: super::board::cards(&[summary], me.as_deref()),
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
            message_id: Some(super::act::uuid()),
            // As act.rs sends it: a conversation cleared since the notification is opened again by the reply.
            isolated: (self.assistant(&sandbox).as_ref() == Some(&agent)).then_some(true),
            ..SendMessage::default()
        };
        let _: MessageReceipt = self
            .on_daemon(&sandbox, |base, token| {
                let url = format!("{base}{}", SEND.path);
                let message = &message;
                async move {
                    self.http
                        .json::<MessageReceipt>(
                            reqwest::Method::POST,
                            &url,
                            Auth::Bearer(&token),
                            &[],
                            Some(message),
                        )
                        .await
                        .map(|answer| answer.value)
                }
            })
            .await?;
        Ok(Outcome::Sent {
            agent,
            queued: false,
        })
    }
}
