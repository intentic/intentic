//! The platform and its sandboxes' daemons, on a port of this machine: a test says what each path answers, and changes
//! it, breaks it off or lets it fall silent while the client talks to it.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

/// How long a test waits for what must come.
pub(super) const PATIENCE: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub(super) enum Reply {
    Whole {
        status: u16,
        kind: &'static str,
        body: String,
        cookie: Option<&'static str>,
    },
    /// An event stream left open: these messages, then those [`Fake::push`] adds.
    Events(Vec<String>),
    /// The connection ends without an answer.
    Gone,
    /// Nothing is said, and the connection stays.
    Silence,
    /// The same answer, that much later.
    Slow(Duration, Box<Reply>),
}

pub(super) fn json(body: impl Into<String>) -> Reply {
    refusal(200, body)
}

pub(super) fn refusal(status: u16, body: impl Into<String>) -> Reply {
    Reply::Whole {
        status,
        kind: "application/json",
        body: body.into(),
        cookie: None,
    }
}

/// What a hotel's network or a proxy answers in a server's place.
pub(super) fn page(status: u16) -> Reply {
    Reply::Whole {
        status,
        kind: "text/html",
        body: "<!doctype html><title>Sign in to the Wi-Fi</title>".into(),
        cookie: None,
    }
}

pub(super) fn streaming<const N: usize>(messages: [&str; N]) -> Reply {
    Reply::Events(messages.map(str::to_owned).to_vec())
}

struct Rule {
    method: &'static str,
    /// A whole path, or the start of one before `*`.
    path: String,
    /// Words its head or its body must hold.
    holding: String,
    /// It answers that many more requests; `None` for all.
    left: Option<usize>,
    reply: Reply,
}

impl Rule {
    fn fits(&self, asked: &Asked) -> bool {
        let path = asked.path.split('?').next().unwrap_or_default();
        self.left != Some(0)
            && self.method == asked.method
            && match self.path.strip_suffix('*') {
                Some(start) => path.starts_with(start),
                None => path == self.path,
            }
            && (asked.head.contains(&self.holding) || asked.body.contains(&self.holding))
    }
}

/// A request that was made.
#[derive(Clone, Debug)]
pub(super) struct Asked {
    pub(super) method: String,
    pub(super) path: String,
    pub(super) head: String,
    pub(super) body: String,
}

struct Line {
    peer: SocketAddr,
    /// The path asked last, for as long as its answer goes on.
    path: String,
    socket: TcpStream,
    deaf: bool,
}

impl Line {
    fn is(&self, peer: SocketAddr) -> bool {
        self.peer == peer
    }
}

#[derive(Default)]
struct Book {
    rules: Vec<Rule>,
    asked: Vec<Asked>,
    lines: Vec<Line>,
}

#[derive(Clone)]
pub(super) struct Fake {
    pub(super) base: String,
    book: Arc<Mutex<Book>>,
}

impl Fake {
    pub(super) fn open() -> Fake {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let fake = Fake {
            base: format!("http://{}", listener.local_addr().unwrap()),
            book: Arc::default(),
        };
        let serving = fake.clone();
        std::thread::spawn(move || {
            for socket in listener.incoming().flatten() {
                let fake = serving.clone();
                std::thread::spawn(move || fake.serve(socket));
            }
        });
        fake
    }

