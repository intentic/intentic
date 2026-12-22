//! The change feed: a generation per checkout Node asked netd to count, moving whenever anything a `git status`
//! there reads may have changed. Every watch lives in one inotify instance, whose one queue orders every event, so a
//! sync that creates a sentinel and waits to read its event back has counted every write that finished before it.
//!
//! A read error no longer turns the feed off for good (2026-10-05): every count reads as unknown, the inotify instance
//! is opened again with backoff and every checkout watched again, and each count moves past where it stood, since what
//! happened meanwhile went unseen.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{Stream, StreamExt};
use inotify::{EventMask, EventOwned, Inotify, WatchDescriptor, WatchMask, Watches};
use netd_wire::WatchedCheckout;
use relay::Backoff;
use tokio::sync::watch;

// What the reader reads: one inotify instance's events, boxed so a reopened instance takes its place.
type Events = Pin<Box<dyn Stream<Item = std::io::Result<EventOwned>> + Send>>;

// Between attempts to open the feed again after its reader failed.
const REOPEN: Backoff = Backoff::new(
    Duration::from_secs(1),
    Duration::from_secs(60),
    Duration::from_secs(60),
);

// What a git dir holds that a status reads: the index, HEAD, and the heads of a merge, pick, revert or rebase underway.
const CHECKOUT_FILES: [&str; 6] = [
    "index",
    "HEAD",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "REBASE_HEAD",
];

// Past this, a sync answers that nothing is known rather than keep a caller waiting on a reader that fell behind.
const SYNC_PATIENCE: Duration = Duration::from_secs(2);

// A write through a mapping is no MODIFY; the file it was opened for writing by still closes.
fn tree_mask() -> WatchMask {
    WatchMask::CREATE
        | WatchMask::CLOSE_WRITE
        | WatchMask::DELETE
        | WatchMask::MODIFY
        | WatchMask::ATTRIB
        | WatchMask::MOVED_FROM
        | WatchMask::MOVED_TO
        | WatchMask::DELETE_SELF
        | WatchMask::MOVE_SELF
        | WatchMask::ONLYDIR
}

fn git_mask() -> WatchMask {
    WatchMask::CREATE
        | WatchMask::DELETE
        | WatchMask::MODIFY
        | WatchMask::MOVED_FROM
        | WatchMask::MOVED_TO
        | WatchMask::ONLYDIR
}

#[derive(Debug)]
enum Watched {
    /// A directory of the checkout rooted at this path.
    Tree(PathBuf),
    /// A git dir: some checkout's own (its index and HEAD), some checkouts' common one (their packed refs), or both.
    GitDir(PathBuf),
    /// A directory under this common dir's `refs`.
    Refs(PathBuf),
    /// This common dir's `info`, where `exclude` lives.
    Info(PathBuf),
    Sentinel,
}

#[derive(Debug)]
struct Checkout {
    generation: u64,
    git_dir: PathBuf,
    common_dir: PathBuf,
    /// Every watched directory of the tree, and where it stands.
    trees: HashMap<WatchDescriptor, PathBuf>,
    /// Directories still to be walked for new watches, none under another, and whether a walker is draining them.
    owed: Vec<PathBuf>,
    /// The index was written: a file it tracks may sit in a directory the ignore rules left unwatched.
    index_owed: bool,
    walking: bool,
    /// A watch the kernel refused (its limit): some change here could go unseen, so no count is claimed.
    blind: bool,
    /// Whether its first walk has finished: a count claimed before every directory is watched could miss a write.
    walked: bool,
}

impl Checkout {
    /// Owes `from` a walk, dropping what it covers; answers whether a walker has to be started for it.
    fn owe(&mut self, from: PathBuf) -> bool {
        if !self.owed.iter().any(|owed| from.starts_with(owed)) {
            self.owed.retain(|owed| !owed.starts_with(&from));
            self.owed.push(from);
        }
        !std::mem::replace(&mut self.walking, true)
    }

    /// The index moved; answers as `owe` does.
    fn owe_index(&mut self) -> bool {
        self.index_owed = true;
        !std::mem::replace(&mut self.walking, true)
    }
}

/// A directory renamed out of its parent, until the next event says where it went.
struct Leaving {
    cookie: u32,
    root: PathBuf,
    path: PathBuf,
}

#[derive(Default)]
struct State {
    checkouts: HashMap<PathBuf, Checkout>,
    watched: HashMap<WatchDescriptor, Watched>,
    leaving: Option<Leaving>,
}

/// What watching one directory of a checkout came to.
#[derive(Debug, PartialEq, Eq)]
enum Added {
    New,
    Known,
    /// Gone from the disk before its watch landed, or refused by the kernel (the checkout is blind then).
    Unwatched,
    /// Nobody counts the checkout any more.
    Uncounted,
}

impl State {
    fn bump_where(&mut self, wanted: impl Fn(&Checkout) -> bool) {
        for checkout in self
            .checkouts
            .values_mut()
            .filter(|checkout| wanted(checkout))
        {
            checkout.generation += 1;
        }
    }

    // Keeps every watched directory's path true through renames: a watch holds a directory, not its path. A rename is two
    // events with one cookie; one whose second half is not the next event went out of what is watched here, and its
    // watches are answered for removal (one that comes later is walked as a new directory).
    fn follow_rename(
        &mut self,
        wd: &WatchDescriptor,
        mask: EventMask,
        cookie: u32,
        name: Option<&OsStr>,
    ) -> Vec<WatchDescriptor> {
        let here = match (self.watched.get(wd), name) {
            (Some(Watched::Tree(root)), Some(name)) if mask.contains(EventMask::ISDIR) => self
                .checkouts
                .get(root)
                .and_then(|checkout| checkout.trees.get(wd))
                .map(|at| (root.clone(), at.join(name))),
            _ => None,
        };
        let mut gone = Vec::new();
        if let Some(left) = self.leaving.take()
            && let Some(checkout) = self.checkouts.get_mut(&left.root)
        {
            match &here {
                Some((root, to))
                    if mask.contains(EventMask::MOVED_TO)
                        && cookie == left.cookie
                        && *root == left.root =>
                {
                    for at in checkout.trees.values_mut().chain(&mut checkout.owed) {
                        if let Ok(rest) = at.strip_prefix(&left.path) {
                            *at = to.join(rest).components().collect();
                        }
                    }
                }
                _ => {
                    checkout.trees.retain(|wd, at| {
                        let stays = !at.starts_with(&left.path);
                        if !stays {
                            gone.push(wd.clone());
                        }
                        stays
                    });
                    for wd in &gone {
                        self.watched.remove(wd);
                    }
                }
            }
        }
        if mask.contains(EventMask::MOVED_FROM)
            && let Some((root, path)) = here
        {
            self.leaving = Some(Leaving { cookie, root, path });
        }
        gone
    }

