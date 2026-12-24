//! The Google ID token daemon sessions are minted from, as the web client mints them (`sandboxSession.ts`): a sandbox
//! its owner bound with Google opens for that person's Google proof, and refuses the platform's identity assertion
//! (`email-sign-in-off`) unless the owner let them in by email. The token from the sign-in is kept for its hour. After
//! that, a sandbox that needs a fresh session asks the app for a new one, which Credential Manager gives without a
//! chooser when one of the phone's accounts signed in here before, and with one when several did. Every sandbox waiting
//! at that moment shares the one ask; an answer that comes after they stopped waiting opens the sandbox again.

use super::Client;
use crate::bridge::Event;
use crate::session::{GoogleToken, Proof, SessionError};
use crate::wire::platform::SandboxSummary;
use crate::wire::session::{DaemonSession, SessionRefusal};
use std::time::{Duration, Instant};

/// The sealed secret the token is kept under.
pub(super) const GOOGLE: &str = "google";
/// Set when this account signed in here with Google: the one kind of account a fresh token is asked for unprompted.
pub(super) const VIA_GOOGLE: &str = "via-google";

/// How long a sandbox waits for the app's answer before it says why it could not connect.
const ANSWER_WAIT: Duration = Duration::from_secs(20);
/// After the app said it could not get a token silently, how long before it is asked again.
const ASK_AGAIN: Duration = Duration::from_secs(10 * 60);

/// Where the one outstanding ask stands.
#[derive(Debug, Clone, Copy, Default)]
pub(super) enum Ask {
    #[default]
    Idle,
    /// Asked at this moment, not answered yet.
    Pending(Instant),
    /// The app answered without a token at this moment.
    Declined(Instant),
}

impl Client {
    /// The kept token, while it is still good to spend.
    pub(super) fn google_token(&self) -> Option<GoogleToken> {
        let kept: Option<String> = self.stored(|store| store.secret(GOOGLE));
        kept.and_then(|json| serde_json::from_str::<GoogleToken>(&json).ok())
            .filter(|token| token.usable(super::link::now()))
    }

    /// Keeps `id_token` when it reads as a live token for `email`; says whether it did.
    pub(super) fn keep_google(&self, id_token: &str, email: &str) -> bool {
        let Some(token) = GoogleToken::read(id_token)
            .filter(|token| token.email == email.to_lowercase())
            .filter(|token| token.usable(super::link::now()))
        else {
            return false;
        };
        let json = serde_json::to_string(&token).unwrap_or_default();
        self.stored(|store| store.put_secret(GOOGLE, &json));
        true
    }

    /// Drops the kept token when it is still `spent`, which a daemon refused.
    fn drop_google(&self, spent: &str) {
        if self.google_token().is_some_and(|held| held.token == spent) {
            self.stored(|store| store.forget_secret(GOOGLE));
        }
    }

    pub(super) fn via_google(&self) -> bool {
        let flag: Option<String> = self.stored(|store| store.get(VIA_GOOGLE));
        flag.is_some()
    }

    /// What the app was asked and answered is of the account that is gone.
    pub(super) fn forget_google_ask(&self) {
        if let Ok(mut ask) = self.google_ask.lock() {
            *ask = Ask::default();
        }
    }

    /// The app's answer to [`Event::GoogleTokenWanted`]; says whether it kept a token.
    pub(super) async fn google_answered(&self, id_token: Option<String>) -> bool {
        let email = self
            .state()
            .await
            .platform
            .as_ref()
            .map(|platform| platform.email.clone());
        let kept = match (id_token, email) {
            (Some(id_token), Some(email)) => self.keep_google(&id_token, &email),
            _ => false,
        };
        if let Ok(mut ask) = self.google_ask.lock() {
            *ask = if kept {
                Ask::Idle
            } else {
                Ask::Declined(Instant::now())
            };
        }
        // Wakes every sandbox waiting: with a token they connect, without one they say why not.
        self.google_fresh.send_modify(|answers| *answers += 1);
        kept
    }