    fn book(&self) -> MutexGuard<'_, Book> {
        self.book.lock().unwrap()
    }

    /// From here on `path` answers `reply`. What was said of it last holds.
    pub(super) fn on(&self, method: &'static str, path: impl Into<String>, reply: Reply) {
        self.holding(method, path, "", reply);
    }

    /// The same where the request holds `text`, in its head or in its body.
    pub(super) fn holding(
        &self,
        method: &'static str,
        path: impl Into<String>,
        text: impl Into<String>,
        reply: Reply,
    ) {
        self.book().rules.push(Rule {
            method,
            path: path.into(),
            holding: text.into(),
            left: None,
            reply,
        });
    }

    /// The next request to `path` is answered `reply`, those after it as before.
    pub(super) fn once(&self, method: &'static str, path: impl Into<String>, reply: Reply) {
        self.book().rules.push(Rule {
            method,
            path: path.into(),
            holding: String::new(),
            left: Some(1),
            reply,
        });
    }

    /// Forgets what the paths that start so answer.
    pub(super) fn clear(&self, start: &str) {
        self.book()
            .rules
            .retain(|rule| !rule.path.starts_with(start));
    }

    /// Says `message` on every stream open at `path`.
    pub(super) fn push(&self, path: &str, message: &str) {
        for line in &mut self.book().lines {
            if line.path == path && !line.deaf {
                let _ = line.socket.write_all(framed(message).as_bytes());
            }
        }
    }

    /// Ends every connection whose answer at a path that starts so goes on.
    pub(super) fn cut(&self, start: &str) {
        self.book().lines.retain(|line| {
            let cut = line.path.starts_with(start);
            if cut {
                let _ = line.socket.shutdown(Shutdown::Both);
            }
            !cut
        });
    }

    /// Every connection there is stays open and says nothing more, as when the phone's network changed under them.
    pub(super) fn go_deaf(&self) {
        for line in &mut self.book().lines {
            line.deaf = true;
        }
    }

    pub(super) fn asked(&self, path: &str) -> Vec<Asked> {
        let book = self.book();
        let of = |asked: &&Asked| asked.path.split('?').next() == Some(path);
        book.asked.iter().filter(of).cloned().collect()
    }

    pub(super) fn all_asked(&self) -> Vec<Asked> {
        self.book().asked.clone()
    }

    pub(super) fn count(&self, path: &str) -> usize {
        self.asked(path).len()
    }

    /// Waits until `path` was asked for `count` times in all.
    pub(super) async fn expect(&self, path: &str, count: usize) -> Vec<Asked> {
        let begun = std::time::Instant::now();
        loop {
            let asked = self.asked(path);
            if asked.len() >= count {
                return asked;
            }
            assert!(
                begun.elapsed() < PATIENCE,
                "{path} was asked for {} times, not {count}",
                asked.len()
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    fn serve(&self, socket: TcpStream) {
        let Ok(own) = socket.peer_addr() else {
            return;
        };
        self.book().lines.push(Line {
            peer: own,
            path: String::new(),
            socket: socket.try_clone().unwrap(),
            deaf: false,
        });
        let mut reader = BufReader::new(socket);
        while let Some(asked) = read(&mut reader) {
            let path = asked.path.split('?').next().unwrap_or_default().to_owned();
            let mut book = self.book();
            let rule = book.rules.iter_mut().rev().find(|rule| rule.fits(&asked));
            let mut reply = rule.map_or_else(
                || {
                    refusal(
                        404,
                        r#"{"code":"NOT_FOUND","message":"the test has no answer"}"#,
                    )
                },
                |rule| {
                    rule.left = rule.left.map(|left| left - 1);
                    rule.reply.clone()
                },
            );
            book.asked.push(asked);
            while let Reply::Slow(time, later) = reply {
                drop(book);
                std::thread::sleep(time);
                book = self.book();
                reply = *later;
            }
            let Some(line) = book.lines.iter_mut().find(|line| line.is(own)) else {
                return;
            };
            if line.deaf {
                continue;
            }
            line.path = path;
            let goes_on = match reply {
                Reply::Whole {
                    status,
                    kind,
                    body,
                    cookie,
                } => {
                    let cookie = cookie.map_or_else(String::new, |cookie| {
                        format!("set-cookie: {cookie}; Path=/; HttpOnly; Secure\r\n")
                    });
                    let length = body.len();
                    let whole = format!(
                        "HTTP/1.1 {status} Said\r\ncontent-type: {kind}\r\ncontent-length: {length}\r\n{cookie}\r\n{body}"
                    );
                    line.socket.write_all(whole.as_bytes()).is_ok()
                }
                Reply::Events(messages) => {
                    let mut said =
                        "HTTP/1.1 200 Said\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n"
                            .to_owned();
                    said.extend(messages.iter().map(|message| framed(message)));
                    line.socket.write_all(said.as_bytes()).is_ok()
                }
                Reply::Silence | Reply::Slow(..) => true,
                Reply::Gone => {
                    let _ = line.socket.shutdown(Shutdown::Both);
                    false
                }
            };
            if !goes_on {
                break;
            }
        }
        self.book().lines.retain(|line| !line.is(own));
    }
}

fn framed(message: &str) -> String {
    format!("event: message\ndata: {message}\n\n")
}

/// The next request on a connection; `None` where it ended.
fn read(reader: &mut BufReader<TcpStream>) -> Option<Asked> {
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        if reader.read_line(&mut head).ok()? == 0 {
            return None;
        }
    }
    let mut first = head.split_whitespace();
    let (method, path) = (first.next()?.to_owned(), first.next()?.to_owned());
    let length = head
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, length)| length.trim().parse().ok())
        .unwrap_or(0);
    let mut body = vec![0; length];
    reader.read_exact(&mut body).ok()?;
    Some(Asked {
        method,
        path,
        head,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}
