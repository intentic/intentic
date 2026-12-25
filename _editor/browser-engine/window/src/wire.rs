//! What this program says to the app that started it, and hears from it (the `wire` crate beside this one).

pub use intentic_browser_wire::*;
use std::os::unix::net::UnixStream;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock, PoisonError};

type Frame = (Word, Vec<u8>);

static OUT: OnceLock<Mutex<Sender<Frame>>> = OnceLock::new();

/// Sends what is said from here on to `socket`, from a thread of its own: an app that is slow to read holds nothing up.
pub fn say_to(mut socket: UnixStream) {
    let (sender, words) = channel::<Frame>();
    if OUT.set(Mutex::new(sender)).is_err() {
        return;
    }
    std::thread::spawn(move || {
        for (word, bytes) in words {
            let Ok(line) = serde_json::to_vec(&word) else {
                continue;
            };
            if write(&mut socket, &line, &bytes).is_err() {
                // The app is gone, which its reader finds out too.
                return;
            }
        }
    });
}

pub fn say(word: Word) {
    say_with(word, Vec::new());
}

pub fn say_with(word: Word, bytes: Vec<u8>) {
    if let Some(out) = OUT.get() {
        let _ = out
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .send((word, bytes));
    }
}
