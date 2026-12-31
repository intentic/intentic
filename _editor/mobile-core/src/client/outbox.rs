//! Sending a message to an agent, through an outbox kept in the store: nothing a person typed is lost, sent twice or sent
//! out of its order. A message carries its own id, and the daemon answers a second send of an id it already took with
//! what became of the first, so the outbox resends blindly after an outage.

use super::Client;
use super::act::{Outgoing, message_for, uuid};
use super::daemon::Way;
use crate::bridge::{Outcome, SendOptions};
use crate::conversation::{Change, Conversation};
use crate::net::{HttpError, refusal_names};
use crate::session::SessionError;
use crate::wire::act::{ChatRoute, MessageReceipt, ModelPick, ROUTE_CHAT, RouteChat, SEND};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// How long a send waits for Auto's reading before going out on the picks it already had: longer than the daemon's own
/// deadline, so a slow reading is given up by the side that can say why (the web's `SEND_WAIT_MS`).
const ROUTE_WAIT: Duration = Duration::from_secs(7);

pub(super) fn outbox_key(sandbox: &str) -> String {
    format!("outbox:{sandbox}")
}

/// What became of a message.
#[derive(Debug)]
pub(super) enum Fate {
    Sent,
    /// The sandbox cannot take it now: it goes when the link says it can.
    Waits,
    /// The sandbox itself refused it.
    Refused(SessionError),
}

/// The messages a call waits on, by their ids, with what became of each once that is known.
#[derive(Default)]
struct Calls(Mutex<HashMap<String, Option<Fate>>>);

/// The outbox's work in progress.
#[derive(Default)]
pub(super) struct Outbox {
    calls: Calls,
    /// A message waits for the open sandbox though its link is live.
    unsent: AtomicBool,
}

impl Calls {
    fn with<T: Default>(&self, work: impl FnOnce(&mut HashMap<String, Option<Fate>>) -> T) -> T {
        self.0
            .lock()
            .map(|mut calls| work(&mut calls))
            .unwrap_or_default()
    }

    fn known(&self, id: &str) -> bool {
        self.with(|calls| matches!(calls.get(id), Some(Some(_))))
    }

    fn pending(&self, id: &str) -> bool {
        self.with(|calls| matches!(calls.get(id), Some(None)))
    }
}

/// Takes a message's place among the calls, and gives it up however the call ends.
struct Called<'a> {
    calls: &'a Calls,
    id: String,
}

impl<'a> Called<'a> {
    fn new(calls: &'a Calls, id: &str) -> Called<'a> {
        calls.with(|calls| calls.insert(id.to_owned(), None));
        Called {
            calls,
            id: id.to_owned(),
        }
    }

    fn fate(&self) -> Fate {
        self.calls
            .with(|calls| calls.get_mut(&self.id).and_then(Option::take))
            .unwrap_or(Fate::Waits)
    }
}

impl Drop for Called<'_> {
    fn drop(&mut self) {
        self.calls.with(|calls| calls.remove(&self.id));
    }
}

impl Client {
    /// What `sandbox` has not taken yet, oldest first.
    pub(super) fn outbox(&self, sandbox: &str) -> Vec<Outgoing> {
        self.stored(|store| store.get_json(&outbox_key(sandbox)))
            .unwrap_or_default()
    }

