use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::out::{accept_within, wake_address};
use super::wire::{self, Hello, Keys, Kind, MoveKey, Opening, Role, Session};
use super::{peer_path, peer_wake_path, say};
use crate::engine::moves;
use crate::util::{bail, Fail, Result};

/* THE TWO ENDS FIND EACH OTHER. Anybody on the network can answer at an address the source dials, or connect to the port
the target listens on, and only the greetings (wire.rs) tell who it is. So both ends take whoever is there side by side:
the source goes with the one whose first record opens, and so does the target. A stranger holds neither of them up, and
is sent nothing. A recorded greeting of the source gets an answer it cannot read, and proves nothing by it. */

/// Reads of a connection that all end at `until`, however little each of them brings.
struct Within<'a> {
    stream: &'a TcpStream,
    until: Instant,
}

impl<'a> Within<'a> {
    fn new(stream: &'a TcpStream, limit: Duration) -> Within<'a> {
        Within {
            stream,
            until: Instant::now() + limit,
        }
    }
}

impl Read for Within<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let left = self.until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        self.stream.read(buffer)
    }
}

/// Reads and throws away what the other end still sends, until it closes or `limit` is over. A connection closed on
/// unread bytes takes back what was said on it.
pub fn drain(stream: &TcpStream, limit: Duration) {
    let _ = std::io::copy(&mut Within::new(stream, limit), &mut std::io::sink());
}

/* ——— The source finds its target. ——— */

/// Where the target may be reached.
pub struct Ways<'a> {
    pub slug: &'a str,
    /// The addresses it listens on, as numbers: a name would have to be looked up first.
    pub connect: &'a [String],
    /// The calling sandbox can carry the bytes, to a port this side listens on.
    pub relay: bool,
}

/// How long each way is given.
#[derive(Clone, Copy)]
pub struct Search {
    /// A connection to an address.
    pub dial: Duration,
    /// The addresses alone, before the relay is asked for beside them.
    pub head_start: Duration,
    /// The relay to connect.
    pub relay: Duration,
    /// The target's answer: it waits for this side's key to reach it.
    pub answer: Duration,
}

impl Default for Search {
    fn default() -> Search {
        Search {
            dial: Duration::from_secs(5),
            head_start: Duration::from_secs(15),
            relay: Duration::from_secs(5 * 60),
            answer: Duration::from_secs(5 * 60),
        }
    }
}

/// What a way led to.
enum Led {
    /// The target, whose first record is the next one of the session.
    There {
        stream: TcpStream,
        session: Box<Session>,
        via: &'static str,
    },
    /// Nowhere; why, when somebody was there.
    Nowhere(Option<String>),
    /// Somebody at the relay's port.
    Knock(TcpStream),
}

/// The connections of a search, so that those not chosen are closed.
#[derive(Clone, Default)]
struct Open(Arc<Mutex<(bool, Vec<TcpStream>)>>);

impl Open {
    /// False when the search is over.
    fn add(&self, stream: &TcpStream) -> bool {
        let mut open = self.0.lock().unwrap_or_else(|held| held.into_inner());
        if open.0 {
            return false;
        }
        open.1.extend(stream.try_clone());
        true
    }

