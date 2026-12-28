//! Answers given as secrets: each value goes to the sandbox's store before its answer goes, and the answer carries what
//! names it there (the web's `features/chat/composer/answer/secretAnswer.ts`). So no message, draft, outbox or
//! transcript ever holds one, and a value that could not be stored is still in the field it was given in, with nothing sent.

use super::daemon::Way;
use super::{Client, failed};
use crate::bridge::Outcome;
use crate::session::SessionError;
use crate::wire::session_acts::{ASKED_MOST, KEEP_SECRET, SecretAnswer, SecretKept};

/// The code of an answer that did not go because a secret in it could not be stored.
const SECRET_NOT_KEPT: &str = "SECRET_NOT_KEPT";

/// A value the sandbox has, whose answer has not gone yet: pressed again, the answer takes the same reference rather than
/// storing the value a second time under another name. In memory only, and let go with the answer.
pub(super) struct KeptSecret {
    sandbox: String,
    agent: String,
    asked: String,
    value: String,
    reference: String,
}

impl Client {
    /// Stores each of `given`, what was asked and the value, one after another; their references, in the same order.
    pub(super) async fn keep_secrets(
        &self,
        sandbox: &str,
        agent: &str,
        given: &[(String, String)],
    ) -> Result<Vec<String>, SessionError> {
        let mut references = Vec::with_capacity(given.len());
        for (asked, value) in given {
            if let Some(reference) = self.kept_secret(sandbox, agent, asked, value) {
                references.push(reference);
                continue;
            }
            let body = SecretAnswer {
                conversation_id: agent.to_owned(),
                asked: asked.chars().take(ASKED_MOST).collect(),
                value: exactly(value).to_owned(),
            };
            let kept: SecretKept = self
                .post(sandbox, Way::Any, KEEP_SECRET.path, &body)
                .await?;
            let reference = kept.reference();
            if let Ok(mut held) = self.secrets.lock() {
                held.push(KeptSecret {
                    sandbox: sandbox.to_owned(),
                    agent: agent.to_owned(),
                    asked: asked.clone(),
                    value: value.clone(),
                    reference: reference.clone(),
                });
            }
            references.push(reference);
        }
        Ok(references)
    }

    fn kept_secret(&self, sandbox: &str, agent: &str, asked: &str, value: &str) -> Option<String> {
        let held = self.secrets.lock().ok()?;
        held.iter()
            .find(|one| {
                one.sandbox == sandbox
                    && one.agent == agent
                    && one.asked == asked
                    && one.value == value
            })
            .map(|one| one.reference.clone())
    }

    /// `agent`'s answer went: what was held for another try of it goes.
    pub(super) fn secrets_sent(&self, sandbox: &str, agent: &str) {
        if let Ok(mut held) = self.secrets.lock() {
            held.retain(|one| one.sandbox != sandbox || one.agent != agent);
        }
    }

    pub(super) fn forget_secrets(&self) {
        if let Ok(mut held) = self.secrets.lock() {
            held.clear();
        }
    }
}

/// A single line loses the whitespace a paste drags along; a value of several lines (a key file) is kept to the character.
fn exactly(value: &str) -> &str {
    let trimmed = value.trim();
    if trimmed.contains('\n') {
        value
    } else {
        trimmed
    }
}

/// What an answer whose secret could not be stored answers with. With no connection that is the whole of it, and the app
/// has words for it.
pub(super) fn not_kept(error: SessionError) -> Outcome {
    match failed(error) {
        Outcome::Failed { message, code } => Outcome::Failed {
            message,
            code: code
                .filter(|code| code == super::NO_CONNECTION)
                .or_else(|| Some(SECRET_NOT_KEPT.to_owned())),
        },
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::exactly;

    #[test]
    fn one_line_is_trimmed_and_several_are_kept_to_the_character() {
        assert_eq!(exactly("  not one \n"), "not one");
        assert_eq!(exactly("-- first\nsecond --\n"), "-- first\nsecond --\n");
    }
}
