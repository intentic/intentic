//! What waits for the reader in the sandboxes they are not in (redesign area 2), as the web's Home rail and its door to
//! Home read it (`useHomeAttention.ts`): one small read per other sandbox (`GET /agents/attention/mine`) every 45 s, only
//! while the app is in sight and says the board or the sandbox sheet shows ([`Request::WatchSandboxes`]). A read that
//! fails keeps the count from before and says the sandbox is asleep, never zeroes it (`mergeAttention`).
//!
//! [`Request::WatchSandboxes`]: crate::bridge::Request::WatchSandboxes

use super::Client;
use crate::bridge::{Event, SandboxWaiting};
use crate::net::Auth;
use crate::session::SessionError;
use crate::wire::counts::{ATTENTION_MINE, AgentsAttention};
use crate::wire::platform::SandboxSummary;
use crate::wire::session::SessionRefusal;
use futures_util::future::join_all;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::task::JoinHandle;

/// Between two reads of every other sandbox: the pace of the web's door to Home, ambient rather than looked at.
const EVERY: Duration = Duration::from_secs(45);
const KEY: &str = "waiting";

#[derive(Default)]
pub(super) struct Watch {
    /// The app said the board or the sandbox sheet shows.
    on: bool,
    task: Option<JoinHandle<()>>,
    readings: HashMap<String, SandboxWaiting>,
    said: Option<Vec<SandboxWaiting>>,
    /// Sandboxes that would not open for this account: not asked again until the watch is turned on afresh.
    refused: HashSet<String>,
}

impl Watch {
    fn running(&self) -> bool {
        self.task.as_ref().is_some_and(|task| !task.is_finished())
    }

    fn stop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

/// The sandboxes worth asking: each that has checked in and has an address, but the open one, whose own bar counts it.
fn others<'a>(
    sandboxes: &'a [SandboxSummary],
    open: Option<&'a str>,
) -> impl Iterator<Item = &'a SandboxSummary> {
    sandboxes.iter().filter(move |summary| {
        Some(summary.id.as_str()) != open
            && summary.daemon_url.is_some()
            && summary.last_seen_at.is_some()
    })
}

fn asleep(summary: &SandboxSummary) -> bool {
    summary
        .hosted
        .as_ref()
        .and_then(|hosted| hosted.state.as_deref())
        == Some("asleep")
}

impl Client {
    /// The board or the sandbox sheet came on screen (`on`) or left it.
    pub(super) async fn watch_sandboxes(&'static self, on: bool) {
        let kept = {
            let Ok(mut watch) = self.watch.lock() else {
                return;
            };
            if on && !watch.on {
                watch.refused.clear();
            }
            watch.on = on;
            if on && watch.readings.is_empty() {
                let kept: Vec<SandboxWaiting> =
                    self.stored(|store| store.get_json(KEY)).unwrap_or_default();
                watch.readings = kept
                    .into_iter()
                    .map(|reading| (reading.sandbox.clone(), reading))
                    .collect();
            }
            on
        };
        if kept {
            self.say_waiting().await;
        }
        self.follow_watch().await;
    }