    fn bump(&mut self, dir: &Path) {
        if let Some(checkout) = self.checkouts.get_mut(dir) {
            checkout.generation += 1;
        }
    }
}

pub struct Feed {
    watches: Mutex<Watches>,
    state: Mutex<State>,
    sentinels: PathBuf,
    next_sentinel: AtomicU64,
    /// The highest sentinel the reader has read back.
    seen: watch::Sender<u64>,
    /// The reader failed and the feed is not open again yet: every count is unknown.
    stalled: AtomicBool,
    /// Directories the walks listed, for a test of what they cost.
    #[cfg(test)]
    listed: AtomicU64,
}

impl Feed {
    /// Starts the feed with its sentinels under `sentinels` (created here); the reader runs until the process ends.
    pub fn start(sentinels: PathBuf) -> anyhow::Result<Arc<Self>> {
        let (feed, events) = Self::open(sentinels)?;
        tokio::spawn(feed.clone().read(events));
        Ok(feed)
    }

    fn open(sentinels: PathBuf) -> anyhow::Result<(Arc<Self>, Events)> {
        std::fs::create_dir_all(&sentinels)?;
        let inotify = Inotify::init()?;
        let events = inotify.into_event_stream(vec![0_u8; 64 * 1024])?;
        let mut watches = events.watches();
        let sentinel = watches.add(&sentinels, WatchMask::CREATE | WatchMask::ONLYDIR)?;
        let feed = Arc::new(Self {
            watches: Mutex::new(watches),
            state: Mutex::new(State::default()),
            sentinels,
            next_sentinel: AtomicU64::new(0),
            seen: watch::Sender::new(0),
            stalled: AtomicBool::new(false),
            #[cfg(test)]
            listed: AtomicU64::new(0),
        });
        feed.state
            .lock()
            .expect("feed state poisoned")
            .watched
            .insert(sentinel, Watched::Sentinel);
        Ok((feed, Box::pin(events)))
    }

    // A new inotify instance in place of the failed one, every checkout watched again on it, each count moved past where
    // it stood: nothing that changed while the reader was down was seen.
    async fn reopen(self: Arc<Self>) -> anyhow::Result<Events> {
        let inotify = Inotify::init()?;
        let events = inotify.into_event_stream(vec![0_u8; 64 * 1024])?;
        let mut watches = events.watches();
        let sentinel = watches.add(&self.sentinels, WatchMask::CREATE | WatchMask::ONLYDIR)?;
        let counted: Vec<(WatchedCheckout, u64)> = {
            let mut state = self.state.lock().expect("feed state poisoned");
            state.watched.clear();
            state.leaving = None;
            state.watched.insert(sentinel, Watched::Sentinel);
            state
                .checkouts
                .drain()
                .map(|(dir, checkout)| {
                    (
                        WatchedCheckout {
                            dir: dir.to_string_lossy().into_owned(),
                            git_dir: checkout.git_dir.to_string_lossy().into_owned(),
                            common_dir: checkout.common_dir.to_string_lossy().into_owned(),
                        },
                        checkout.generation,
                    )
                })
                .collect()
        };
        *self.watches.lock().expect("feed watches poisoned") = watches;
        let feed = self.clone();
        tokio::task::spawn_blocking(move || {
            for (checkout, was) in counted {
                feed.watch(&checkout);
                if let Some(again) = feed
                    .state
                    .lock()
                    .expect("feed state poisoned")
                    .checkouts
                    .get_mut(Path::new(&checkout.dir))
                {
                    again.generation += was + 1;
                }
            }
        })
        .await?;
        self.stalled.store(false, Ordering::Relaxed);
        Ok(Box::pin(events))
    }

    /// Counts a checkout from now on: its tree as git sees it, and the git files a status reads. Again for one already
    /// counted, it only adds watches for directories that appeared since.
    pub fn watch(self: &Arc<Self>, checkout: &WatchedCheckout) {
        let dir = PathBuf::from(&checkout.dir);
        let git_dir = PathBuf::from(&checkout.git_dir);
        let common_dir = PathBuf::from(&checkout.common_dir);
        {
            let mut state = self.state.lock().expect("feed state poisoned");
            state
                .checkouts
                .entry(dir.clone())
                .or_insert_with(|| Checkout {
                    generation: 0,
                    git_dir: git_dir.clone(),
                    common_dir: common_dir.clone(),
                    trees: HashMap::new(),
                    owed: Vec::new(),
                    index_owed: false,
                    walking: false,
                    blind: false,
                    walked: false,
                });
        }
        self.add(&git_dir, git_mask(), Watched::GitDir(git_dir.clone()));
        self.add(&common_dir, git_mask(), Watched::GitDir(common_dir.clone()));
        self.add(
            &common_dir.join("info"),
            git_mask(),
            Watched::Info(common_dir.clone()),
        );
        for refs in directories_under(&common_dir.join("refs")) {
            self.add(&refs, git_mask(), Watched::Refs(common_dir.clone()));
        }
        let walks = self
            .state
            .lock()
            .expect("feed state poisoned")
            .checkouts
            .get_mut(&dir)
            .is_some_and(|checkout| checkout.owe(dir.clone()));
        if walks {
            self.drain(&dir);
        }
    }

    /// Stops counting the checkout at `dir`, and drops its git dirs' watches once no other checkout reads them.
    pub fn unwatch(&self, dir: &str) {
        let dir = PathBuf::from(dir);
        let mut state = self.state.lock().expect("feed state poisoned");
        let Some(checkout) = state.checkouts.remove(&dir) else {
            return;
        };
        let mut drop: Vec<WatchDescriptor> = checkout.trees.into_keys().collect();
        let shared = |path: &Path| {
            state
                .checkouts
                .values()
                .any(|other| other.git_dir == path || other.common_dir == path)
        };
        for path in [&checkout.git_dir, &checkout.common_dir] {
            if !shared(path) {
                drop.extend(
                    state
                        .watched
                        .iter()
                        .filter_map(|(wd, watched)| match watched {
                            Watched::GitDir(of) | Watched::Refs(of) | Watched::Info(of)
                                if of == path =>
                            {
                                Some(wd.clone())
                            }
                            _ => None,
                        }),
                );
            }
        }
        let mut watches = self.watches.lock().expect("feed watches poisoned");
        for wd in drop {
            state.watched.remove(&wd);
            let _ = watches.remove(wd);
        }
    }

