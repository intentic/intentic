//! Which sandbox opens when nothing names one (a sign-in, or the open one gone): the one this person used last, on
//! whichever of their devices, as the web opens it (`client/sandbox/recentSandboxes.ts`). The account keeps the list
//! among its preferences, and the app puts its own use there too.

use super::{Client, State};
use crate::session::SessionError;
use crate::wire::platform::Preferences;
use std::time::Duration;

/// The account's preference with the ids last used, the latest first, a dot between them.
const RECENT: &str = "ui-recent-sandboxes";
/// How many it keeps: the latest may have been removed since.
const KEPT: usize = 6;
/// How long a sign-in waits to hear of them before it opens the first there is.
const PATIENCE: Duration = Duration::from_secs(5);

/// An id as the platform makes them, which is what the dots stand between.
fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn read(preferences: &Preferences) -> Vec<String> {
    let raw = preferences.values.get(RECENT);
    raw.map(|raw| {
        raw.split('.')
            .filter(|id| is_id(id))
            .map(str::to_owned)
            .collect()
    })
    .unwrap_or_default()
}

/// The preference once `id` is in use; none where it says so already.
fn noted(recent: &[String], id: &str) -> Option<String> {
    if !is_id(id) || recent.first().is_some_and(|first| first == id) {
        return None;
    }
    let others = recent
        .iter()
        .map(String::as_str)
        .filter(|other| *other != id);
    let kept: Vec<&str> = std::iter::once(id).chain(others).take(KEPT).collect();
    Some(kept.join("."))
}

impl State {
    /// The latest of `recent` that has an address, else the first that has one, or failing that the first that is no
    /// unfinished setup of this person's own: that one is theirs to finish, and does not open by itself.
    pub(super) fn first_open(&self, recent: &[String]) -> Option<String> {
        let at = |id: &String| {
            self.sandboxes
                .iter()
                .find(|sandbox| &sandbox.id == id && sandbox.daemon_url.is_some())
        };
        let there = || self.sandboxes.iter().find(|one| one.daemon_url.is_some());
        recent
            .iter()
            .find_map(at)
            .or_else(there)
            .or_else(|| self.sandboxes.iter().find(|one| !super::unfinished(one)))
            .map(|sandbox| sandbox.id.clone())
    }
}

impl Client {
    /// The sandbox to open where none is. The account is asked what was used last only where there is a choice.
    pub(super) async fn first_to_open(&self) -> Option<String> {
        let (first, choice) = {
            let state = self.state().await;
            let there = state
                .sandboxes
                .iter()
                .filter(|one| one.daemon_url.is_some());
            (state.first_open(&[])?, there.count() > 1)
        };
        if !choice {
            return Some(first);
        }
        let recent = match tokio::time::timeout(PATIENCE, self.recents()).await {
            Ok(Ok((_, recent))) => recent,
            Ok(Err(error)) => {
                log::info!("last used: {error}");
                Vec::new()
            }
            Err(_) => Vec::new(),
        };
        let state = self.state().await;
        if state.has_open() {
            return None;
        }
        state.first_open(&recent)
    }

    /// The person is in `sandbox` now. Said again for the same one, it asks nothing.
    pub(super) fn note_used(&'static self, sandbox: String) {
        self.spawn(async move {
            if self.state().await.noted.as_ref() == Some(&sandbox) {
                return;
            }
            let said = async {
                let (cookie, recent) = self.recents().await?;
                if let Some(value) = noted(&recent, &sandbox) {
                    let used = Preferences::of(RECENT, value);
                    self.platform().set_preferences(&cookie, &used).await?;
                }
                Ok::<(), SessionError>(())
            };
            match said.await {
                Ok(()) => self.state().await.noted = Some(sandbox),
                Err(error) => log::info!("last used: {error}"),
            }
        });
    }

    async fn recents(&self) -> Result<(String, Vec<String>), SessionError> {
        let platform = self.state().await.platform.clone();
        let cookie = platform.ok_or(SessionError::SignedOut)?.cookie;
        let recent = read(&self.platform().preferences(&cookie).await?);
        Ok((cookie, recent))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::platform::SandboxSummary;

    fn sandbox(id: &str, address: bool) -> SandboxSummary {
        let sample: serde_json::Value =
            serde_json::from_str(include_str!("../wire/samples/platform.json")).unwrap();
        let lists = sample["sandbox.list:output"].as_object().unwrap();
        let mut row: SandboxSummary =
            serde_json::from_value(lists.values().next().unwrap()["sandboxes"][0].clone()).unwrap();
        row.id = id.to_owned();
        row.daemon_url = address.then(|| format!("https://{id}.test"));
        row
    }

    fn words(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn the_one_used_last_opens_where_it_can() {
        let state = State {
            sandboxes: vec![sandbox("a", true), sandbox("b", true), sandbox("c", false)],
            ..State::default()
        };
        let opens = |recent: &[&str]| state.first_open(&words(recent));
        assert_eq!(opens(&["b", "a"]).as_deref(), Some("b"));
        // One that is gone, and one that never had an address, open nothing.
        assert_eq!(opens(&["gone", "c", "b"]).as_deref(), Some("b"));
        assert_eq!(opens(&["gone"]).as_deref(), Some("a"));
        assert_eq!(opens(&[]).as_deref(), Some("a"));
    }

    #[test]
    fn a_use_goes_first_and_six_are_kept() {
        let kept = words(&["a", "b", "c", "d", "e", "f"]);
        assert_eq!(noted(&kept, "a"), None);
        assert_eq!(noted(&kept, "c").as_deref(), Some("c.a.b.d.e.f"));
        assert_eq!(noted(&kept, "g").as_deref(), Some("g.a.b.c.d.e"));
        assert_eq!(noted(&[], "a").as_deref(), Some("a"));
        assert_eq!(noted(&[], "no.id"), None);
    }

    #[test]
    fn what_is_no_id_is_left_out() {
        let said = |raw: &str| read(&Preferences::of(RECENT, raw.to_owned()));
        assert_eq!(said("a.b-1.c_2"), ["a", "b-1", "c_2"]);
        assert_eq!(said("a..b c.d"), ["a", "d"]);
        assert!(read(&Preferences::default()).is_empty());
    }
}