    /// Starts the reads when the watch is on and the app in sight, and stops them otherwise.
    pub(super) async fn follow_watch(&'static self) {
        let visible = self.state.lock().await.visible;
        let Ok(mut watch) = self.watch.lock() else {
            return;
        };
        if !(watch.on && visible) {
            watch.stop();
            return;
        }
        if watch.running() {
            return;
        }
        watch.task = Some(tokio::spawn(async move {
            // allow(product-polling): other sandboxes' daemons, to which the app holds no event stream (the web's door to Home asks the same, `useHomeAttention.ts`); only while the board or the sandbox sheet shows and the app is in sight
            let mut every = tokio::time::interval(EVERY);
            every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                every.tick().await;
                self.read_waiting().await;
            }
        }));
    }

    pub(super) fn stop_watching_sandboxes(&self) {
        if let Ok(mut watch) = self.watch.lock() {
            watch.stop();
            *watch = Watch::default();
        }
    }

    /// One round: every other sandbox asked at once, an asleep machine left asleep.
    async fn read_waiting(&'static self) {
        let (asked, refused) = {
            let state = self.state.lock().await;
            let sandboxes = if state.sandboxes.is_empty() {
                self.stored(|store| store.get_json(super::SANDBOXES))
                    .unwrap_or_default()
            } else {
                state.sandboxes.clone()
            };
            let asked: Vec<SandboxSummary> =
                others(&sandboxes, state.open.as_deref()).cloned().collect();
            let refused = self
                .watch
                .lock()
                .map(|watch| watch.refused.clone())
                .unwrap_or_default();
            (asked, refused)
        };
        let reads = asked
            .iter()
            .filter(|summary| !refused.contains(&summary.id))
            .map(|summary| async move {
                if asleep(summary) {
                    return (summary.id.clone(), None);
                }
                let read = self
                    .on_daemon(&summary.id, |base, token| async move {
                        self.http
                            .json::<AgentsAttention>(
                                reqwest::Method::GET,
                                &format!("{base}{}", ATTENTION_MINE.path),
                                Auth::Bearer(&token),
                                &[],
                                None::<&()>,
                            )
                            .await
                            .map(|answer| answer.value)
                    })
                    .await;
                (summary.id.clone(), Some(read))
            });
        let read = join_all(reads).await;
        {
            let Ok(mut watch) = self.watch.lock() else {
                return;
            };
            if !watch.on {
                return;
            }
            let order: Vec<&str> = asked.iter().map(|summary| summary.id.as_str()).collect();
            watch
                .readings
                .retain(|sandbox, _| order.contains(&sandbox.as_str()));
            for (sandbox, answer) in read {
                let before = watch.readings.get(&sandbox).and_then(|kept| kept.needs_you);
                let reading = match answer {
                    Some(Ok(attention)) => SandboxWaiting {
                        sandbox: sandbox.clone(),
                        needs_you: Some(attention.needs_you),
                        working: Some(attention.working),
                        asleep: false,
                    },
                    Some(Err(SessionError::Refused(
                        SessionRefusal::Forbidden(_)
                        | SessionRefusal::Unauthorized(_)
                        | SessionRefusal::StepUp(_)
                        | SessionRefusal::EmailSignInOff,
                    ))) => {
                        watch.refused.insert(sandbox.clone());
                        watch.readings.remove(&sandbox);
                        continue;
                    }
                    Some(Err(error)) => {
                        log::info!("what waits in {sandbox}: {error}");
                        SandboxWaiting {
                            sandbox: sandbox.clone(),
                            needs_you: before,
                            working: None,
                            asleep: true,
                        }
                    }
                    None => SandboxWaiting {
                        sandbox: sandbox.clone(),
                        needs_you: before,
                        working: None,
                        asleep: true,
                    },
                };
                watch.readings.insert(sandbox, reading);
            }
        }
        self.say_waiting().await;
    }

    /// Says the readings, in the sandbox list's order, when they changed since last said.
    async fn say_waiting(&self) {
        let sandboxes: Vec<String> = {
            let state = self.state.lock().await;
            state
                .sandboxes
                .iter()
                .map(|summary| summary.id.clone())
                .collect()
        };
        let said = {
            let Ok(mut watch) = self.watch.lock() else {
                return;
            };
            let mut readings: Vec<SandboxWaiting> = watch.readings.values().cloned().collect();
            readings.sort_by_key(|reading| {
                sandboxes
                    .iter()
                    .position(|sandbox| *sandbox == reading.sandbox)
                    .unwrap_or(usize::MAX)
            });
            if watch.said.as_ref() == Some(&readings) {
                return;
            }
            watch.said = Some(readings.clone());
            readings
        };
        self.stored(|store| store.put_json(KEY, &said));
        self.emit(Event::Waiting { sandboxes: said });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn asks_every_sandbox_that_checked_in_but_the_open_one() {
        let row = |id: &str, seen: bool, address: bool| -> SandboxSummary {
            serde_json::from_value(json!({
                "id": id, "name": id, "image": null,
                "daemonUrl": address.then_some("https://d.test"),
                "lastSeenAt": seen.then_some("2026-12-01T00:00:00.000Z"),
                "token": null, "providedAddress": false, "localHostname": null, "hosted": null,
            }))
            .unwrap()
        };
        let sandboxes = [
            row("open", true, true),
            row("other", true, true),
            row("unfinished", false, true),
            row("nowhere", true, false),
        ];
        let asked: Vec<&str> = others(&sandboxes, Some("open"))
            .map(|summary| summary.id.as_str())
            .collect();
        assert_eq!(asked, ["other"]);
    }
}
