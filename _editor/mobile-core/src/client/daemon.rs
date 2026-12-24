//! Calls to a sandbox's daemon, with the session it takes. A session the daemon refuses is minted afresh and the call
//! made once more, so a token that ends in the middle of something costs the person nothing.

use super::{Client, PLATFORM, SANDBOXES, session_key};
use crate::net::{Auth, HttpError, refusal_names};
use crate::session::SessionError;
use crate::wire::platform::SandboxSummary;
use crate::wire::session::DaemonSession;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::sync::Arc;

/// Where a daemon is, and the token it takes.
#[derive(Debug, Clone)]
pub(super) struct Daemon {
    pub(super) base: String,
    pub(super) token: String,
}

/// Whose session a call goes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Way {
    /// One that is held; without one the sandbox has no address yet. The open sandbox's calls: its link mints it, and
    /// says why not.
    Held,
    /// One minted for the call where none is held.
    Any,
}

/// Whether the daemon itself refused the token: a 401 carrying its own error (oRPC's `code`, a raw route's `error`). A
/// 401 page from something in front of it says nothing about the token, and replacing it while the platform is down
/// would leave nothing to mint a new one with.
pub(super) fn token_refused(error: &HttpError) -> bool {
    matches!(error, HttpError::Status { status: 401, body } if refusal_names(body, &["code", "error"]))
}

impl Client {
    /// The lock of the work called `name`, done by one task at a time: signing in to a sandbox, sending what its outbox
    /// holds. It is held while the work waits for the network, so never take it under the state's.
    pub(super) fn door(&self, name: String) -> Arc<tokio::sync::Mutex<()>> {
        match self.doors.lock() {
            Ok(mut doors) => doors.entry(name).or_default().clone(),
            Err(_) => Arc::default(),
        }
    }

    pub(super) fn held_session(&self, sandbox: &str) -> Option<DaemonSession> {
        self.stored(|store| {
            Ok(store
                .secret(&session_key(sandbox))?
                .and_then(|json| serde_json::from_str(&json).ok()))
        })
    }

    /// `sandbox`'s daemon, once a session is held for it.
    pub(super) async fn daemon(&self, sandbox: &str) -> Option<Daemon> {
        let base = self
            .state()
            .await
            .sandboxes
            .iter()
            .find(|summary| summary.id == sandbox)?
            .daemon_url
            .clone()?;
        let token = self.held_session(sandbox)?.token;
        Some(Daemon { base, token })
    }

    /// `sandbox`'s daemon and a session for it, whether it is open or not, in a core a notification just started too.
    async fn daemon_any(&self, sandbox: &str) -> Result<Daemon, SessionError> {
        let open = self.state().await.open.as_deref() == Some(sandbox);
        if open && let Some(found) = self.daemon(sandbox).await {
            return Ok(found);
        }
        let (cookie, summary) = self.kept_sandbox(sandbox).await?;
        self.minted(&cookie, &summary).await
    }

    async fn minted(&self, cookie: &str, summary: &SandboxSummary) -> Result<Daemon, SessionError> {
        let token = self.session(cookie, summary).await?.token;
        let base = summary.daemon_url.clone().ok_or(SessionError::NoAddress)?;
        Ok(Daemon { base, token })
    }

    /// The platform cookie and `sandbox`'s summary, from the running state or, in a core a notification just started,
    /// from the store.
    pub(super) async fn kept_sandbox(
        &self,
        sandbox: &str,
    ) -> Result<(String, SandboxSummary), SessionError> {
        let (cookie, mut sandboxes) = {
            let state = self.state().await;
            let cookie = state.platform.clone().map(|platform| platform.cookie);
            (cookie, state.sandboxes.clone())
        };
        let cookie = match cookie {
            Some(cookie) => cookie,
            None => self
                .stored(|store| store.secret(PLATFORM))
                .ok_or(SessionError::SignedOut)?,
        };
        if sandboxes.is_empty() {
            sandboxes = self
                .stored(|store| store.get_json(SANDBOXES))
                .unwrap_or_default();
        }
        let summary = sandboxes
            .into_iter()
            .find(|summary| summary.id == sandbox)
            .ok_or(SessionError::NoAddress)?;
        Ok((cookie, summary))
    }

    /// A session on `summary`'s daemon: the held one while it is worth keeping, or one minted and kept. One task at a
    /// time signs in to a sandbox, and those behind it take what it got.
    pub(super) async fn session(
        &self,
        cookie: &str,
        summary: &SandboxSummary,
    ) -> Result<DaemonSession, SessionError> {
        let door = self.door(format!("session:{}", summary.id));
        let _turn = door.lock().await;
        let refused = self
            .refused
            .lock()
            .ok()
            .and_then(|refused| refused.get(&summary.id).cloned());
        let held = self
            .held_session(&summary.id)
            .filter(|held| refused.as_ref() != Some(&held.token));
        let session = self.session_for(cookie, summary, held.as_ref()).await?;
        if held.as_ref() != Some(&session) {
            self.keep_session(&summary.id, &session);
        }
        Ok(session)
    }