    /// A live token: the kept one, or a fresh one the app was asked for, waited on for [`ANSWER_WAIT`]. `None` when
    /// the app could not get one silently, recently said so, or did not answer in time.
    async fn fresh_google(&self) -> Option<GoogleToken> {
        if let Some(held) = self.google_token() {
            return Some(held);
        }
        // Subscribed before the ask goes out, so an answer that comes back at once is not missed.
        let mut answers = self.google_fresh.subscribe();
        let ask = {
            let Ok(mut ask) = self.google_ask.lock() else {
                return None;
            };
            match *ask {
                Ask::Declined(at) if at.elapsed() < ASK_AGAIN => return None,
                Ask::Pending(at) if at.elapsed() < ANSWER_WAIT => false,
                _ => {
                    *ask = Ask::Pending(Instant::now());
                    true
                }
            }
        };
        if ask {
            self.emit(Event::GoogleTokenWanted);
        }
        let _ = tokio::time::timeout(ANSWER_WAIT, answers.changed()).await;
        self.google_token()
    }

    /// A session on `sandbox`'s daemon, for the link and for push alike: `held` while it is worth keeping, then one
    /// minted from the person's Google token where one is held, then from the platform's identity assertion. A
    /// refusal that only Google's proof gets past (the owner bound this sandbox with Google) asks the app for a fresh
    /// token and tries once more with it.
    pub(super) async fn session_for(
        &self,
        cookie: &str,
        sandbox: &SandboxSummary,
        held: Option<&DaemonSession>,
    ) -> Result<DaemonSession, SessionError> {
        let platform = self.platform();
        if let Some(kept) = platform
            .kept_session(sandbox, held, super::link::now())
            .await?
        {
            return Ok(kept);
        }
        if let Some(google) = self.google_token() {
            match platform
                .mint_session(cookie, sandbox, Proof::Google(&google.token))
                .await
            {
                // A dead proof: dropped, and the assertion tried, as the web drops it and asks again.
                Err(SessionError::Refused(SessionRefusal::Unauthorized(_))) => {
                    self.drop_google(&google.token);
                }
                minted => return minted,
            }
        }
        let asserted = platform
            .mint_session(cookie, sandbox, Proof::Assertion)
            .await;
        match asserted {
            Err(error) if self.google_gets_past(&error) => match self.fresh_google().await {
                Some(google) => {
                    platform
                        .mint_session(cookie, sandbox, Proof::Google(&google.token))
                        .await
                }
                None => Err(error),
            },
            other => other,
        }
    }

    /// Whether a fresh Google token is worth asking for after the assertion met `error`: always when the sandbox said
    /// this person signs in there with Google, and for an account that signed in here with Google whenever the
    /// sandbox or the platform refused the assertion. Never for a daemon that did not answer: a token will not wake it.
    fn google_gets_past(&self, error: &SessionError) -> bool {
        match error {
            SessionError::Refused(SessionRefusal::EmailSignInOff) => true,
            SessionError::Refused(
                SessionRefusal::Unauthorized(_) | SessionRefusal::Forbidden(_),
            ) => self.via_google(),
            // The platform's own refusal to vouch (404: it vouches for nobody, or not for this sandbox; 403: the
            // address is unconfirmed).
            SessionError::Http(crate::net::HttpError::Status {
                status: 403 | 404, ..
            }) => self.via_google(),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::session::GoogleToken;
    use crate::wire::Millis;
    use base64::Engine;

    fn jwt(claims: &serde_json::Value) -> String {
        let encode = |value: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value);
        format!(
            "{}.{}.sig",
            encode(br#"{"alg":"RS256"}"#),
            encode(claims.to_string().as_bytes())
        )
    }

    #[test]
    fn reads_a_tokens_life_and_owner_or_keeps_nothing() {
        let token = jwt(&serde_json::json!({"exp": 2_000_000_000, "email": "Ada@Example.com"}));
        let read = GoogleToken::read(&token).unwrap();
        assert_eq!(read.expires_at, Millis(2_000_000_000_000));
        assert_eq!(read.email, "ada@example.com");
        assert!(read.usable(Millis(1_999_999_000_000)));
        assert!(!read.usable(Millis(1_999_999_950_000)));
        for unreadable in [
            "google-id-token".to_owned(),
            jwt(&serde_json::json!({"email": "ada@example.com"})),
            jwt(&serde_json::json!({"exp": 2_000_000_000})),
            "a.!!!.c".to_owned(),
        ] {
            assert_eq!(GoogleToken::read(&unreadable), None, "{unreadable}");
        }
    }
}
