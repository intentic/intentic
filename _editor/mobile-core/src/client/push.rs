//! Notifications: registering this phone's FCM token on the platform's relay for each sandbox and subscribing that
//! relay channel on each daemon, and keeping the `/events` stream shut while the app is out of sight, since a
//! connected stream counts as present and a present member is not notified.

use super::Client;
use super::daemon::Way;
use crate::bridge::Outcome;
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::act::Accepted;
use crate::wire::platform::{
    PUSH_REGISTER, PUSH_UNREGISTER, PushApp, PushDevice, PushDeviceId, PushGrant, PushPlatform,
    SILENCE_NOTICE, SILENCE_TAG, SandboxSummary, SilenceNotice, silence_query,
};
use crate::wire::push::{
    CONFIG, NOTIFICATION, PushChannel, PushChannelId, SUBSCRIBE, SentNotification, UNSUBSCRIBE,
    config_query, notification_query,
};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime};

/// Out of sight this long, the phone may have slept or changed networks, and its connections are taken for dead.
const AWAY: Duration = Duration::from_secs(10);

/// How long a sign-out waits for the relay to hear of it, in all.
const TO_LEAVE: Duration = Duration::from_secs(5);

/// What one sandbox's relay registration is, kept so a rotated token can retire the old one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Registered {
    token: String,
    device_id: String,
    /// Whether the relay was told that this app asks the platform for the words of its own messages; false from a build
    /// before it could.
    #[serde(default)]
    platform_words: bool,
}

/// A notification nobody can say the words of any more.
fn forgotten() -> Outcome {
    Outcome::Notification {
        title: None,
        body: None,
        url: None,
        require_interaction: false,
        silent: false,
        quiet: false,
    }
}

fn push_key(sandbox: &str) -> String {
    format!("push:{sandbox}")
}

impl Client {
    /// Registers `token` for every sandbox this account can open; a sandbox already registered under it is left be.
    pub(super) async fn register_push(&'static self, token: String) -> Result<(), SessionError> {
        let (cookie, sandboxes) = {
            let state = self.state().await;
            let cookie = state
                .platform
                .clone()
                .ok_or(SessionError::SignedOut)?
                .cookie;
            (cookie, state.sandboxes.clone())
        };
        let mut failed = None;
        for sandbox in &sandboxes {
            if let Err(error) = self.register_one(&cookie, sandbox, &token).await {
                log::info!("push on {}: {error}", sandbox.id);
                failed = Some(error);
            }
        }
        failed.map_or(Ok(()), Err)
    }

    async fn register_one(
        &self,
        cookie: &str,
        sandbox: &SandboxSummary,
        token: &str,
    ) -> Result<(), SessionError> {
        let held: Option<Registered> = self.stored(|store| store.get_json(&push_key(&sandbox.id)));
        if let Some(held) = held.as_ref().filter(|held| held.token == token) {
            if held.platform_words {
                return Ok(());
            }
            // Told once more, for the word it lacks. The relay answers that with a new secret, which the daemon must hear at
            // once or its notifications stop, so a sandbox that does not answer keeps the registration it has for now.
            let path = format!("{}{}", CONFIG.path, config_query(&held.device_id));
            let there = self
                .get::<serde_json::Value>(&sandbox.id, Way::Any, &path)
                .await;
            if there.is_err() {
                return Ok(());
            }
        }
        let device = PushDevice {
            platform: PushPlatform::Android,
            token: token.to_owned(),
            app: Some(PushApp::Editor),
            sandbox: Some(sandbox.id.clone()),
            platform_words: Some(true),
        };
        let url = format!("{}{}", self.config.api_url, PUSH_REGISTER.path);
        let headers = [("origin", self.config.web_url.as_str())];
        let grant: PushGrant = self
            .http
            .json(
                reqwest::Method::POST,
                &url,
                Auth::Cookie(cookie),
                &headers,
                Some(&device),
            )
            .await?
            .value;
        let device_id = grant.device_id.clone();
        let _: Accepted = self
            .post(
                &sandbox.id,
                Way::Any,
                SUBSCRIBE.path,
                &PushChannel::from(grant),
            )
            .await?;
        self.stored(|store| {
            store.put_json(
                &push_key(&sandbox.id),
                &Registered {
                    token: token.to_owned(),
                    device_id: device_id.clone(),
                    platform_words: true,
                },
            )
        });
        // The old token's channel would only ever fail: retire it on both ends, best effort.
        if let Some(old) = held.filter(|old| old.device_id != device_id) {
            let channel = PushChannelId {
                id: old.device_id.clone(),
            };
            let _ = self
                .post::<serde_json::Value>(&sandbox.id, Way::Any, UNSUBSCRIBE.path, &channel)
                .await;
            let _ = self.off_the_relay(cookie, old.device_id).await;
        }
        Ok(())
    }

    /// Has the platform's relay forget the registration `device_id`.
    async fn off_the_relay(&self, cookie: &str, device_id: String) -> Result<(), HttpError> {
        self.http
            .json::<serde_json::Value>(
                reqwest::Method::POST,
                &format!("{}{}", self.config.api_url, PUSH_UNREGISTER.path),
                Auth::Cookie(cookie),
                &[("origin", self.config.web_url.as_str())],
                Some(&PushDeviceId { device_id }),
            )
            .await?;
        Ok(())
    }