    fn close_all_but(&self, chosen: Option<&TcpStream>) {
        let mut open = self.0.lock().unwrap_or_else(|held| held.into_inner());
        open.0 = true;
        let ends = |stream: &TcpStream| (stream.local_addr().ok(), stream.peer_addr().ok());
        for stream in open.1.drain(..) {
            if chosen.is_none_or(|chosen| ends(chosen) != ends(&stream)) {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
    }
}

/// Greets whatever answers on any of the ways, all at once, and answers the connection to the one that is the target.
/// Fails with why, when somebody was there, or with nothing when nobody was.
pub fn reach(
    ways: &Ways,
    opening: Opening,
    move_id: &str,
    search: Search,
) -> std::result::Result<(TcpStream, Session), Option<String>> {
    let open = Open::default();
    let reached = reach_one(ways, opening, move_id, search, &open);
    open.close_all_but(reached.as_ref().ok().map(|(stream, _)| stream));
    reached
}

fn reach_one(
    ways: &Ways,
    opening: Opening,
    move_id: &str,
    search: Search,
    open: &Open,
) -> std::result::Result<(TcpStream, Session), Option<String>> {
    let opening = Arc::new(opening);
    let (tell, heard) = std::sync::mpsc::channel();
    let greet = |stream: Option<TcpStream>, address: Option<SocketAddr>, via: &'static str| {
        let (tell, opening, open) = (tell.clone(), Arc::clone(&opening), open.clone());
        let move_id = move_id.to_string();
        std::thread::spawn(move || {
            let stream = stream.or_else(|| TcpStream::connect_timeout(&address?, search.dial).ok());
            let led = match stream {
                Some(stream) if open.add(&stream) => {
                    match greeted(&stream, &opening, &move_id, search.answer) {
                        Ok(session) => Led::There {
                            stream,
                            session: Box::new(session),
                            via,
                        },
                        Err(Fail(why)) => Led::Nowhere(Some(why)),
                    }
                }
                _ => Led::Nowhere(None),
            };
            let _ = tell.send(led);
        });
    };
    let began = Instant::now();
    let mut waits = 0;
    for address in ways.connect.iter().filter_map(|text| text.parse().ok()) {
        greet(None, Some(address), "direct");
        waits += 1;
    }
    let mut why = None;
    let mut asked = !ways.relay;
    let mut relay_until: Option<Instant> = None;
    loop {
        let now = Instant::now();
        if !asked && (waits == 0 || now >= began + search.head_start) {
            asked = true;
            relay_until = open_relay(ways.slug, &tell).map(|_| now + search.relay);
        }
        relay_until = relay_until.filter(|until| *until > now);
        if waits == 0 && asked && relay_until.is_none() {
            return Err(why);
        }
        let next = [
            (!asked).then(|| began + search.head_start),
            relay_until,
            Some(now + search.dial + search.answer),
        ];
        let next = next.into_iter().flatten().min().expect("the last is one");
        match heard.recv_timeout(next.saturating_duration_since(now)) {
            Ok(Led::Knock(stream)) => {
                greet(Some(stream), None, "relay");
                waits += 1;
            }
            Ok(Led::There {
                stream,
                session,
                via,
            }) => {
                say(ways.slug, "connected", json!({ "via": via }));
                return Ok((stream, *session));
            }
            Ok(Led::Nowhere(said)) => {
                waits -= 1;
                why = said.or(why);
            }
            Err(_) => {}
        }
    }
}

/// Listens on this computer alone for the calling sandbox, which is told the port and carries the bytes from there.
/// Answers the port.
fn open_relay(slug: &str, tell: &Sender<Led>) -> Option<u16> {
    let listener = TcpListener::bind("127.0.0.1:0").ok()?;
    let port = listener.local_addr().ok()?.port();
    let tell = tell.clone();
    std::thread::spawn(move || {
        while let Ok((stream, _)) = listener.accept() {
            if tell.send(Led::Knock(stream)).is_err() {
                return;
            }
        }
    });
    say(slug, "listening", json!({ "port": port }));
    Some(port)
}

/// The session with whoever is at `stream`, once it has named the target's key and its first record opens.
fn greeted(
    stream: &TcpStream,
    opening: &Opening,
    move_id: &str,
    answer: Duration,
) -> Result<Session> {
    stream.set_nonblocking(false)?;
    stream.set_write_timeout(Some(moves::STALL))?;
    let mut from = Within::new(stream, answer);
    wire::send_hello(&mut &*stream, &opening.hello)?;
    let mut session = opening.finish(&wire::read_hello(&mut from, Role::Source, move_id)?)?;
    let first = session.receive.next(&mut from)?;
    session.receive.unread(first);
    Ok(session)
}

/* ——— The target lets its source in. ——— */

/// How long each step of it is waited for.
#[derive(Clone, Copy)]
pub struct Welcome {
    /// Until somebody names the source's key.
    pub anybody: Duration,
    /// A guest's greeting.
    pub greeting: Duration,
    /// The source's key, on its way to this run, once somebody has greeted.
    pub key: Duration,
    /// The first record of a guest that named the key. A source that knows no warm move stops its sandbox first.
    pub proof: Duration,
    /// The source again, after it named the key and went away.
    pub again: Duration,
}

impl Default for Welcome {
    fn default() -> Welcome {
        Welcome {
            anybody: Duration::from_secs(15 * 60),
            greeting: Duration::from_secs(20),
            key: Duration::from_secs(3 * 60),
            proof: Duration::from_secs(60 * 60),
            again: Duration::from_secs(60),
        }
    }
}

/// How many guests there may be at once, and how many of them that named the right key.
const MOST_GUESTS: usize = 64;
const MOST_PROVING: usize = 8;

/// What happens at the door.
enum Turn {
    Knock(TcpStream),
    Greeted(u64, Box<Hello>),
    /// The source's key; none when it never came.
    Key(Option<Box<MoveKey>>),
    Proved(u64, Box<Session>),
    Gone(u64),
}

enum Stage {
    Greeting,
    /// It has greeted, and is held against the source's key once that is here.
    Waiting {
        hello: Box<Hello>,
        until: Instant,
    },
    /// It named the source's key, and its first record has to open.
    Proving,
}

struct Guest {
    stream: TcpStream,
    stage: Stage,
}

/// Takes connections until one is the source of this move, and answers it with its session. `word` is this side's first
/// record. A stranger is sent nothing at all.
pub fn admit(
    listener: &TcpListener,
    keys: &Keys,
    move_id: &str,
    word: &Value,
    wait: Welcome,
) -> Result<(TcpStream, Session)> {
    listener.set_nonblocking(false)?;
    let (tell, heard) = std::sync::mpsc::channel();
    let over = Arc::new(AtomicBool::new(false));
    let door = {
        let (listener, tell, over) = (listener.try_clone()?, tell.clone(), Arc::clone(&over));
        std::thread::spawn(move || keep_door(&listener, &tell, &over))
    };
    let mut at_door = Door {
        keys,
        move_id,
        word,
        wait,
        tell,
        guests: BTreeMap::new(),
        count: 0,
        source: None,
        asked: false,
        left_at: None,
    };
    let let_in = at_door.let_one_in(&heard);
    for guest in at_door.guests.values() {
        let _ = guest.stream.shutdown(Shutdown::Both);
    }
    over.store(true, Ordering::SeqCst);
    let woken = listener.local_addr().is_ok_and(|at| {
        TcpStream::connect_timeout(&wake_address(at), Duration::from_secs(5)).is_ok()
    });
    if woken {
        let _ = door.join();
    }
    let_in
}

fn keep_door(listener: &TcpListener, tell: &Sender<Turn>, over: &AtomicBool) {
    // allow(product-polling): woken by the listener; it pauses only after a failed accept.
    while !over.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) if !over.load(Ordering::SeqCst) => {
                if tell.send(Turn::Knock(stream)).is_err() {
                    return;
                }
            }
            Ok(_) => return,
            // One that was gone before it was taken, or no descriptor left for it: those that are here come first.
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

struct Door<'a> {
    keys: &'a Keys,
    move_id: &'a str,
    word: &'a Value,
    wait: Welcome,
    tell: Sender<Turn>,
    /// By the order they came in.
    guests: BTreeMap<u64, Guest>,
    count: u64,
    source: Option<Box<MoveKey>>,
    /// The key is being waited for.
    asked: bool,
    /// When the last guest that had named the key went away.
    left_at: Option<Instant>,
}