    /// Forgets every checkout: a daemon that just started names again the ones it wants counted.
    pub fn reset(&self) {
        let dirs: Vec<PathBuf> = self
            .state
            .lock()
            .expect("feed state poisoned")
            .checkouts
            .keys()
            .cloned()
            .collect();
        for dir in dirs {
            self.unwatch(&dir.to_string_lossy());
        }
    }

    /// Each checkout's generation, once every write that finished before this call has been read: null for one not
    /// counted, one a watch was refused for, or when the reader did not catch up in time.
    pub async fn sync(&self, dirs: &[String]) -> Vec<Option<u64>> {
        let sentinel = self.next_sentinel.fetch_add(1, Ordering::Relaxed) + 1;
        let path = self.sentinels.join(sentinel.to_string());
        let caught_up = std::fs::write(&path, b"").is_ok() && {
            let mut seen = self.seen.subscribe();
            tokio::time::timeout(SYNC_PATIENCE, seen.wait_for(|seen| *seen >= sentinel))
                .await
                .is_ok_and(|read| read.is_ok())
        };
        let _ = std::fs::remove_file(&path);
        let state = self.state.lock().expect("feed state poisoned");
        dirs.iter()
            .map(|dir| {
                state
                    .checkouts
                    .get(Path::new(dir))
                    .filter(|checkout| {
                        caught_up
                            && checkout.walked
                            && !checkout.blind
                            && !self.stalled.load(Ordering::Relaxed)
                    })
                    .map(|checkout| checkout.generation)
            })
            .collect()
    }

    // Watches a git dir, its refs or its info: what it is watched as says which checkouts it moves.
    fn add(&self, path: &Path, mask: WatchMask, watched: Watched) {
        let added = self
            .watches
            .lock()
            .expect("feed watches poisoned")
            .add(path, mask);
        match added {
            Ok(wd) => {
                self.state
                    .lock()
                    .expect("feed state poisoned")
                    .watched
                    .insert(wd, watched);
            }
            // A directory gone before its watch landed has nothing left to report.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            // What moves there would go unseen by every checkout that reads it.
            Err(error) => {
                tracing::warn!(%error, path = %path.display(), "the change feed could not watch a directory");
                let mut state = self.state.lock().expect("feed state poisoned");
                for checkout in state.checkouts.values_mut() {
                    let reads = match &watched {
                        Watched::Tree(_) | Watched::Sentinel => false,
                        Watched::GitDir(dir) => {
                            checkout.git_dir == *dir || checkout.common_dir == *dir
                        }
                        Watched::Refs(common) | Watched::Info(common) => {
                            checkout.common_dir == *common
                        }
                    };
                    checkout.blind |= reads;
                }
            }
        }
    }

    // Watches one directory of the checkout at `root`. A directory already watched keeps its watch and takes the path it
    // was found at. A checkout let go meanwhile gets none: nothing would ever remove it.
    fn add_tree(&self, root: &Path, dir: &Path) -> Added {
        let added = self
            .watches
            .lock()
            .expect("feed watches poisoned")
            .add(dir, tree_mask());
        let mut state = self.state.lock().expect("feed state poisoned");
        let Some(checkout) = state.checkouts.get_mut(root) else {
            if let Ok(wd) = added {
                drop(state);
                let _ = self
                    .watches
                    .lock()
                    .expect("feed watches poisoned")
                    .remove(wd);
            }
            return Added::Uncounted;
        };
        match added {
            Ok(wd) => {
                let known = checkout
                    .trees
                    .insert(wd.clone(), dir.to_path_buf())
                    .is_some();
                state.watched.insert(wd, Watched::Tree(root.to_path_buf()));
                if known { Added::Known } else { Added::New }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                Added::Unwatched
            }
            Err(error) => {
                tracing::warn!(%error, path = %dir.display(), "the change feed could not watch a directory");
                checkout.blind = true;
                Added::Unwatched
            }
        }
    }

    // Watches every directory of the checkout at `root`, at or under each of `from`, that a status there reads; bumps once
    // they are all watched, since a change landing before a watch did is otherwise unseen. Listed again until a pass
    // watches nothing new: a directory made after its parent was listed and before the parent was watched had no event.
    fn walk_into(&self, root: &Path, from: &[PathBuf]) {
        let Some((git_dir, common_dir)) = self.git_dirs_of(root) else {
            return;
        };
        let tracked = tracked_directories(&git_dir);
        for from in from {
            loop {
                let mut grew = false;
                let dirs = tree_directories(root, from, tracked.as_ref(), &common_dir);
                #[cfg(test)]
                self.listed.fetch_add(dirs.len() as u64, Ordering::Relaxed);
                for dir in dirs {
                    match self.add_tree(root, &dir) {
                        Added::New => grew = true,
                        Added::Known | Added::Unwatched => {}
                        Added::Uncounted => return,
                    }
                }
                if !grew {
                    break;
                }
            }
        }
        let mut state = self.state.lock().expect("feed state poisoned");
        state.bump(root);
        // The first walk owed is the whole checkout (`watch`), before any watch in it could owe another.
        if let Some(checkout) = state.checkouts.get_mut(root) {
            checkout.walked = true;
        }
    }

    // Watches the directories the index just written tracks files in and no walk watches; bumps only when there was one,
    // the write of the index itself being counted already.
    fn watch_tracked(&self, root: &Path) {
        let Some((git_dir, _)) = self.git_dirs_of(root) else {
            return;
        };
        let watched: HashSet<PathBuf> = match self
            .state
            .lock()
            .expect("feed state poisoned")
            .checkouts
            .get(root)
        {
            Some(checkout) => checkout.trees.values().cloned().collect(),
            None => return,
        };
        let mut grew = false;
        let tracked = tracked_directories(&git_dir).unwrap_or_default();
        for dir in tracked_beyond(root, root, &tracked, &watched) {
            grew |= self.add_tree(root, &dir) == Added::New;
        }
        if grew {
            self.state.lock().expect("feed state poisoned").bump(root);
        }
    }

