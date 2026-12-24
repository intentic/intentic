//! Whose data the core handles. The time from one sign-out to the next is one visit, and every call and every read in
//! the background belongs to the one it started in. A sign-out ends it: what still ran is dropped where it waits, and
//! what it would have kept or said is neither, so nothing of an account that is gone comes back.

use super::{Client, State};
use std::future::Future;
use std::sync::{PoisonError, RwLock};
use tokio::sync::{MutexGuard, watch};
use tokio::task::JoinHandle;

tokio::task_local! {
    /// The visit this work belongs to.
    static VISIT: u64;
}

pub(super) struct Visits {
    /// The number of the visit that goes on. Held for reading while something is kept or said.
    now: RwLock<u64>,
    /// How many have ended.
    ended: watch::Sender<u64>,
}

impl Default for Visits {
    fn default() -> Self {
        Visits {
            now: RwLock::new(0),
            ended: watch::Sender::new(0),
        }
    }
}

impl Client {
    /// Runs `work` as part of the visit it is called in: `None` once a sign-out ended that one.
    pub(super) fn on_visit<T>(
        &self,
        work: impl Future<Output = T>,
    ) -> impl Future<Output = Option<T>> {
        let visit = VISIT.try_with(|visit| *visit).unwrap_or_else(|_| {
            *self
                .visits
                .now
                .read()
                .unwrap_or_else(PoisonError::into_inner)
        });
        let ended = self.visits.ended.subscribe();
        async move {
            tokio::select! {
                biased;
                () = over(ended, visit) => None,
                done = VISIT.scope(visit, work) => Some(done),
            }
        }
    }

    /// Starts `work` in the background, as part of the visit it is started in.
    pub(super) fn spawn(
        &'static self,
        work: impl Future<Output = ()> + Send + 'static,
    ) -> JoinHandle<()> {
        let work = self.on_visit(work);
        tokio::spawn(async move {
            work.await;
        })
    }

    /// The state, for work whose visit goes on. For any other it never comes: that work is about to be dropped.
    pub(super) async fn state(&self) -> MutexGuard<'_, State> {
        let state = self.state.lock().await;
        if self.during(|| ()).is_some() {
            return state;
        }
        drop(state);
        std::future::pending().await
    }

    /// Does what keeps or says something, unless the visit it belongs to is over. Never one inside another.
    pub(super) fn during<T>(&self, work: impl FnOnce() -> T) -> Option<T> {
        let now = self
            .visits
            .now
            .read()
            .unwrap_or_else(PoisonError::into_inner);
        let mine = VISIT.try_with(|visit| *visit).unwrap_or(*now);
        (mine == *now).then(work)
    }

    /// Ends the visit, with `forget` between the last thing kept or said in it and the first of the next. What calls it
    /// waits for nothing afterwards: it would be dropped there.
    pub(super) fn end_visit(&self, forget: impl FnOnce()) {
        let mut now = self
            .visits
            .now
            .write()
            .unwrap_or_else(PoisonError::into_inner);
        forget();
        *now += 1;
        self.visits.ended.send_replace(*now);
    }
}

async fn over(mut ended: watch::Receiver<u64>, visit: u64) {
    while *ended.borrow_and_update() <= visit {
        if ended.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}