impl Door<'_> {
    fn let_one_in(&mut self, heard: &Receiver<Turn>) -> Result<(TcpStream, Session)> {
        let last_call = Instant::now() + self.wait.anybody;
        loop {
            let now = Instant::now();
            let mut until = now + self.wait.proof;
            if self.proving().is_empty() {
                if now >= last_call {
                    bail!(
                        "the other computer never connected (waited {} minutes).",
                        self.wait.anybody.as_secs() / 60
                    );
                }
                until = last_call;
                if let Some(at) = self.left_at {
                    if now >= at + self.wait.again {
                        bail!(
                            "the stream from the other computer stopped before its end (it ended)."
                        );
                    }
                    until = until.min(at + self.wait.again);
                }
            }
            self.guests.retain(|_, guest| match guest.stage {
                Stage::Waiting { until: end, .. } => {
                    until = until.min(end);
                    now < end
                }
                _ => true,
            });
            match heard.recv_timeout(until.saturating_duration_since(now)) {
                Ok(Turn::Knock(stream)) => self.knocked(stream),
                Ok(Turn::Greeted(id, hello)) => {
                    let until = Instant::now() + self.wait.key;
                    if let Some(guest) = self.guests.get_mut(&id) {
                        guest.stage = Stage::Waiting { hello, until };
                        self.want_key();
                        self.answer_all();
                    }
                }
                Ok(Turn::Key(key)) => {
                    self.asked = false;
                    self.source = key;
                    if !self.waiting().is_empty() {
                        self.want_key();
                    }
                    self.answer_all();
                }
                Ok(Turn::Proved(id, session)) => {
                    if let Some(guest) = self.guests.remove(&id) {
                        return Ok((guest.stream, *session));
                    }
                }
                Ok(Turn::Gone(id)) => {
                    if let Some(Guest {
                        stage: Stage::Proving,
                        ..
                    }) = self.guests.remove(&id)
                    {
                        self.left_at = Some(Instant::now());
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => bail!("the listener ended."),
            }
        }
    }

    fn proving(&self) -> Vec<u64> {
        self.guests
            .iter()
            .filter(|(_, guest)| matches!(guest.stage, Stage::Proving))
            .map(|(id, _)| *id)
            .collect()
    }

    fn waiting(&self) -> Vec<u64> {
        self.guests
            .iter()
            .filter(|(_, guest)| matches!(guest.stage, Stage::Waiting { .. }))
            .map(|(id, _)| *id)
            .collect()
    }

    fn knocked(&mut self, stream: TcpStream) {
        if self.guests.len() >= MOST_GUESTS {
            // The oldest that has not greeted goes, or else the oldest that waits for the key.
            let oldest = |waits: bool| {
                self.guests
                    .iter()
                    .find(|(_, guest)| match guest.stage {
                        Stage::Greeting => !waits,
                        Stage::Waiting { .. } => waits,
                        Stage::Proving => false,
                    })
                    .map(|(id, _)| *id)
            };
            match oldest(false).or_else(|| oldest(true)) {
                Some(id) => self.lose(id),
                None => return,
            }
        }
        let Ok(kept) = stream.try_clone() else {
            return;
        };
        self.count += 1;
        let id = self.count;
        self.guests.insert(
            id,
            Guest {
                stream: kept,
                stage: Stage::Greeting,
            },
        );
        let (tell, move_id, limit) = (
            self.tell.clone(),
            self.move_id.to_string(),
            self.wait.greeting,
        );
        std::thread::spawn(move || {
            let heard = stream.set_nonblocking(false).is_ok().then(|| {
                wire::read_hello(&mut Within::new(&stream, limit), Role::Target, &move_id)
            });
            let _ = tell.send(match heard {
                Some(Ok(hello)) => Turn::Greeted(id, Box::new(hello)),
                _ => Turn::Gone(id),
            });
        });
    }

    fn lose(&mut self, id: u64) {
        if let Some(guest) = self.guests.remove(&id) {
            let _ = guest.stream.shutdown(Shutdown::Both);
        }
    }

    /// Has the source's key waited for, when it is not here and nobody waits for it yet.
    fn want_key(&mut self) {
        if self.source.is_some() || self.asked {
            return;
        }
        self.asked = true;
        let (tell, limit) = (self.tell.clone(), self.wait.key);
        let (file, wake) = (peer_path(self.move_id), peer_wake_path(self.move_id));
        std::thread::spawn(move || {
            let key = wait_peer(&file, &wake, limit).ok().flatten();
            let _ = tell.send(Turn::Key(key.map(Box::new)));
        });
    }

    /// Answers each that waits: this side's half of the agreement and its first record, sealed. Whoever named another
    /// key than the source's is sent nothing.
    fn answer_all(&mut self) {
        let Some(source) = self.source.clone() else {
            return;
        };
        for id in self.waiting() {
            if self.answer(id, &source).is_err() {
                self.lose(id);
            }
        }
    }

    fn answer(&mut self, id: u64, source: &MoveKey) -> Result<()> {
        let Some(guest) = self.guests.get_mut(&id) else {
            return Ok(());
        };
        let Stage::Waiting { hello, .. } = &guest.stage else {
            return Ok(());
        };
        let (mut going, mut session) = wire::answer(self.keys, hello, source, self.move_id)?;
        going.extend(
            session
                .send
                .seal(Kind::Ack, self.word.to_string().as_bytes())?,
        );
        let stream = guest.stream.try_clone()?;
        stream.set_write_timeout(Some(self.wait.greeting))?;
        guest.stage = Stage::Proving;
        let (tell, limit) = (self.tell.clone(), self.wait.proof);
        std::thread::spawn(move || {
            let proved = (&stream)
                .write_all(&going)
                .map_err(Fail::from)
                .and_then(|()| session.receive.next(&mut Within::new(&stream, limit)));
            let _ = tell.send(match proved {
                Ok(first) => {
                    session.receive.unread(first);
                    Turn::Proved(id, Box::new(session))
                }
                Err(_) => Turn::Gone(id),
            });
        });
        // Those who send what they heard another send are not the first of them: the second goes.
        if let [_, second, .., last] = self.proving()[..] {
            if self.proving().len() > MOST_PROVING && second != last {
                self.lose(second);
            }
        }
        Ok(())
    }
}

/// The source's key, once the daemon has handed it over (`move-in --peer`); none when it did not within `limit`. That run
/// writes the key's file, then dials the loopback port this one names in the wake file, so the key is read the moment it
/// lands. The wake file is written before the key's file is first read, and the key's before the wake file is: one of the
/// two runs sees the other.
fn wait_peer(file: &Path, wake_file: &PathBuf, limit: Duration) -> Result<Option<MoveKey>> {
    let read = || {
        std::fs::read_to_string(file)
            .ok()
            .and_then(|text| wire::decode_key(&text))
    };
    let wake = TcpListener::bind("127.0.0.1:0")?;
    if let Some(dir) = wake_file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(wake_file, wake.local_addr()?.port().to_string())?;
    let started = Instant::now();
    let key = loop {
        if let Some(key) = read() {
            break Some(key);
        }
        let left = limit.saturating_sub(started.elapsed());
        if left.is_zero() || accept_within(&wake, left)?.is_none() {
            break read();
        }
    };
    let _ = std::fs::remove_file(wake_file);
    Ok(key)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::world::World;

    const ID: &str = "m";

    /// Limits a test can wait for, each longer than what it must not depend on.
    fn short() -> Welcome {
        Welcome {
            anybody: Duration::from_secs(20),
            greeting: Duration::from_secs(15),
            key: Duration::from_secs(10),
            proof: Duration::from_secs(20),
            again: Duration::from_secs(3),
        }
    }

    struct Setting {
        _world: World,
        listener: TcpListener,
        source: Keys,
        target: Keys,
    }

    impl Setting {
        /// A target that listens, and knows its source's key already.
        fn new() -> Setting {
            let world = World::new();
            let setting = Setting {
                _world: world,
                listener: TcpListener::bind("127.0.0.1:0").unwrap(),
                source: Keys::generate().unwrap(),
                target: Keys::generate().unwrap(),
            };
            let file = peer_path(ID);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, wire::encode_key(&setting.source.public)).unwrap();
            setting
        }

        fn address(&self) -> SocketAddr {
            self.listener.local_addr().unwrap()
        }

        fn guest(&self) -> TcpStream {
            let stream = TcpStream::connect(self.address()).unwrap();
            let limit = Some(Duration::from_secs(20));
            stream.set_read_timeout(limit).unwrap();
            stream
        }

        /// The target's side, while `source` runs beside it. What the source sent first is what is asserted.
        fn admits(self, source: impl FnOnce(Opening) + Send + 'static) {
            let opening = wire::open(self.source, &self.target.public, ID).unwrap();
            let sending = std::thread::spawn(move || source(opening));
            let (mut stream, mut session) = admit(
                &self.listener,
                &self.target,
                ID,
                &json!({ "ready": true }),
                short(),
            )
            .unwrap();
            let (kind, text) = session.receive.next(&mut stream).unwrap();
            assert_eq!((kind, &text[..]), (Kind::Manifest, &b"mine"[..]));
            sending.join().unwrap();
        }
    }

    /// Goes to the target at one of `addresses` and sends its first record.
    fn go(addresses: &[SocketAddr], opening: Opening) {
        let connect: Vec<String> = addresses.iter().map(SocketAddr::to_string).collect();
        let ways = Ways {
            slug: "s",
            connect: &connect,
            relay: false,
        };
        let search = Search {
            answer: Duration::from_secs(20),
            ..Search::default()
        };
        let Ok((mut stream, mut session)) = reach(&ways, opening, ID, search) else {
            panic!("the target was not found");
        };
        let (kind, _) = session.receive.next(&mut stream).unwrap();
        assert_eq!(kind, Kind::Ack);
        session
            .send
            .send(&mut stream, Kind::Manifest, b"mine")
            .unwrap();
    }

    /// All that is ever said to it.
    fn heard(mut stream: &TcpStream) -> Vec<u8> {
        let mut said = Vec::new();
        let _ = stream.read_to_end(&mut said);
        said
    }

    #[test]
    fn strangers_neither_hold_the_source_up_nor_hear_a_word() {
        let setting = Setting::new();
        let silent: Vec<TcpStream> = (0..MOST_GUESTS + 6).map(|_| setting.guest()).collect();
        let loud = setting.guest();
        (&loud).write_all(b"GET / HTTP/1.1\r\n\r\n").unwrap();
        let at = setting.address();
        let began = Instant::now();
        setting.admits(move |opening| go(&[at], opening));
        assert!(began.elapsed() < short().greeting, "{:?}", began.elapsed());
        for stranger in silent.iter().chain([&loud]) {
            assert!(heard(stranger).is_empty());
        }
    }

    #[test]
    fn a_guest_with_another_key_than_the_sources_is_told_nothing() {
        let setting = Setting::new();
        let other = wire::open(Keys::generate().unwrap(), &setting.target.public, ID).unwrap();
        let impostor = setting.guest();
        wire::send_hello(&mut &impostor, &other.hello).unwrap();
        let at = setting.address();
        setting.admits(move |opening| go(&[at], opening));
        assert!(heard(&impostor).is_empty());
    }

    #[test]
    fn who_only_repeats_the_sources_greeting_does_not_become_it() {
        let setting = Setting::new();
        let (at, repeater) = (setting.address(), setting.guest());
        setting.admits(move |opening| {
            wire::send_hello(&mut &repeater, &opening.hello).unwrap();
            // It is answered, for its greeting is a true one, and can make nothing of that.
            assert!((&repeater).read(&mut [0; 1]).unwrap() > 0);
            go(&[at], opening);
        });
    }

    #[test]
    fn a_stranger_at_the_first_address_does_not_keep_the_source_from_the_second() {
        let setting = Setting::new();
        let strangers = [
            TcpListener::bind("127.0.0.1:0").unwrap(),
            TcpListener::bind("127.0.0.1:0").unwrap(),
        ];
        let ats = [
            strangers[0].local_addr().unwrap(),
            strangers[1].local_addr().unwrap(),
            setting.address(),
        ];
        // One takes the connection and is silent, the other talks another protocol.
        let talking = strangers[1].try_clone().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = talking.accept().unwrap();
            let _ = stream.write_all(&[b'x'; 4096]);
        });
        let began = Instant::now();
        setting.admits(move |opening| go(&ats, opening));
        assert!(began.elapsed() < Duration::from_secs(15));
    }

    #[test]
    fn the_sources_key_may_come_after_the_source() {
        let setting = Setting::new();
        let (file, wake) = (peer_path(ID), peer_wake_path(ID));
        let key = std::fs::read(&file).unwrap();
        std::fs::remove_file(&file).unwrap();
        let handing_over = std::thread::spawn(move || {
            let began = Instant::now();
            let port = loop {
                match std::fs::read_to_string(&wake).map(|text| text.parse::<u16>()) {
                    Ok(Ok(port)) => break port,
                    _ => assert!(began.elapsed() < Duration::from_secs(20)),
                }
                std::thread::sleep(Duration::from_millis(5));
            };
            std::fs::write(&file, key).unwrap();
            let _ = TcpStream::connect(("127.0.0.1", port));
        });
        let at = setting.address();
        setting.admits(move |opening| go(&[at], opening));
        handing_over.join().unwrap();
    }

    #[test]
    fn a_target_nobody_comes_to_stops_waiting() {
        let setting = Setting::new();
        let _stranger = setting.guest();
        let wait = Welcome {
            anybody: Duration::from_millis(300),
            ..short()
        };
        let ended = admit(&setting.listener, &setting.target, ID, &json!({}), wait);
        assert!(ended.err().unwrap().0.contains("never connected"));
    }

    #[test]
    fn a_source_that_finds_nobody_says_so_and_one_that_found_a_stranger_says_why() {
        let gone = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let stranger = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = stranger.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = stranger.accept().unwrap();
            let _ = stream.write_all(&[b'x'; 4096]);
            drain(&stream, Duration::from_secs(5));
        });
        let target = Keys::generate().unwrap().public;
        let look = |at: SocketAddr| {
            let ways = Ways {
                slug: "s",
                connect: &[at.to_string()],
                relay: false,
            };
            let opening = wire::open(Keys::generate().unwrap(), &target, ID).unwrap();
            reach(&ways, opening, ID, Search::default()).err().unwrap()
        };
        assert_eq!(look(gone), None);
        assert!(look(at).is_some());
    }

    #[test]
    fn the_relay_knocks_at_a_port_of_this_computer() {
        let (tell, heard) = std::sync::mpsc::channel();
        let port = open_relay("s", &tell).unwrap();
        let _relay = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let knock = heard.recv_timeout(Duration::from_secs(10)).unwrap();
        let Led::Knock(stream) = knock else {
            panic!("not a knock");
        };
        assert!(stream.local_addr().unwrap().ip().is_loopback());
    }
}
