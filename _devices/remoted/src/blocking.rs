//! Waiting on the runtime's signals (a watch channel, a `Notify`) from a thread of remoted's own, such as the capture
//! threads of the sound and the cameras: the thread is parked until one of them wakes it, never woken on a timer.
//! Only futures that need no reactor or timer of the runtime's may be waited on here.

use std::future::Future;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};

/// Runs `future` to its end on this thread, parked between its wakes.
pub fn block_on<F: Future>(future: F) -> F::Output {
    struct Unpark(std::thread::Thread);

    impl Wake for Unpark {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }

        fn wake_by_ref(self: &Arc<Self>) {
            self.0.unpark();
        }
    }

    let waker = Waker::from(Arc::new(Unpark(std::thread::current())));
    let mut context = Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    loop {
        if let Poll::Ready(out) = future.as_mut().poll(&mut context) {
            return out;
        }
        // A wake between the poll and here leaves the token set, so this returns at once and polls again.
        std::thread::park();
    }
}

/// Resolves as soon as either does.
pub async fn either(a: impl Future<Output = ()>, b: impl Future<Output = ()>) {
    futures_util::future::select(std::pin::pin!(a), std::pin::pin!(b)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_thread_waits_on_a_watch_channel_and_wakes_when_it_moves() {
        let (sender, mut receiver) = tokio::sync::watch::channel(false);
        let waiting = std::thread::spawn(move || {
            block_on(async { receiver.wait_for(|on| *on).await.map(|on| *on) })
        });
        sender.send(true).unwrap();
        assert!(waiting.join().unwrap().is_ok_and(|on| on));
    }

    #[test]
    fn either_ends_with_the_first() {
        let notify = Arc::new(tokio::sync::Notify::new());
        let woken = notify.clone();
        let waiting = std::thread::spawn(move || {
            block_on(either(std::future::pending(), woken.notified()));
        });
        notify.notify_one();
        waiting.join().unwrap();
    }
}
