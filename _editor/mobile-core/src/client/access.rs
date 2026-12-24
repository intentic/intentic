//! What this person may do in each sandbox, as its daemon says it (`GET /members/self`), kept per sandbox so a cold
//! start with no network opens the right shell. Somebody given their assistant and nothing else (the contract's
//! `agents: "home"`) has one conversation there, whose id only the daemon says (`GET /agents/home`) and which their
//! first message opens. The daemon is the fence; this only spares them screens it would refuse.
//!
//! Read as the link comes up, and so again after every change: the daemon cuts a person's streams when their access is
//! changed, and the link dials it afresh.

use super::Client;
use crate::bridge::SandboxAccess;
use crate::net::{Auth, HttpError};
use crate::wire::Endpoint;
use crate::wire::agents::AgentSummary;
use crate::wire::members::{HOME, HomeConversation, MemberSelf, SELF};
use crate::wire::platform::SandboxSummary;
use crate::wire::session::MemberTier;
use serde::de::DeserializeOwned;

fn access_key(sandbox: &str) -> String {
    format!("access:{sandbox}")
}

impl Client {
    /// What `sandbox` last said this person may do there; none before it has.
    pub(super) fn access(&self, sandbox: &str) -> Option<SandboxAccess> {
        self.stored(|store| store.get_json(&access_key(sandbox)))
    }

    /// The conversation this person has with their assistant in `sandbox`, when that is all they have there.
    pub(super) fn assistant(&self, sandbox: &str) -> Option<String> {
        match self.access(sandbox)? {
            SandboxAccess::Assistant { conversation, .. } => Some(conversation),
            SandboxAccess::Full => None,
        }
    }

    /// Reads the access again and keeps it. The owner's is never in question. A sandbox that will not say leaves what
    /// it said before; one that never has fails, so a guest's link tries again rather than go live with no shell to show.
    pub(super) async fn read_access(
        &'static self,
        sandbox: &SandboxSummary,
        base: &str,
        token: &str,
    ) -> Result<(), HttpError> {
        let tier = sandbox.tier();
        if tier == MemberTier::Owner {
            return Ok(());
        }
        let kept = self.access(&sandbox.id);
        let read = async {
            let person: MemberSelf = match self.get_from(base, token, SELF).await {
                // A daemon from before it said this, so from before anybody could have their assistant alone.
                Err(HttpError::Status { status: 404, .. }) if kept.is_none() => {
                    return Ok(SandboxAccess::Full);
                }
                read => read?,
            };
            if person.tier != tier {
                // The platform's list is from before the change: what else the app shows by role follows it too.
                self.spawn(async {
                    let _ = self.refresh_sandboxes().await;
                });
            }
            if !person.assistant_only() {
                return Ok(SandboxAccess::Full);
            }
            let home: HomeConversation = self.get_from(base, token, HOME).await?;
            Ok(SandboxAccess::Assistant {
                conversation: home.conversation_id,
                opened: home.agent.is_some(),
            })
        }
        .await;
        let said = match read {
            Ok(said) => said,
            Err(error) if kept.is_none() && tier == MemberTier::Guest => return Err(error),
            Err(error) => {
                log::info!("access on {}: {error}", sandbox.id);
                return Ok(());
            }
        };
        if kept.as_ref() != Some(&said) {
            self.keep_access(&sandbox.id, &said);
            self.say_sandboxes(&*self.state().await);
        }
        Ok(())
    }

    /// The roster shows the assistant's conversation: the first message has opened it, from here or elsewhere.
    pub(super) fn assistant_opened(&'static self, sandbox: &str, agents: &[AgentSummary]) {
        let Some(SandboxAccess::Assistant {
            conversation,
            opened: false,
        }) = self.access(sandbox)
        else {
            return;
        };
        if agents.iter().any(|agent| agent.id == conversation) {
            self.keep_access(
                sandbox,
                &SandboxAccess::Assistant {
                    conversation,
                    opened: true,
                },
            );
            self.spawn(async { self.say_sandboxes(&*self.state().await) });
        }
    }

    /// `sandbox` does not open for this person any more: the list is read again, and when it is gone from there too
    /// the app goes on to the next one they have. On a task of its own, since that ends the link this is called from.
    pub(super) fn shut_out(&'static self, sandbox: String) {
        self.spawn(async move {
            if self.refresh_sandboxes().await.is_err() {
                return;
            }
            let next = {
                let mut state = self.state().await;
                let listed = state.sandboxes.iter().any(|summary| summary.id == sandbox);
                if listed || state.open.as_ref() != Some(&sandbox) {
                    return;
                }
                let next = state.sandboxes.first().map(|summary| summary.id.clone());
                if next.is_none() {
                    state.open = None;
                    self.say_sandboxes(&state);
                }
                next
            };
            if let Some(next) = next {
                self.open(next).await;
            }
        });
    }

    fn keep_access(&self, sandbox: &str, access: &SandboxAccess) {
        self.stored(|store| store.put_json(&access_key(sandbox), access));
    }

    async fn get_from<O: DeserializeOwned>(
        &self,
        base: &str,
        token: &str,
        endpoint: Endpoint,
    ) -> Result<O, HttpError> {
        self.http
            .json::<O>(
                reqwest::Method::GET,
                &format!("{base}{}", endpoint.path),
                Auth::Bearer(token),
                &[],
                None::<&()>,
            )
            .await
            .map(|answer| answer.value)
    }
}