    /// Takes this phone off the relay for every sandbox it is registered for, so that none notifies it for an account
    /// no longer signed in here. Asked while `cookie` still opens the platform, and best effort: a sign-out never waits
    /// long on the network. Each daemon drops its own channel at its next notification, which the relay then refuses
    /// as gone.
    pub(super) async fn unregister_push(&self, cookie: &str) {
        let sandboxes = self.state().await.sandboxes.clone();
        let leaving = join_all(sandboxes.iter().filter_map(|sandbox| {
            let held: Registered = self.stored(|store| store.get_json(&push_key(&sandbox.id)))?;
            Some(async move {
                if let Err(error) = self.off_the_relay(cookie, held.device_id).await {
                    log::info!("push off {}: {error}", sandbox.id);
                }
            })
        }));
        if tokio::time::timeout(TO_LEAVE, leaving).await.is_err() {
            log::info!("push off: no answer");
        }
    }

    /// What the notification `tag` from `sandbox` said. The app may have been started by the notification itself, so
    /// the sandbox is looked for among the kept ones too.
    pub(super) async fn notification(
        &self,
        sandbox: &str,
        tag: &str,
    ) -> Result<Outcome, SessionError> {
        // The platform's own, of a sandbox that cannot be asked.
        if tag.starts_with(SILENCE_TAG) {
            return self.silence_notice(tag).await;
        }
        let path = format!("{}{}", NOTIFICATION.path, notification_query(tag));
        let sent = self.get::<SentNotification>(sandbox, Way::Any, &path).await;
        Ok(match sent {
            Ok(answer) => Outcome::Notification {
                title: Some(answer.title),
                body: Some(answer.body),
                url: answer.url,
                require_interaction: answer.require_interaction.unwrap_or(false),
                silent: answer.silent.unwrap_or(false),
                quiet: answer.quiet.unwrap_or(false),
            },
            Err(SessionError::Http(HttpError::Status { status: 404, .. })) => forgotten(),
            Err(error) => return Err(error),
        })
    }

    /// What the platform's own message `tag` said.
    async fn silence_notice(&self, tag: &str) -> Result<Outcome, SessionError> {
        let cookie = self
            .state()
            .await
            .platform
            .clone()
            .ok_or(SessionError::SignedOut)?
            .cookie;
        let url = format!(
            "{}{}{}",
            self.config.api_url,
            SILENCE_NOTICE.path,
            silence_query(tag)
        );
        let said = self
            .http
            .json::<SilenceNotice>(
                reqwest::Method::GET,
                &url,
                Auth::Cookie(&cookie),
                &[],
                None::<&()>,
            )
            .await;
        Ok(match said {
            Ok(answer) => Outcome::Notification {
                title: Some(answer.value.title),
                body: Some(answer.value.body),
                url: Some(answer.value.url),
                require_interaction: false,
                silent: false,
                quiet: answer.value.quiet,
            },
            Err(HttpError::Status { status: 404, .. }) => forgotten(),
            Err(error) => return Err(error.into()),
        })
    }

    /// The credentials the shared WebView signs in with: the platform cookie, and a daemon session for `sandbox` (the
    /// open one when absent), minted if none is held.
    pub(super) async fn web_session(
        &self,
        sandbox: Option<String>,
    ) -> Result<Outcome, SessionError> {
        let (cookie, sandboxes, open) = {
            let state = self.state().await;
            let cookie = state
                .platform
                .clone()
                .ok_or(SessionError::SignedOut)?
                .cookie;
            (cookie, state.sandboxes.clone(), state.open.clone())
        };
        let daemon = match sandbox
            .or(open)
            .and_then(|id| sandboxes.into_iter().find(|summary| summary.id == id))
        {
            Some(summary) => {
                let session = self.session(&cookie, &summary).await?;
                Some(crate::bridge::WebDaemonSession {
                    sandbox: summary.id,
                    token: session.token,
                    expires_at: session.expires_at.0 as f64,
                    email: session.email,
                })
            }
            None => None,
        };
        Ok(Outcome::WebSession {
            api_url: self.config.api_url.clone(),
            cookie,
            daemon,
        })
    }

    /// The app came into sight or left it: the open sandbox's link runs only while it is in sight.
    pub(super) async fn visible(&'static self, visible: bool) {
        let away = {
            let mut state = self.state().await;
            state.visible = Some(visible);
            if visible {
                // By the clock on the wall: the other one stands still while the phone sleeps. Set back meanwhile, it says
                // nothing, and the connections are taken for dead.
                state
                    .left
                    .take()
                    .is_some_and(|left| left.elapsed().map_or(true, |away| away >= AWAY))
            } else {
                if let Some(link) = state.link.take() {
                    link.abort();
                }
                state.left.get_or_insert_with(SystemTime::now);
                false
            }
        };
        if away {
            self.http.forget();
            self.follow_afresh();
            self.state().await.noted = None;
        }
        // Redesign area 2: other sandboxes are asked only in sight, and the counts asked for out of it go now.
        self.follow_watch().await;
        if !visible {
            return;
        }
        self.counts_in_sight();
        let (open, linked, none) = {
            let state = self.state().await;
            let none = state.open.is_none() && state.platform.is_some();
            (state.open.clone(), state.linked(), none)
        };
        if let Some(open) = open {
            if !linked {
                self.open(open.clone()).await;
            }
            self.note_used(open);
        }
        // Nothing to open when it was last asked: a sandbox made meanwhile, in the browser or on a computer, is one now.
        if none {
            self.after_sign_in().await;
        }
    }
}