    fn git_dirs_of(&self, root: &Path) -> Option<(PathBuf, PathBuf)> {
        let state = self.state.lock().expect("feed state poisoned");
        let checkout = state.checkouts.get(root)?;
        Some((checkout.git_dir.clone(), checkout.common_dir.clone()))
    }

    // One walker per checkout: a burst of new directories is walked together, each of them once.
    fn drain(&self, root: &Path) {
        loop {
            let (owed, index_owed) = {
                let mut state = self.state.lock().expect("feed state poisoned");
                let Some(checkout) = state.checkouts.get_mut(root) else {
                    return;
                };
                if checkout.owed.is_empty() && !checkout.index_owed {
                    checkout.walking = false;
                    return;
                }
                (
                    std::mem::take(&mut checkout.owed),
                    std::mem::take(&mut checkout.index_owed),
                )
            };
            if !owed.is_empty() {
                self.walk_into(root, &owed);
            }
            if index_owed {
                self.watch_tracked(root);
            }
        }
    }

    fn drain_off_the_reader(self: &Arc<Self>, root: PathBuf) {
        let feed = self.clone();
        tokio::task::spawn_blocking(move || feed.drain(&root));
    }

    fn owe_where(
        self: &Arc<Self>,
        state: &mut State,
        wanted: impl Fn(&Checkout) -> bool,
        owe: impl Fn(&Path, &mut Checkout) -> bool,
    ) {
        for (root, checkout) in &mut state.checkouts {
            if wanted(checkout) && owe(root, checkout) {
                self.drain_off_the_reader(root.clone());
            }
        }
    }

    async fn read(self: Arc<Self>, mut events: Events) {
        loop {
            let why = match events.next().await {
                Some(Ok(event)) => {
                    self.handle(event.wd, event.mask, event.cookie, event.name.as_deref());
                    continue;
                }
                Some(Err(error)) => error.to_string(),
                None => "its events ended".to_owned(),
            };
            tracing::error!(%why, "the change feed stopped reading; every count is unknown until it reads again");
            self.stalled.store(true, Ordering::Relaxed);
            let mut retry = REOPEN;
            // allow(product-polling): reopen with backoff after the inotify reader failed; nothing announces that a new
            // instance would now open.
            events = loop {
                tokio::time::sleep(retry.after(Duration::ZERO)).await;
                match self.clone().reopen().await {
                    Ok(reopened) => break reopened,
                    Err(error) => {
                        tracing::warn!(%error, "the change feed could not open again; trying again")
                    }
                }
            };
            tracing::info!("the change feed reads again; every checkout counts as changed");
        }
    }

    fn handle(
        self: &Arc<Self>,
        wd: WatchDescriptor,
        mask: EventMask,
        cookie: u32,
        name: Option<&OsStr>,
    ) {
        let mut state = self.state.lock().expect("feed state poisoned");
        if mask.contains(EventMask::Q_OVERFLOW) {
            tracing::warn!("the change feed's queue overflowed; every checkout counts as changed");
            state.bump_where(|_| true);
            return;
        }
        let left = state.follow_rename(&wd, mask, cookie, name);
        if !left.is_empty() {
            let mut watches = self.watches.lock().expect("feed watches poisoned");
            for wd in left {
                let _ = watches.remove(wd);
            }
        }
        let Some(watched) = state.watched.get(&wd) else {
            return;
        };
        let file = name;
        let name = name.and_then(OsStr::to_str);
        match watched {
            Watched::Sentinel => {
                if let Some(sentinel) = name.and_then(|name| name.parse::<u64>().ok()) {
                    self.seen.send_if_modified(|seen| {
                        let later = sentinel > *seen;
                        *seen = (*seen).max(sentinel);
                        later
                    });
                }
            }
            Watched::Tree(root) => {
                let root = root.clone();
                state.bump(&root);
                if mask.contains(EventMask::IGNORED) {
                    state.watched.remove(&wd);
                    if let Some(checkout) = state.checkouts.get_mut(&root) {
                        checkout.trees.remove(&wd);
                    }
                } else if let Some(checkout) = state.checkouts.get_mut(&root)
                    && let Some(at) = checkout.trees.get(&wd).cloned()
                    && let Some(from) = walk_owed(at, mask, file)
                {
                    // A directory moved while a walk is listing where it stood: only a walk of everything is sure to find it.
                    let from = if checkout.walking && mask.contains(EventMask::MOVED_TO) {
                        root.clone()
                    } else {
                        from
                    };
                    if checkout.owe(from) {
                        self.drain_off_the_reader(root);
                    }
                }
            }
            Watched::GitDir(dir) => {
                let dir = dir.clone();
                match name {
                    Some(file) if CHECKOUT_FILES.contains(&file) => {
                        state.bump_where(|checkout| checkout.git_dir == dir);
                        if file == "index" {
                            self.owe_where(
                                &mut state,
                                |checkout| checkout.git_dir == dir,
                                |_, checkout| checkout.owe_index(),
                            );
                        }
                    }
                    Some("packed-refs") => state.bump_where(|checkout| checkout.common_dir == dir),
                    _ => {}
                }
            }
            Watched::Refs(common) => {
                let common = common.clone();
                state.bump_where(|checkout| checkout.common_dir == common);
                let grown = mask.contains(EventMask::ISDIR)
                    && mask.intersects(EventMask::CREATE | EventMask::MOVED_TO);
                drop(state);
                if grown {
                    let refs = common.join("refs");
                    for dir in directories_under(&refs) {
                        self.add(&dir, git_mask(), Watched::Refs(common.clone()));
                    }
                    self.state
                        .lock()
                        .expect("feed state poisoned")
                        .bump_where(|checkout| checkout.common_dir == common);
                }
            }
            Watched::Info(common) => {
                if name == Some("exclude") {
                    let common = common.clone();
                    state.bump_where(|checkout| checkout.common_dir == common);
                    // A line taken out un-ignores what no walk has watched.
                    self.owe_where(
                        &mut state,
                        |checkout| checkout.common_dir == common,
                        |root, checkout| checkout.owe(root.to_path_buf()),
                    );
                }
            }
        }
    }
}

// `dir` and every directory under it, links not followed.
fn directories_under(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else {
            continue;
        };
        found.push(next);
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                pending.push(entry.path());
            }
        }
    }
    found
}