    pub(super) async fn send(
        &'static self,
        agent: Option<String>,
        text: String,
        attachments: Vec<String>,
        mut options: SendOptions,
        fork_of: Option<crate::bridge::ForkOf>,
    ) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let starts = agent.is_none();
        // The first message to one's own assistant opens the conversation, which the daemon allows only in a copy of its
        // own; the ones after it say the same and it is ignored.
        if agent.is_some() && agent == self.assistant(&sandbox) {
            options.isolated = Some(true);
        }
        let outgoing = Outgoing {
            agent: match agent {
                Some(agent) => agent,
                None => self.new_conversation(&sandbox)?,
            },
            message_id: uuid()?,
            text,
            attachments,
            fork_of: fork_of.map(super::chrome::fork_of),
            options,
        };
        let called = Called::new(&self.outbox.calls, &outgoing.message_id);
        // Kept before it is tried, so neither an outage nor the app being killed loses it.
        self.stored(|store| {
            let mut outbox: Vec<Outgoing> =
                store.get_json(&outbox_key(&sandbox))?.unwrap_or_default();
            outbox.push(outgoing.clone());
            store.put_json(&outbox_key(&sandbox), &outbox)
        });
        // A new conversation's card stands on the board at once (redesign area 2, asks.rs).
        if starts {
            self.starting(&sandbox, &outgoing.agent, &outgoing.text)
                .await;
        }
        if let Some(rows) = self.conversation(&outgoing.agent)
            && let Ok(mut held) = rows.lock()
        {
            let change = held.sent_to_go(outgoing.row(), outgoing.goes());
            self.say_rows(&outgoing.agent, &held, change);
        }
        {
            let door = self.door(outbox_key(&sandbox));
            let _turn = door.lock().await;
            self.deliver_waiting(&sandbox, Some(&outgoing.message_id))
                .await;
        }
        let agent = outgoing.agent;
        match called.fate() {
            Fate::Sent => Ok(Outcome::Sent {
                agent,
                queued: false,
            }),
            Fate::Waits => Ok(Outcome::Sent {
                agent,
                queued: true,
            }),
            Fate::Refused(error) => {
                if starts {
                    self.not_started(&sandbox, &agent).await;
                }
                Err(error)
            }
        }
    }

    /// Whether message `id` is on its way, and what becomes of it is not known yet.
    pub(super) fn sending(&self, id: &str) -> bool {
        self.outbox.calls.pending(id)
    }

    /// Sends what the outbox kept for `sandbox`, where nobody waits for it: the link went live, or a daemon that was
    /// failing answers again.
    pub(super) async fn flush_outbox(&'static self, sandbox: &str) {
        let door = self.door(outbox_key(sandbox));
        let _turn = door.lock().await;
        self.deliver_waiting(sandbox, None).await;
    }

    /// Whether a message waits though the link is live; it is taken as noticed.
    pub(super) fn unsent(&self) -> bool {
        self.outbox.unsent.swap(false, Ordering::Relaxed)
    }

    /// Sends what the outbox holds, oldest first, stopping at the first that cannot go now. With `until`, stops once that
    /// one's fate is known: those after it have calls of their own. The outbox's door is held.
    async fn deliver_waiting(&'static self, sandbox: &str, until: Option<&str>) {
        // What cannot go for a reason of its own is passed over, and not tried twice.
        let mut passed: HashSet<String> = HashSet::new();
        loop {
            if until.is_some_and(|id| self.outbox.calls.known(id)) {
                return;
            }
            let next = self
                .outbox(sandbox)
                .into_iter()
                .find(|outgoing| !passed.contains(&outgoing.message_id));
            let Some(outgoing) = next else {
                return;
            };
            let fate = self.deliver(sandbox, &outgoing).await;
            match self.decided(sandbox, &outgoing, fate) {
                Next::Goes => {}
                Next::Refused(why) => {
                    self.give_back(sandbox, &outgoing, Some(why)).await;
                }
                Next::Passed => {
                    passed.insert(outgoing.message_id);
                }
                Next::Stops => return,
            }
        }
    }

    /// Files what became of `outgoing`, and says how the ones behind it go on.
    fn decided(&self, sandbox: &str, outgoing: &Outgoing, fate: Fate) -> Next {
        let id = &outgoing.message_id;
        let called = self.outbox.calls.with(|calls| calls.contains_key(id));
        let gone = match &fate {
            Fate::Sent => true,
            Fate::Waits => false,
            // A call says it to the person, who has the words in the composer still. With none, only what the sandbox will
            // never take goes, back to the composer: it would hold up the rest for ever.
            Fate::Refused(error) => called || for_good(error),
        };
        let own = matches!(fate, Fate::Refused(_));
        if gone {
            self.outbox_without(sandbox, id);
        }
        self.placed(outgoing, |held| match (&fate, gone) {
            (Fate::Sent, _) => held.went(id),
            (Fate::Refused(_), true) => held.unsent(id),
            _ => held.waits(id),
        });
        let fate = if gone { fate } else { Fate::Waits };
        if gone
            && !called
            && let Fate::Refused(why) = fate
        {
            return Next::Refused(why);
        }
        self.outbox.calls.with(|calls| {
            if let Some(call) = calls.get_mut(id) {
                *call = Some(fate);
            }
        });
        if gone {
            return Next::Goes;
        }
        self.outbox.unsent.store(true, Ordering::Relaxed);
        if own {
            return Next::Passed;
        }
        // Those behind it wait too, and their calls need not.
        let behind = self.outbox(sandbox);
        for outgoing in &behind {
            self.placed(outgoing, |held| held.waits(&outgoing.message_id));
        }
        self.outbox.calls.with(|calls| {
            for outgoing in &behind {
                if let Some(call) = calls.get_mut(&outgoing.message_id) {
                    call.get_or_insert(Fate::Waits);
                }
            }
        });
        Next::Stops
    }

    /// The outbox once message `id` waits there no more.
    pub(super) fn outbox_without(&self, sandbox: &str, id: &str) {
        self.stored(|store| {
            let mut outbox: Vec<Outgoing> =
                store.get_json(&outbox_key(sandbox))?.unwrap_or_default();
            outbox.retain(|held| held.message_id != id);
            store.put_json(&outbox_key(sandbox), &outbox)
        });
    }

    /// Moves `outgoing`'s row in its open conversation, and says what moved.
    fn placed(&self, outgoing: &Outgoing, moves: impl FnOnce(&mut Conversation) -> Option<Change>) {
        if let Some(rows) = self.conversation(&outgoing.agent)
            && let Ok(mut held) = rows.lock()
            && let Some(change) = moves(&mut held)
        {
            self.say_rows(&outgoing.agent, &held, change);
        }
    }

    async fn deliver(&self, sandbox: &str, outgoing: &Outgoing) -> Fate {
        let pick = if outgoing.options.auto {
            self.route(sandbox, outgoing).await
        } else {
            None
        };
        let message = message_for(outgoing, pick);
        let answer: serde_json::Value =
            match self.post(sandbox, Way::Held, SEND.path, &message).await {
                Ok(answer) => answer,
                Err(error) if refuses(&error) => return Fate::Refused(error),
                Err(error) => {
                    log::info!("the outbox waits: {error}");
                    return Fate::Waits;
                }
            };
        // A yes from anything but the sandbox is not one. A receipt of a shape this build does not know is.
        if !answer.is_object() {
            return Fate::Waits;
        }
        if let Ok(receipt) = serde_json::from_value::<MessageReceipt>(answer)
            && let Some(run) = receipt.run
        {
            self.run_started(&outgoing.agent, run);
        }
        Fate::Sent
    }

    /// Auto's reading of a new conversation's first message: the model it should run on, or none when the reading
    /// named none, failed or took too long, and the picks the message carries stand.
    async fn route(&self, sandbox: &str, outgoing: &Outgoing) -> Option<ModelPick> {
        let ask = RouteChat {
            prompt: outgoing.text.clone(),
            paths: outgoing
                .attachments
                .iter()
                .chain(&outgoing.options.mentions)
                .cloned()
                .collect(),
            model: true,
        };
        let reading = tokio::time::timeout(
            ROUTE_WAIT,
            self.post::<ChatRoute>(sandbox, Way::Held, ROUTE_CHAT.path, &ask),
        )
        .await;
        match reading {
            Ok(Ok(route)) => route.model.and_then(|model| model.pick),
            Ok(Err(error)) => {
                log::info!("auto could not read the message: {error}");
                None
            }
            Err(_) => None,
        }
    }
}

