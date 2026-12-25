//! What the app was asked and has not answered yet.

use crate::wire::{About, Reply, Word, say_with};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::Duration;

type Then = Box<dyn FnOnce(Reply, Vec<u8>) + Send>;

static WAITING: LazyLock<Mutex<HashMap<u64, Then>>> = LazyLock::new(Mutex::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn waiting() -> std::sync::MutexGuard<'static, HashMap<u64, Then>> {
    WAITING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Asks the app, and goes on; `then` hears the answer on the thread that reads the socket.
pub fn ask(
    about: About,
    bytes: Vec<u8>,
    then: impl FnOnce(Reply, Vec<u8>) + Send + 'static,
) -> u64 {
    let ask = NEXT.fetch_add(1, Ordering::Relaxed);
    waiting().insert(ask, Box::new(then));
    say_with(Word::Ask { ask, about }, bytes);
    ask
}

/// How long the engine's own thread, which draws every window, waits for an answer it needs before it goes on.
const AT_ONCE: Duration = Duration::from_millis(150);

/// Asks the app where the engine takes no later answer, and waits for it: none where it does not come at once.
pub fn ask_now(about: About) -> Option<(u64, Reply)> {
    let (say, heard) = sync_channel(1);
    let ask = ask(about, Vec::new(), move |reply, _| {
        let _ = say.send(reply);
    });
    let reply = heard.recv_timeout(AT_ONCE).ok();
    waiting().remove(&ask);
    reply.map(|reply| (ask, reply))
}

/// The app's answer to `ask`; one to what nobody waits for any longer is let go.
pub fn answered(ask: u64, reply: Reply, bytes: Vec<u8>) {
    let then = waiting().remove(&ask);
    if let Some(then) = then {
        then(reply, bytes);
    }
}