// The directory to walk for an event in the watched directory `at`: one made or moved in there, or `at` itself when its
// `.gitignore` was written, which can un-ignore what is under it.
fn walk_owed(at: PathBuf, mask: EventMask, name: Option<&OsStr>) -> Option<PathBuf> {
    let name = name?;
    if mask.contains(EventMask::ISDIR) {
        return mask
            .intersects(EventMask::CREATE | EventMask::MOVED_TO)
            .then(|| at.join(name));
    }
    (name == ".gitignore").then_some(at)
}

// The directories of the checkout at `root`, at or under `from`, that a status there reads: those git does not ignore,
// and the ignored ones it tracks files in. Nested repositories and `.git` left out, links not followed. Walked from the
// root so every ignore file on the way applies.
//
// `info/exclude` is named from the common dir: the walker looks for it under `<checkout>/.git`, which in a linked
// worktree, or a repository whose git dir stands elsewhere, is a pointer file (2026-12-22: the workspace root's own
// `/.intentic/*` went unread, so about 30,000 directories of the daemon's state were watched, and every write to one
// counted as a change of the root checkout). An index this cannot read leaves it out, and those directories watched.
fn tree_directories(
    root: &Path,
    from: &Path,
    tracked: Option<&BTreeSet<PathBuf>>,
    common_dir: &Path,
) -> Vec<PathBuf> {
    let within = from.to_path_buf();
    let root_owned = root.to_path_buf();
    let mut walk = ignore::WalkBuilder::new(root);
    walk.hidden(false)
        .parents(false)
        // ripgrep's own `.ignore` files say nothing to git.
        .ignore(false)
        .git_ignore(true)
        .git_exclude(false)
        .git_global(false)
        .require_git(false)
        .follow_links(false)
        .current_dir(root);
    // Lowest precedence first, as git reads them; a file that is not there adds nothing.
    if let Some(global) = ignore::gitignore::gitconfig_excludes_path() {
        let _ = walk.add_ignore(global);
    }
    if tracked.is_some() {
        let _ = walk.add_ignore(common_dir.join("info/exclude"));
    }
    let mut found: Vec<PathBuf> = walk
        .filter_entry(move |entry| {
            let path = entry.path();
            if !entry.file_type().is_some_and(|kind| kind.is_dir()) {
                return false;
            }
            if entry.file_name() == ".git" {
                return false;
            }
            // Another repository's checkout answers for itself.
            if path != root_owned && path.join(".git").exists() {
                return false;
            }
            // Only the way down to `from`, and everything under it.
            path.starts_with(&within) || within.starts_with(path)
        })
        .build()
        .filter_map(Result::ok)
        .filter(|entry| entry.path().starts_with(from))
        .map(|entry| entry.into_path())
        .collect();
    if let Some(tracked) = tracked {
        let watched: HashSet<PathBuf> = found.iter().cloned().collect();
        found.extend(tracked_beyond(root, from, tracked, &watched));
    }
    found
}

// The directories at or under `from` that hold tracked files and are not among `watched`: ignored ones, which a status
// reads all the same. Only those standing on the disk, reached through no link.
fn tracked_beyond(
    root: &Path,
    from: &Path,
    tracked: &BTreeSet<PathBuf>,
    watched: &HashSet<PathBuf>,
) -> Vec<PathBuf> {
    let mut beyond: Vec<PathBuf> = Vec::new();
    let mut stand: HashSet<PathBuf> = HashSet::new();
    // A set in path order: every directory comes after the one it is in.
    for dir in tracked {
        let dir = root.join(dir);
        if !dir.starts_with(from) || watched.contains(&dir) {
            continue;
        }
        let reached = dir == from
            || dir
                .parent()
                .is_some_and(|parent| watched.contains(parent) || stand.contains(parent));
        if reached && std::fs::symlink_metadata(&dir).is_ok_and(|at| at.is_dir()) {
            stand.insert(dir.clone());
            beyond.push(dir);
        }
    }
    beyond
}