    /// Keeps `session` as `sandbox`'s. A conversation waiting for its daemon goes on now (conversations.rs).
    pub(super) fn keep_session(&self, sandbox: &str, session: &DaemonSession) {
        let json = serde_json::to_string(session).unwrap_or_default();
        self.stored(|store| store.put_secret(&session_key(sandbox), &json));
        if let Ok(mut refused) = self.refused.lock() {
            refused.remove(sandbox);
        }
        self.daemon_known.notify_waiters();
    }

    /// Notes that `sandbox`'s daemon refused `token`: the next [`Client::session`] is a new one. The refused one stays in
    /// its place until then, so a call made meanwhile is refused as well and waits for the new one, where with none held
    /// it would say that the sandbox has no address.
    pub(super) fn refuse_session(&self, sandbox: &str, token: &str) {
        if let Ok(mut refused) = self.refused.lock() {
            refused.insert(sandbox.to_owned(), token.to_owned());
        }
    }

    pub(super) fn forget_sessions(&self) {
        if let Ok(mut refused) = self.refused.lock() {
            refused.clear();
        }
    }

    /// `sandbox`'s daemon with a new session, after it refused `token`.
    pub(super) async fn renewed(&self, sandbox: &str, token: &str) -> Result<Daemon, SessionError> {
        let (cookie, summary) = self.kept_sandbox(sandbox).await?;
        self.refuse_session(sandbox, token);
        self.minted(&cookie, &summary).await
    }

    /// Runs `call` on `sandbox`'s daemon, once more with a new session where the daemon refuses the first.
    pub(super) async fn on_daemon<T, F, Fut>(
        &self,
        sandbox: &str,
        way: Way,
        call: F,
    ) -> Result<T, SessionError>
    where
        F: Fn(Daemon) -> Fut,
        Fut: Future<Output = Result<T, HttpError>>,
    {
        let daemon = match way {
            Way::Held => self.daemon(sandbox).await.ok_or(SessionError::NoAddress)?,
            Way::Any => self.daemon_any(sandbox).await?,
        };
        let token = daemon.token.clone();
        match call(daemon).await {
            Err(error) if token_refused(&error) => {
                let again = self.renewed(sandbox, &token).await?;
                Ok(call(again).await?)
            }
            answer => Ok(answer?),
        }
    }

    /// Reads `path_and_query` of `sandbox`'s daemon.
    pub(super) async fn get<O: DeserializeOwned>(
        &self,
        sandbox: &str,
        way: Way,
        path_and_query: &str,
    ) -> Result<O, SessionError> {
        self.ask(
            sandbox,
            way,
            reqwest::Method::GET,
            path_and_query,
            None::<&()>,
        )
        .await
    }

    /// Posts `body` to `path` of `sandbox`'s daemon.
    pub(super) async fn post<O: DeserializeOwned>(
        &self,
        sandbox: &str,
        way: Way,
        path: &str,
        body: &impl Serialize,
    ) -> Result<O, SessionError> {
        self.ask(sandbox, way, reqwest::Method::POST, path, Some(body))
            .await
    }

    async fn ask<O: DeserializeOwned>(
        &self,
        sandbox: &str,
        way: Way,
        method: reqwest::Method,
        path: &str,
        body: Option<&impl Serialize>,
    ) -> Result<O, SessionError> {
        self.on_daemon(sandbox, way, |daemon| {
            let method = method.clone();
            async move {
                self.http
                    .json::<O>(
                        method,
                        &format!("{}{path}", daemon.base),
                        Auth::Bearer(&daemon.token),
                        &[],
                        body,
                    )
                    .await
                    .map(|answer| answer.value)
            }
        })
        .await
    }

    /// Reads `path_and_query` of the open sandbox's daemon.
    pub(super) async fn read_open<O: DeserializeOwned>(
        &self,
        path_and_query: &str,
    ) -> Result<O, SessionError> {
        self.open_daemon().await?.get(path_and_query).await
    }

    /// The open sandbox's daemon, to read several things of.
    pub(super) async fn open_daemon(&self) -> Result<Reads<'_>, SessionError> {
        Ok(Reads {
            client: self,
            sandbox: self.open_sandbox().await?,
        })
    }
}

/// Reads of one sandbox's daemon, on the session its link holds.
pub(super) struct Reads<'a> {
    pub(super) client: &'a Client,
    pub(super) sandbox: String,
}

impl Reads<'_> {
    pub(super) async fn get<O: DeserializeOwned>(&self, path: &str) -> Result<O, SessionError> {
        self.client.get(&self.sandbox, Way::Held, path).await
    }
}