/// How the messages behind one go on.
enum Next {
    Goes,
    /// The same, and it goes back to the composer: nobody was told that the sandbox would not take it.
    Refused(SessionError),
    /// It stays, for a reason that is not theirs.
    Passed,
    Stops,
}

/// Whether the sandbox itself refused what it was sent, rather than something in front of it or the moment.
fn refuses(error: &SessionError) -> bool {
    let SessionError::Http(HttpError::Status { status, body }) = error else {
        return false;
    };
    match status {
        // Too large for whatever stands in front of the sandbox is too large.
        413 => true,
        408 | 425 | 429 | 502 | 503 | 504 => false,
        _ => refusal_names(body, &["code", "error"]),
    }
}

/// A refusal that stands: the sandbox's own, and not of the moment.
fn for_good(error: &SessionError) -> bool {
    matches!(
        error,
        SessionError::Http(HttpError::Status { status, .. })
            if (400..500).contains(status) && !matches!(status, 401 | 408 | 425 | 429)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(status: u16, body: &str) -> SessionError {
        SessionError::Http(HttpError::Status {
            status,
            body: body.into(),
        })
    }

    #[test]
    fn only_the_sandboxs_own_word_refuses_a_message() {
        let own = r#"{"code":"BAD_REQUEST","message":"no such model"}"#;
        for (status, body, refused, stands) in [
            (400, own, true, true),
            (404, own, true, true),
            (413, "<html>", true, true),
            (500, own, true, false),
            (401, own, true, false),
            (400, "<html>", false, true),
            (429, own, false, false),
            (503, own, false, false),
        ] {
            let error = answer(status, body);
            assert_eq!(refuses(&error), refused, "{status} {body}");
            assert_eq!(for_good(&error), stands, "{status} {body}");
        }
        assert!(!refuses(&SessionError::NoAddress));
        assert!(!refuses(&SessionError::Http(HttpError::Idle)));
    }
}