// Every directory below the checkout's root that its index tracks a file in, relative to it; none without an index,
// `None` for one this cannot read (a split index, a version not known here).
fn tracked_directories(git_dir: &Path) -> Option<BTreeSet<PathBuf>> {
    match std::fs::read(git_dir.join("index")) {
        // The index does not say which hash its repository uses; each entry's own name length tells a wrong guess.
        Ok(index) => directories_in_index(&index, 20).or_else(|| directories_in_index(&index, 32)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(BTreeSet::new()),
        Err(_) => None,
    }
}

// gitformat-index(5): a header (`DIRC`, version, entry count), the entries in path order, the extensions, a checksum.
fn directories_in_index(index: &[u8], hash: usize) -> Option<BTreeSet<PathBuf>> {
    let word = |at: usize| -> Option<u32> {
        Some(u32::from_be_bytes(index.get(at..at + 4)?.try_into().ok()?))
    };
    let version = word(4)?;
    if !index.starts_with(b"DIRC") || !(2..=4).contains(&version) {
        return None;
    }
    let mut found = BTreeSet::new();
    let mut path: Vec<u8> = Vec::new();
    let mut at = 12;
    for _ in 0..word(8)? {
        let start = at;
        // Ten words of stat data, the object's name, then the flags.
        at += 40 + hash;
        let flags = u16::from_be_bytes(index.get(at..at + 2)?.try_into().ok()?);
        at += 2;
        if version > 2 && flags & 0x4000 != 0 {
            at += 2;
        }
        if version == 4 {
            // The bytes to drop off the end of the path before, as an offset varint, then what follows them.
            let mut byte = *index.get(at)?;
            at += 1;
            let mut dropped = usize::from(byte & 0x7f);
            while byte & 0x80 != 0 {
                byte = *index.get(at)?;
                at += 1;
                dropped = ((dropped + 1) << 7) | usize::from(byte & 0x7f);
            }
            path.truncate(path.len().checked_sub(dropped)?);
        } else {
            path.clear();
        }
        let name = index.get(at..)?;
        let length = name.iter().position(|byte| *byte == 0)?;
        path.extend_from_slice(&name[..length]);
        if path.is_empty() || path.len().min(0xfff) != usize::from(flags & 0xfff) {
            return None;
        }
        at += length + 1;
        if version != 4 {
            // One to eight NULs end an entry on a multiple of eight.
            at = start + (at - start).next_multiple_of(8);
        }
        let mut dir = Path::new(OsStr::from_bytes(&path)).parent();
        while let Some(parent) = dir.filter(|dir| !dir.as_os_str().is_empty()) {
            if !found.insert(parent.to_path_buf()) {
                break;
            }
            dir = parent.parent();
        }
    }
    // A split index keeps most entries in another file.
    while at + 8 + hash <= index.len() {
        if index.get(at..at + 4)? == b"link" {
            return None;
        }
        at += 8 + word(at + 4)? as usize;
    }
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    struct Repo {
        root: PathBuf,
        dir: PathBuf,
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn repo(name: &str) -> Repo {
        let root = std::env::temp_dir().join(format!("netd-feed-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("work");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        git(&dir, &["init", "-q"]);
        std::fs::write(dir.join(".gitignore"), "target/\n").unwrap();
        std::fs::write(dir.join("src/a.txt"), "a\n").unwrap();
        git(&dir, &["add", "-A"]);
        git(&dir, &["commit", "-q", "-m", "one"]);
        Repo { root, dir }
    }

    fn checkout(repo: &Repo) -> WatchedCheckout {
        let git_dir = repo.dir.join(".git").to_string_lossy().into_owned();
        WatchedCheckout {
            dir: repo.dir.to_string_lossy().into_owned(),
            git_dir: git_dir.clone(),
            common_dir: git_dir,
        }
    }

    async fn generation(feed: &Feed, repo: &Repo) -> Option<u64> {
        feed.sync(&[repo.dir.to_string_lossy().into_owned()]).await[0]
    }

    fn feed(repo: &Repo) -> Arc<Feed> {
        Feed::start(repo.root.join("sentinels")).unwrap()
    }

    #[tokio::test]
    async fn a_write_that_finished_before_the_sync_is_always_counted() {
        let repo = repo("write");
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        let before = generation(&feed, &repo).await.unwrap();
        for round in 0..50 {
            std::fs::write(repo.dir.join("src/a.txt"), format!("{round}\n")).unwrap();
            let after = generation(&feed, &repo).await.unwrap();
            assert!(after > before, "round {round}: a write went uncounted");
        }
    }

    #[tokio::test]
    async fn nothing_moves_the_count_while_nothing_changes() {
        let repo = repo("still");
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        let first = generation(&feed, &repo).await.unwrap();
        assert_eq!(generation(&feed, &repo).await.unwrap(), first);
        // A read is not a change.
        let _ = std::fs::read(repo.dir.join("src/a.txt")).unwrap();
        assert_eq!(generation(&feed, &repo).await.unwrap(), first);
    }

    // A file written through a mapping says nothing until it is closed.
    #[tokio::test]
    async fn a_file_opened_for_writing_moves_the_count_as_it_closes() {
        let repo = repo("mapped");
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        let opened = std::fs::OpenOptions::new()
            .write(true)
            .open(repo.dir.join("src/a.txt"))
            .unwrap();
        let before = generation(&feed, &repo).await.unwrap();
        drop(opened);
        // The kernel says it once the last copy of the descriptor closes, and a process another test is starting holds
        // one from its fork to its exec: the close is this test's own, the moment it is said is not.
        let moved = async {
            while generation(&feed, &repo).await.unwrap() <= before {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(10), moved)
            .await
            .expect("a closed file went uncounted");
    }

    #[tokio::test]
    async fn a_checkout_whose_git_dir_cannot_be_watched_whole_claims_no_count() {
        let repo = repo("refused");
        std::fs::remove_dir_all(repo.dir.join(".git/info")).unwrap();
        std::fs::write(repo.dir.join(".git/info"), "").unwrap();
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        assert_eq!(generation(&feed, &repo).await, None);
    }

    #[tokio::test]
    async fn an_ignored_directory_is_not_watched_and_a_new_one_is() {
        let repo = repo("dirs");
        std::fs::create_dir_all(repo.dir.join("target/debug")).unwrap();
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        let first = generation(&feed, &repo).await.unwrap();
        std::fs::write(repo.dir.join("target/debug/out.bin"), "x").unwrap();
        assert_eq!(generation(&feed, &repo).await.unwrap(), first);

        std::fs::create_dir_all(repo.dir.join("src/deep")).unwrap();
        let grown = generation(&feed, &repo).await.unwrap();
        assert!(grown > first);
        // The new directory's own watch lands off the reader; once it has, a write inside it moves the count.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let watched = generation(&feed, &repo).await.unwrap();
        std::fs::write(repo.dir.join("src/deep/b.txt"), "b").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > watched);
    }

    #[tokio::test]
    async fn staging_and_committing_move_the_count() {
        let repo = repo("index");
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        std::fs::write(repo.dir.join("src/a.txt"), "changed\n").unwrap();
        let edited = generation(&feed, &repo).await.unwrap();
        git(&repo.dir, &["add", "-A"]);
        let staged = generation(&feed, &repo).await.unwrap();
        assert!(staged > edited);
        git(&repo.dir, &["commit", "-q", "-m", "two"]);
        assert!(generation(&feed, &repo).await.unwrap() > staged);
    }

    #[tokio::test]
    async fn a_checkout_not_counted_answers_null_and_stops_when_unwatched() {
        let repo = repo("unwatch");
        let feed = feed(&repo);
        assert_eq!(generation(&feed, &repo).await, None);
        feed.watch(&checkout(&repo));
        assert!(generation(&feed, &repo).await.is_some());
        feed.unwatch(&repo.dir.to_string_lossy());
        assert_eq!(generation(&feed, &repo).await, None);
    }

    #[tokio::test]
    async fn a_nested_repository_is_left_to_its_own_count() {
        let repo = repo("nested");
        let inner = repo.dir.join("inner");
        std::fs::create_dir_all(&inner).unwrap();
        git(&inner, &["init", "-q"]);
        std::fs::write(repo.dir.join(".git/info/exclude"), "/inner\n").unwrap();
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        let first = generation(&feed, &repo).await.unwrap();
        std::fs::write(inner.join("x.txt"), "x").unwrap();
        assert_eq!(generation(&feed, &repo).await.unwrap(), first);
    }

    // A repository whose git dir stands elsewhere, as the daemon makes every one of the workspace's.
    fn apart(name: &str) -> (Repo, WatchedCheckout) {
        let repo = repo(name);
        let git_dir = repo.root.join("gits");
        std::fs::rename(repo.dir.join(".git"), &git_dir).unwrap();
        std::fs::write(
            repo.dir.join(".git"),
            format!("gitdir: {}\n", git_dir.display()),
        )
        .unwrap();
        let git_dir = git_dir.to_string_lossy().into_owned();
        let checkout = WatchedCheckout {
            dir: repo.dir.to_string_lossy().into_owned(),
            git_dir: git_dir.clone(),
            common_dir: git_dir,
        };
        (repo, checkout)
    }

    fn trees(feed: &Feed, repo: &Repo) -> Vec<PathBuf> {
        let state = feed.state.lock().unwrap();
        let mut trees: Vec<PathBuf> = state.checkouts[&repo.dir]
            .trees
            .values()
            .map(|at| at.strip_prefix(&repo.dir).unwrap().to_path_buf())
            .collect();
        trees.sort();
        trees
    }

    // Waits out the walks owed off the reader, then answers the count.
    async fn settled(feed: &Feed, repo: &Repo) -> u64 {
        for _ in 0..500 {
            let count = generation(feed, repo).await;
            if !feed.state.lock().unwrap().checkouts[&repo.dir].walking
                && generation(feed, repo).await == count
            {
                return count.expect("the checkout is counted");
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the walks never ended");
    }

    #[tokio::test]
    async fn the_exclude_file_of_a_git_dir_elsewhere_is_read_and_its_exceptions_are_watched() {
        let (repo, checkout) = apart("apart");
        std::fs::create_dir_all(repo.dir.join(".state/logs/deep")).unwrap();
        std::fs::create_dir_all(repo.dir.join(".state/config")).unwrap();
        let exclude = Path::new(&checkout.common_dir).join("info/exclude");
        std::fs::write(&exclude, "/.state/*\n!/.state/config/\n").unwrap();
        let feed = feed(&repo);
        feed.watch(&checkout);
        assert_eq!(
            trees(&feed, &repo),
            ["", ".state", ".state/config", "src"].map(PathBuf::from)
        );
        let first = generation(&feed, &repo).await.unwrap();
        std::fs::write(repo.dir.join(".state/logs/a.jsonl"), "x").unwrap();
        std::fs::create_dir(repo.dir.join(".state/logs/more")).unwrap();
        assert_eq!(generation(&feed, &repo).await.unwrap(), first);
        std::fs::write(repo.dir.join(".state/config/settings.json"), "x").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > first);

        // A line taken out un-ignores a directory, which is watched from then on.
        std::fs::write(&exclude, "").unwrap();
        let open = settled(&feed, &repo).await;
        std::fs::write(repo.dir.join(".state/logs/a.jsonl"), "y").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > open);
    }

    #[tokio::test]
    async fn a_linked_worktree_reads_the_exclude_file_of_its_repository() {
        let repo = repo("linked");
        std::fs::write(repo.dir.join(".git/info/exclude"), "/out/\n").unwrap();
        let linked = repo.root.join("linked");
        git(
            &repo.dir,
            &["worktree", "add", "-q", linked.to_str().unwrap()],
        );
        std::fs::create_dir_all(linked.join("out/deep")).unwrap();
        let feed = feed(&repo);
        feed.watch(&WatchedCheckout {
            dir: linked.to_string_lossy().into_owned(),
            git_dir: repo
                .dir
                .join(".git/worktrees/linked")
                .to_string_lossy()
                .into_owned(),
            common_dir: repo.dir.join(".git").to_string_lossy().into_owned(),
        });
        let dirs = [linked.to_string_lossy().into_owned()];
        let first = feed.sync(&dirs).await[0].unwrap();
        std::fs::write(linked.join("out/deep/a.bin"), "x").unwrap();
        assert_eq!(feed.sync(&dirs).await[0].unwrap(), first);
        std::fs::write(linked.join("src/a.txt"), "x").unwrap();
        assert!(feed.sync(&dirs).await[0].unwrap() > first);
    }

    // `git status` reads a tracked file wherever it stands, ignored directory or not.
    #[tokio::test]
    async fn a_tracked_file_in_an_ignored_directory_is_counted_the_moment_the_index_holds_it() {
        let repo = repo("tracked");
        std::fs::write(repo.dir.join(".git/info/exclude"), "/dist/\n").unwrap();
        for dir in ["dist/js", "target/keep"] {
            std::fs::create_dir_all(repo.dir.join(dir)).unwrap();
            std::fs::write(repo.dir.join(dir).join("a.js"), "a").unwrap();
        }
        git(&repo.dir, &["add", "-f", "dist/js/a.js"]);
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        assert_eq!(
            trees(&feed, &repo),
            ["", "dist", "dist/js", "src"].map(PathBuf::from)
        );
        let first = generation(&feed, &repo).await.unwrap();
        std::fs::write(repo.dir.join("dist/js/a.js"), "b").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > first);

        std::fs::write(repo.dir.join("target/keep/a.js"), "b").unwrap();
        git(&repo.dir, &["add", "-f", "target/keep/a.js"]);
        let staged = settled(&feed, &repo).await;
        std::fs::write(repo.dir.join("target/keep/a.js"), "c").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > staged);

        // A build that removes the folder and writes it again.
        std::fs::remove_dir_all(repo.dir.join("dist")).unwrap();
        std::fs::create_dir_all(repo.dir.join("dist/js")).unwrap();
        let rebuilt = settled(&feed, &repo).await;
        std::fs::write(repo.dir.join("dist/js/a.js"), "d").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > rebuilt);
    }

    #[tokio::test]
    async fn new_directories_cost_a_walk_of_themselves_not_of_the_checkout() {
        let repo = repo("cost");
        for dir in 0..400 {
            std::fs::create_dir_all(repo.dir.join(format!("src/d{dir}"))).unwrap();
        }
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        settled(&feed, &repo).await;
        let before = feed.listed.load(Ordering::Relaxed);
        for dir in 0..100 {
            std::fs::create_dir(repo.dir.join(format!("src/new{dir}"))).unwrap();
            // Told apart, so no two of them are walked together.
            settled(&feed, &repo).await;
        }
        let listed = feed.listed.load(Ordering::Relaxed) - before;
        assert!(
            listed <= 200,
            "100 new directories listed {listed} in a checkout of 402"
        );
        let last = settled(&feed, &repo).await;
        std::fs::write(repo.dir.join("src/new99/a.txt"), "a").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > last);
    }

    #[tokio::test]
    async fn a_tree_made_in_one_burst_is_watched_to_its_leaves() {
        let repo = repo("burst");
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        for dir in 0..200 {
            std::fs::create_dir_all(repo.dir.join(format!("src/{dir}/a/b"))).unwrap();
        }
        settled(&feed, &repo).await;
        // The root, `src`, and three directories for each.
        assert_eq!(trees(&feed, &repo).len(), 2 + 600);
    }

    #[tokio::test]
    async fn a_directory_moved_is_followed_and_one_moved_out_is_let_go() {
        let repo = repo("moved");
        std::fs::create_dir_all(repo.dir.join("src/one/deep")).unwrap();
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        std::fs::rename(repo.dir.join("src/one"), repo.dir.join("two")).unwrap();
        settled(&feed, &repo).await;
        assert_eq!(
            trees(&feed, &repo),
            ["", "src", "two", "two/deep"].map(PathBuf::from)
        );
        std::fs::create_dir(repo.dir.join("two/deep/new")).unwrap();
        let grown = settled(&feed, &repo).await;
        std::fs::write(repo.dir.join("two/deep/new/a.txt"), "a").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > grown);

        let outside = repo.root.join("outside");
        std::fs::rename(repo.dir.join("two"), &outside).unwrap();
        let left = settled(&feed, &repo).await;
        assert_eq!(trees(&feed, &repo), ["", "src"].map(PathBuf::from));
        std::fs::write(outside.join("deep/a.txt"), "a").unwrap();
        assert_eq!(generation(&feed, &repo).await.unwrap(), left);
    }

    #[tokio::test]
    async fn a_walk_that_outlives_its_checkout_leaves_no_watch() {
        let repo = repo("late");
        let feed = feed(&repo);
        feed.watch(&checkout(&repo));
        feed.unwatch(&repo.dir.to_string_lossy());
        assert_eq!(
            feed.add_tree(&repo.dir, &repo.dir.join("src")),
            Added::Uncounted
        );
        // The sentinels' own.
        assert_eq!(feed.state.lock().unwrap().watched.len(), 1);
    }

    #[test]
    fn an_index_names_the_directories_git_says_it_does() {
        let repo = repo("index-format");
        let long = format!("src/{}/{}", "x".repeat(200), "y".repeat(200));
        for dir in ["a", "a/b/c", "src/deep", &long] {
            std::fs::create_dir_all(repo.dir.join(dir)).unwrap();
            std::fs::write(repo.dir.join(dir).join("f"), "f").unwrap();
        }
        git(&repo.dir, &["add", "-A"]);
        // An intent-to-add entry carries the extended flags, version 3.
        std::fs::write(repo.dir.join("a/later"), "l").unwrap();
        git(&repo.dir, &["add", "-N", "a/later"]);
        let wanted: BTreeSet<PathBuf> = [
            "a",
            "a/b",
            "a/b/c",
            "src",
            "src/deep",
            &format!("src/{}", "x".repeat(200)),
            &long,
        ]
        .map(PathBuf::from)
        .into();
        let git_dir = repo.dir.join(".git");
        assert_eq!(tracked_directories(&git_dir), Some(wanted.clone()));
        git(&repo.dir, &["update-index", "--index-version", "4"]);
        assert_eq!(tracked_directories(&git_dir), Some(wanted));
        git(&repo.dir, &["update-index", "--split-index"]);
        assert_eq!(tracked_directories(&git_dir), None);
    }

    // A reader that fails comes back on a new instance: unknown meanwhile, and every count past where it stood after.
    #[tokio::test]
    async fn a_failed_reader_opens_again_and_counts_on_from_past_where_it_was() {
        let repo = repo("reopen");
        let (feed, events) = Feed::open(repo.root.join("sentinels")).unwrap();
        let failing: Events = Box::pin(
            futures_util::stream::once(async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                Err(std::io::Error::other("injected"))
            })
            .chain(events),
        );
        tokio::spawn(feed.clone().read(failing));
        feed.watch(&checkout(&repo));
        // Before the failure the reader reads nothing at all, so no sync catches up: unknown, then unknown while stalled.
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(feed.stalled.load(Ordering::Relaxed));
        let was = feed
            .state
            .lock()
            .unwrap()
            .checkouts
            .values()
            .map(|checkout| checkout.generation)
            .max()
            .unwrap();
        assert_eq!(generation(&feed, &repo).await, None);
        let mut again = None;
        for _ in 0..50 {
            again = generation(&feed, &repo).await;
            if again.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let again = again.expect("the feed reads again");
        assert!(again > was, "{again} after {was}");
        std::fs::write(repo.dir.join("src/a.txt"), "after\n").unwrap();
        assert!(generation(&feed, &repo).await.unwrap() > again);
    }
}

#[cfg(test)]
mod bench {
    use super::*;

    // `FEED_BENCH=<checkout dir> cargo test -p intentic-netd bench -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "measures a real checkout named by FEED_BENCH"]
    async fn a_real_checkout() {
        let dir = std::env::var("FEED_BENCH").unwrap();
        let git_dir = String::from_utf8(
            std::process::Command::new("git")
                .args(["-C", &dir, "rev-parse", "--absolute-git-dir"])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap()
        .trim()
        .to_owned();
        let common_dir = String::from_utf8(
            std::process::Command::new("git")
                .args([
                    "-C",
                    &dir,
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-common-dir",
                ])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap()
        .trim()
        .to_owned();
        let feed =
            Feed::start(std::env::temp_dir().join(format!("feed-bench-{}", std::process::id())))
                .unwrap();
        let started = std::time::Instant::now();
        feed.watch(&WatchedCheckout {
            dir: dir.clone(),
            git_dir,
            common_dir,
        });
        let walked = started.elapsed();
        let trees = feed
            .state
            .lock()
            .unwrap()
            .checkouts
            .values()
            .map(|c| c.trees.len())
            .sum::<usize>();
        let mut times = Vec::new();
        for _ in 0..200 {
            let at = std::time::Instant::now();
            assert!(feed.sync(std::slice::from_ref(&dir)).await[0].is_some());
            times.push(at.elapsed());
        }
        times.sort();
        println!(
            "walked {trees} directories in {walked:?}; sync p50 {:?} p99 {:?}",
            times[100], times[198]
        );
    }
}
