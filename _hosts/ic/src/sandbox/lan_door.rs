use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

/* THE LAN DOOR of `ic sandbox code --lan`: a temporary way in for a device on this computer's network when the internet's
way in is down.

The sandbox's netd marks everything that arrives on its published loopback port as the machine's own (`x-intentic-listener:
loopback`), and the daemon trusts that mark with powers a stranger must never have. A door that simply forwarded a LAN
device's bytes to that port would hand it those powers. So the daemon takes `x-intentic-lan-door` as "not local" whatever
else the request says, and this file is what puts that header on EVERY request the door forwards. The guarantee rests on
what is allowed to reach the sandbox at all, which is only:

  1. a request head THIS file rewrote: the client's own headers with any `x-intentic-lan-door` and `x-intentic-listener`
     taken out (whatever their case) and `x-intentic-lan-door: 1` put in, so the marker is on the request and cannot be the
     client's;
  2. that request's own body, cut to what its head declared (a Content-Length, or chunks read one by one up to the last
     one, whose trailers are dropped), so the bytes after it are never forwarded: a second request pipelined behind the
     first would otherwise ride on this one's head;
  3. after the sandbox answered `101` to a WebSocket handshake, the upgraded stream. The client's bytes wait for that
     answer (a sandbox that declines the upgrade and keeps the connection open would take the next request as a new one),
     and nothing but a WebSocket upgrade is carried (h2c, which tunnels whole requests past a proxy's headers, is refused).

A request that is not an upgrade also has its `Connection` header replaced by `close`, so the sandbox ends the connection
after one answer; an upgrade's two are said by the door as `Connection: Upgrade` and `Upgrade: websocket`. The client's own
`Connection` never goes on: whatever header it names is hop-by-hop, and netd strips those before it reads the marker
(netd also reads it first since, but the door does not lean on that). Anything that is not plainly HTTP/1.x (a bare line feed, a header name with a space in it, a folded
header, both a Content-Length and a Transfer-Encoding) is answered 400 rather than interpreted: two parsers that disagree
about a request are how a header gets smuggled past one of them. */

/// The header the daemon reads as "this request came through the door, so it is not local".
pub const MARKER: &str = "x-intentic-lan-door";
/// The header netd puts on what arrives on the loopback port; a client of the door must never be able to send it.
const LISTENER: &str = "x-intentic-listener";

/// What a request head may be: the sandbox's own proxies cap theirs near this.
pub const HEAD_LIMIT: usize = 64 * 1024;
/// All of the head, not each read of it: a client that sends a byte a second must not hold a thread for ever.
const HEAD_TIMEOUT: Duration = Duration::from_secs(30);
/// Silence while a body or an answer is in flight, or an answer nobody takes, after which the connection is let go.
const IDLE: Duration = Duration::from_secs(120);
const UPSTREAM_CONNECT: Duration = Duration::from_secs(5);
/// How long a finished answer waits for the client to close before the door does (see `close_politely`).
const LINGER: Duration = Duration::from_secs(2);
/// How many connections the door serves at once; the next is refused, so a stranger cannot use up this computer's threads.
pub const MAX_CONNECTIONS: usize = 256;
/// How many of them for one address: a browser takes six at a time and one for each WebSocket.
const MAX_FROM_ONE: usize = 64;

/// An answer the door gives itself instead of forwarding.
#[derive(Debug, PartialEq)]
pub struct Refusal {
    pub status: u16,
    pub reason: &'static str,
}

fn bad(reason: &'static str) -> Refusal {
    Refusal {
        status: 400,
        reason,
    }
}

/// How the request's body is framed, which is how far the door forwards what the client sends after the head.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Body {
    None,
    Length(u64),
    Chunked,
}

/// A request head the door will forward, rewritten.
#[derive(Debug, PartialEq)]
pub struct Request {
    /// The rewritten head, ending in the blank line.
    pub head: Vec<u8>,
    /// A WebSocket handshake: its `Connection` and `Upgrade` were kept.
    pub upgrade: bool,
    pub body: Body,
}

fn is_token(bytes: &[u8]) -> bool {
    !bytes.is_empty()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(b))
}

fn trimmed(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|b| !matches!(b, b' ' | b'\t'))
        .unwrap_or(bytes.len());
    let end = bytes
        .iter()
        .rposition(|b| !matches!(b, b' ' | b'\t'))
        .map_or(start, |at| at + 1);
    &bytes[start..end]
}

fn lines_of(text: &[u8]) -> Vec<&[u8]> {
    let mut lines = Vec::new();
    let mut from = 0;
    while let Some(at) = text[from..].windows(2).position(|pair| pair == b"\r\n") {
        lines.push(&text[from..from + at]);
        from += at + 2;
    }
    lines.push(&text[from..]);
    lines
}

/// `METHOD target HTTP/1.x`, with a method that is a token, a target of visible bytes and no CONNECT (which would have
/// the sandbox open a tunnel). Pure.
fn request_line_ok(line: &[u8]) -> bool {
    let mut parts = line.split(|b| *b == b' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    is_token(method)
        && method != b"CONNECT"
        && !target.is_empty()
        && target.iter().all(|b| *b > 0x20 && *b != 0x7f)
        && (version == b"HTTP/1.1" || version == b"HTTP/1.0")
}

/// The request's head (everything up to and including the blank line) as it will be forwarded, and how its body is framed;
/// or the answer to give instead. Pure.
pub fn rewrite(head: &[u8]) -> Result<Request, Refusal> {
    if head.len() > HEAD_LIMIT {
        return Err(bad("the request head is too large"));
    }
    let Some(text) = head.strip_suffix(b"\r\n\r\n") else {
        return Err(bad("the request head does not end"));
    };
    // Every line ends in CR LF and nothing else does: a parser upstream that also breaks lines at a bare LF would see
    // a header the filtering below never did.
    for (at, byte) in text.iter().enumerate() {
        let bare_cr = *byte == b'\r' && text.get(at + 1) != Some(&b'\n');
        let bare_lf = *byte == b'\n' && (at == 0 || text[at - 1] != b'\r');
        if bare_cr || bare_lf || *byte == 0 {
            return Err(bad("the request head is not plain HTTP"));
        }
    }
    let lines = lines_of(text);
    let request_line = lines[0];
    if !request_line_ok(request_line) {
        return Err(bad("not a request this door carries"));
    }

    let mut kept: Vec<&[u8]> = Vec::new();
    let mut upgrades: Vec<&[u8]> = Vec::new();
    let mut tokens: Vec<String> = Vec::new();
    let mut lengths: Vec<&[u8]> = Vec::new();
    let mut codings: Vec<&[u8]> = Vec::new();
    for line in &lines[1..] {
        if matches!(line.first(), Some(b' ' | b'\t')) {
            return Err(bad("folded headers are not carried"));
        }
        let Some(colon) = line.iter().position(|b| *b == b':') else {
            return Err(bad("a header without a colon"));
        };
        let name = &line[..colon];
        if !is_token(name) {
            return Err(bad("a header name that is not a name"));
        }
        let value = trimmed(&line[colon + 1..]);
        match String::from_utf8_lossy(name).to_ascii_lowercase().as_str() {
            MARKER | LISTENER => {}
            "connection" => {
                tokens.extend(
                    String::from_utf8_lossy(value)
                        .split(',')
                        .map(|token| token.trim().to_ascii_lowercase()),
                );
            }
            "upgrade" => upgrades.push(line),
            "content-length" => {
                lengths.push(value);
                kept.push(line);
            }
            "transfer-encoding" => {
                codings.push(value);
                kept.push(line);
            }
            _ => kept.push(line),
        }
    }

    let upgrade_value = |line: &&[u8]| -> Vec<u8> {
        let colon = line.iter().position(|b| *b == b':').unwrap_or(0);
        trimmed(&line[colon + 1..]).to_ascii_lowercase()
    };
    let upgrade = !upgrades.is_empty() && tokens.iter().any(|token| token == "upgrade");
    if upgrade
        && (upgrades.len() != 1
            || upgrade_value(&upgrades[0]) != b"websocket"
            || tokens.iter().any(|token| token == "http2-settings"))
    {
        return Err(bad("only a WebSocket upgrade is carried"));
    }

    let body = match (lengths.is_empty(), codings.is_empty()) {
        (false, false) => {
            return Err(bad(
                "both a Content-Length and a Transfer-Encoding make a request ambiguous",
            ))
        }
        (true, false) => {
            if codings.len() == 1 && codings[0].eq_ignore_ascii_case(b"chunked") {
                Body::Chunked
            } else {
                return Err(Refusal {
                    status: 501,
                    reason: "this door carries chunked bodies and no other transfer coding",
                });
            }
        }
        (false, true) => {
            if lengths.iter().any(|length| *length != lengths[0]) {
                return Err(bad("two different Content-Lengths"));
            }
            let digits = lengths[0];
            if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
                return Err(bad("a Content-Length that is not a number"));
            }
            match std::str::from_utf8(digits)
                .ok()
                .and_then(|text| text.parse().ok())
            {
                Some(length) => Body::Length(length),
                None => return Err(bad("a Content-Length that is not a number")),
            }
        }
        (true, true) => Body::None,
    };
    if upgrade && body != Body::None && body != Body::Length(0) {
        return Err(bad("a WebSocket handshake carries no body"));
    }

    let mut out = Vec::with_capacity(head.len() + 64);
    out.extend_from_slice(request_line);
    out.extend_from_slice(b"\r\n");
    for line in kept {
        out.extend_from_slice(line);
        out.extend_from_slice(b"\r\n");
    }
    if upgrade {
        out.extend_from_slice(b"Connection: Upgrade\r\nUpgrade: websocket\r\n");
    } else {
        out.extend_from_slice(b"Connection: close\r\n");
    }
    out.extend_from_slice(format!("{MARKER}: 1\r\n\r\n").as_bytes());
    Ok(Request {
        head: out,
        upgrade,
        body: if upgrade { Body::None } else { body },
    })
}

/// What reading a head came to.
#[derive(Debug, PartialEq)]
pub enum Head {
    /// The head with its blank line, and whatever the same reads brought after it.
    Complete {
        head: Vec<u8>,
        rest: Vec<u8>,
    },
    Refused(Refusal),
    /// The other side left before saying anything: nothing to answer.
    Silent,
}

/// Reads up to the blank line that ends a head, at most [`HEAD_LIMIT`] bytes of it. `before_read` runs ahead of every read
/// (it is where the caller keeps its deadline). Bytes read past the blank line are handed back, never dropped.
pub fn read_head<R: Read>(from: &mut R, mut before_read: impl FnMut() -> io::Result<()>) -> Head {
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut searched = 0;
    loop {
        let read = before_read().and_then(|()| from.read(&mut chunk));
        match read {
            Ok(0) => {
                return if buffer.is_empty() {
                    Head::Silent
                } else {
                    Head::Refused(bad("the request ended before its head did"))
                }
            }
            Ok(count) => buffer.extend_from_slice(&chunk[..count]),
            Err(err) => {
                return if buffer.is_empty() {
                    Head::Silent
                } else if matches!(
                    err.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) {
                    Head::Refused(Refusal {
                        status: 408,
                        reason: "the request head took too long",
                    })
                } else {
                    Head::Silent
                };
            }
        }
        if let Some(at) = buffer[searched..]
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
        {
            let end = searched + at + 4;
            if end > HEAD_LIMIT {
                return Head::Refused(bad("the request head is too large"));
            }
            let rest = buffer.split_off(end);
            return Head::Complete { head: buffer, rest };
        }
        if buffer.len() >= HEAD_LIMIT {
            return Head::Refused(bad("the request head is too large"));
        }
        searched = buffer.len().saturating_sub(3);
    }
}

fn invalid(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what.to_string())
}

/// One line up to its CR LF, at most `cap` bytes long.
fn read_line<R: BufRead>(from: &mut R, cap: u64) -> io::Result<Vec<u8>> {
    let mut line = Vec::new();
    from.by_ref().take(cap).read_until(b'\n', &mut line)?;
    if line.is_empty() {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    if !line.ends_with(b"\r\n") {
        return Err(invalid("a chunk line that does not end"));
    }
    Ok(line)
}

/// A chunked body from `from` to `to`, chunk by chunk, up to and including its last chunk; nothing after it. The sizes are
/// plain hex digits and nothing else; the trailers are read and not forwarded (they are headers, and the only headers the
/// door lets through are the ones it rewrote).
fn forward_chunked<R: BufRead, W: Write>(from: &mut R, to: &mut W) -> io::Result<()> {
    loop {
        let line = read_line(from, 4096)?;
        let text = &line[..line.len() - 2];
        if text.iter().any(|b| matches!(b, b'\r' | b'\n' | 0)) {
            return Err(invalid("a chunk line that is not plain"));
        }
        let size = text.split(|b| *b == b';').next().unwrap_or_default();
        if size.is_empty() || size.len() > 16 || !size.iter().all(u8::is_ascii_hexdigit) {
            return Err(invalid("a chunk size that is not hex digits"));
        }
        let size = std::str::from_utf8(size)
            .ok()
            .and_then(|digits| u64::from_str_radix(digits, 16).ok())
            .ok_or_else(|| invalid("a chunk size that is not a number"))?;
        to.write_all(&line)?;
        if size == 0 {
            let mut trailers = 0;
            loop {
                let trailer = read_line(from, 8192)?;
                trailers += trailer.len();
                if trailers > 16 * 1024 {
                    return Err(invalid("trailers that never end"));
                }
                if trailer == b"\r\n" {
                    return to.write_all(b"\r\n");
                }
            }
        }
        let copied = io::copy(&mut from.by_ref().take(size), to)?;
        if copied < size {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let mut end = [0u8; 2];
        from.read_exact(&mut end)?;
        if &end != b"\r\n" {
            return Err(invalid("a chunk that does not end"));
        }
        to.write_all(&end)?;
    }
}

/// The request's body, from `rest` (what came with the head) and then `from`, to `to`: exactly what its head declared.
fn forward_body<R: Read, W: Write>(body: Body, rest: &[u8], from: R, to: &mut W) -> io::Result<()> {
    match body {
        Body::None => Ok(()),
        Body::Length(total) => {
            let first = usize::try_from(total).map_or(rest.len(), |total| total.min(rest.len()));
            to.write_all(&rest[..first])?;
            let wanted = total - first as u64;
            if io::copy(&mut from.take(wanted), to)? < wanted {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            Ok(())
        }
        Body::Chunked => forward_chunked(&mut BufReader::new(rest.chain(from)), to),
    }
}

/// Reads and drops what the client sends, so a connection closed over unread bytes is not reset under an answer on its way.
fn drain<R: Read>(mut from: R) {
    let mut sink = [0u8; 8192];
    while matches!(from.read(&mut sink), Ok(count) if count > 0) {}
}

/// Ends a connection the way a server should: a FIN after the answer, then what the client still sends is read for a moment
/// before the socket closes, since closing over unread bytes sends a reset that can take the answer's tail with it.
fn close_politely(client: &TcpStream) {
    let _ = client.shutdown(Shutdown::Write);
    let until = Instant::now() + LINGER;
    let mut sink = [0u8; 8192];
    let mut total = 0;
    while total < 4 * HEAD_LIMIT {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || client.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match (&*client).read(&mut sink) {
            Ok(0) | Err(_) => break,
            Ok(count) => total += count,
        }
    }
    let _ = client.shutdown(Shutdown::Both);
}

fn phrase(status: u16) -> &'static str {
    match status {
        400 => "Bad Request",
        408 => "Request Timeout",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Error",
    }
}

/// The door's own answer, one sentence of plain text, and the end of the connection.
fn respond(client: &TcpStream, refusal: &Refusal) {
    let body = format!("{}\n", refusal.reason);
    let _ = client.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = (&*client).write_all(
        format!(
            "HTTP/1.1 {} {}\r\nconnection: close\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: {}\r\n\r\n{body}",
            refusal.status,
            phrase(refusal.status),
            body.len()
        )
        .as_bytes(),
    );
    close_politely(client);
}

/// The answer to a connection past the limit, said from the accept loop itself: a short write that cannot wait on the
/// stranger, and no lingering, which would let strangers hold the loop up.
fn turn_away(client: &TcpStream) {
    let body = "this door is serving as many connections as it will\n";
    let _ = client.set_write_timeout(Some(Duration::from_secs(1)));
    let _ = (&*client).write_all(
        format!(
            "HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        )
        .as_bytes(),
    );
    let _ = client.shutdown(Shutdown::Both);
}

/// The status of an answer's head: `HTTP/1.1 101 Switching Protocols` → 101. Pure.
fn status_of(head: &[u8]) -> Option<u16> {
    let line = head.split(|b| *b == b'\r').next()?;
    let text = std::str::from_utf8(line).ok()?;
    let mut words = text.split(' ');
    words
        .next()
        .filter(|version| version.starts_with("HTTP/1."))?;
    words.next()?.parse().ok()
}

/// One request that is not an upgrade: its head, its body as far as the head says, and the answer back, on one connection
/// that ends with the answer.
fn relay_plain(client: &TcpStream, upstream: &TcpStream, request: &Request, rest: &[u8]) {
    let _ = client.set_read_timeout(Some(IDLE));
    if (&*upstream).write_all(&request.head).is_err() {
        respond(client, &gateway());
        return;
    }
    let (done, finished) = mpsc::channel::<()>();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let mut to = upstream;
            if forward_body(request.body, rest, client, &mut to).is_err() {
                let _ = upstream.shutdown(Shutdown::Both);
            }
            drain(client);
            let _ = done.send(());
        });
        let _ = io::copy(&mut &*upstream, &mut &*client);
        let _ = client.shutdown(Shutdown::Write);
        let _ = finished.recv_timeout(LINGER);
        let _ = client.shutdown(Shutdown::Both);
        let _ = upstream.shutdown(Shutdown::Both);
    });
}

fn gateway() -> Refusal {
    Refusal {
        status: 502,
        reason: "the sandbox did not answer",
    }
}

/// A WebSocket handshake: the client's bytes wait until the sandbox has answered. A `101` makes the connection a plain pipe
/// both ways; any other answer is relayed and nothing more of the client's is forwarded.
fn relay_upgrade(client: &TcpStream, upstream: &TcpStream, request: &Request, rest: &[u8]) {
    if (&*upstream).write_all(&request.head).is_err() {
        respond(client, &gateway());
        return;
    }
    let deadline = Instant::now() + HEAD_TIMEOUT;
    let answer = read_head(&mut &*upstream, || {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        upstream.set_read_timeout(Some(left))
    });
    let Head::Complete { head, rest: early } = answer else {
        respond(client, &gateway());
        return;
    };
    let _ = upstream.set_read_timeout(None);
    if (&*client).write_all(&head).is_err() || (&*client).write_all(&early).is_err() {
        return;
    }
    if status_of(&head) != Some(101) {
        let _ = io::copy(&mut &*upstream, &mut &*client);
        close_politely(client);
        let _ = upstream.shutdown(Shutdown::Both);
        return;
    }
    let _ = client.set_read_timeout(None);
    if (&*upstream).write_all(rest).is_err() {
        return;
    }
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let _ = io::copy(&mut &*client, &mut &*upstream);
            // The client is done sending; the sandbox may still be saying its goodbye.
            let _ = upstream.shutdown(Shutdown::Write);
        });
        let _ = io::copy(&mut &*upstream, &mut &*client);
        let _ = client.shutdown(Shutdown::Both);
        let _ = upstream.shutdown(Shutdown::Both);
    });
}

/// One connection, start to end.
fn handle(client: TcpStream, upstream_port: u16) {
    let _ = client.set_nodelay(true);
    let deadline = Instant::now() + HEAD_TIMEOUT;
    let read = read_head(&mut &client, || {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        client.set_read_timeout(Some(left))
    });
    let (head, rest) = match read {
        Head::Complete { head, rest } => (head, rest),
        Head::Refused(refusal) => return respond(&client, &refusal),
        Head::Silent => return,
    };
    let request = match rewrite(&head) {
        Ok(request) => request,
        Err(refusal) => return respond(&client, &refusal),
    };
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, upstream_port));
    let Ok(upstream) = TcpStream::connect_timeout(&address, UPSTREAM_CONNECT) else {
        return respond(&client, &gateway());
    };
    let _ = upstream.set_nodelay(true);
    if request.upgrade {
        relay_upgrade(&client, &upstream, &request, &rest);
    } else {
        relay_plain(&client, &upstream, &request, &rest);
    }
}

/// The ports the door tries, in order: ten thousand above the sandbox's own loopback port when that is a port (docker holds
/// `127.0.0.1:<port>`, and the same one on every address is refused on Linux), then whichever one the system picks. Pure.
pub fn candidates(local_port: u16) -> Vec<u16> {
    local_port
        .checked_add(10_000)
        .into_iter()
        .chain(std::iter::once(0))
        .collect()
}

/// The connections being served: whose they are, one entry for each.
type Served = Arc<Mutex<Vec<IpAddr>>>;

/// A place in the door's room for one connection, given back when the connection ends.
struct Slot {
    served: Served,
    from: IpAddr,
}

impl Slot {
    fn take(served: &Served, from: IpAddr, most: usize, each: usize) -> Option<Slot> {
        let mut places = served.lock().unwrap_or_else(PoisonError::into_inner);
        if places.len() >= most || places.iter().filter(|one| **one == from).count() >= each {
            return None;
        }
        places.push(from);
        Some(Slot {
            served: Arc::clone(served),
            from,
        })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut places = self.served.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(at) = places.iter().position(|one| *one == self.from) {
            places.swap_remove(at);
        }
    }
}

/// A bound door, not yet serving.
pub struct Door {
    listener: TcpListener,
    upstream: u16,
    most: usize,
    each: usize,
    /// How long a client may take nothing of what waits for it.
    patience: Duration,
}

impl Door {
    /// On every address of this computer, on the first of `candidates` that is free.
    pub fn bind(candidates: &[u16], upstream: u16) -> io::Result<Door> {
        let mut last = None;
        for port in candidates {
            match TcpListener::bind((Ipv4Addr::UNSPECIFIED, *port)) {
                Ok(listener) => return Ok(Door::over(listener, upstream)),
                Err(err) => last = Some(err),
            }
        }
        Err(last.unwrap_or_else(|| io::Error::other("no port to listen on")))
    }

    /// On exactly `address` (the tests', on loopback).
    #[cfg(test)]
    pub fn bind_to(address: SocketAddr, upstream: u16) -> io::Result<Door> {
        Ok(Door::over(TcpListener::bind(address)?, upstream))
    }

    fn over(listener: TcpListener, upstream: u16) -> Door {
        Door {
            listener,
            upstream,
            most: MAX_CONNECTIONS,
            each: MAX_FROM_ONE,
            patience: IDLE,
        }
    }

    pub fn port(&self) -> u16 {
        self.listener
            .local_addr()
            .map_or(0, |address| address.port())
    }

    /// Starts serving on a thread of its own.
    pub fn start(self) -> io::Result<Running> {
        let port = self.port();
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = Arc::clone(&stop);
        let thread = std::thread::Builder::new()
            .name("lan-door".to_string())
            .spawn(move || self.serve(&stopping))?;
        Ok(Running { port, stop, thread })
    }

    fn serve(self, stop: &AtomicBool) {
        let served = Served::default();
        for incoming in self.listener.incoming() {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            let Ok(client) = incoming else {
                // Out of descriptors, most likely: not a reason to spin.
                std::thread::sleep(Duration::from_millis(50));
                continue;
            };
            let Ok(from) = client.peer_addr() else {
                continue;
            };
            let Some(slot) = Slot::take(&served, from.ip(), self.most, self.each) else {
                turn_away(&client);
                continue;
            };
            let (upstream, patience) = (self.upstream, self.patience);
            let _ = std::thread::Builder::new()
                .name("lan-door-connection".to_string())
                .spawn(move || {
                    let _slot = slot;
                    let _ = client.set_write_timeout(Some(patience));
                    handle(client, upstream);
                });
        }
    }
}

/// A door that is serving.
pub struct Running {
    port: u16,
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
}

impl Running {
    /// Stops accepting. Connections already open end with the process, or by themselves.
    pub fn stop(self) {
        self.stop.store(true, Ordering::SeqCst);
        // The accept loop is blocked in accept(): a connection of its own wakes it to see the flag.
        let _ = TcpStream::connect_timeout(
            &SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)),
            Duration::from_secs(1),
        );
        let _ = self.thread.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn head(lines: &[&str]) -> Vec<u8> {
        let mut text = lines.join("\r\n");
        text.push_str("\r\n\r\n");
        text.into_bytes()
    }

    fn rewritten(lines: &[&str]) -> String {
        String::from_utf8(rewrite(&head(lines)).expect("a request").head).unwrap()
    }

    fn count(text: &str, header: &str) -> usize {
        text.to_ascii_lowercase()
            .split("\r\n")
            .filter(|line| line.starts_with(&format!("{header}:")))
            .count()
    }

    #[test]
    fn every_request_gets_the_marker_and_the_clients_own_is_never_kept() {
        let out = rewritten(&[
            "GET /editor/ HTTP/1.1",
            "Host: sandbox",
            "X-Intentic-Lan-Door: 0",
            "x-intentic-lan-door: 1",
            "X-INTENTIC-LISTENER: loopback",
            "x-intentic-listener: loopback",
        ]);
        assert_eq!(count(&out, MARKER), 1);
        assert!(
            out.ends_with("\r\nx-intentic-lan-door: 1\r\n\r\n"),
            "{out:?}"
        );
        assert_eq!(count(&out, LISTENER), 0);
        assert!(!out.contains(": 0"));
    }

    #[test]
    fn a_plain_request_is_closed_after_its_answer() {
        let out = rewritten(&[
            "GET / HTTP/1.1",
            "Host: sandbox",
            "CONNECTION: keep-alive, Foo",
            "Keep-Alive: timeout=5",
            "connection: Keep-Alive",
        ]);
        assert_eq!(count(&out, "connection"), 1);
        assert!(out.contains("\r\nConnection: close\r\n"));
        assert!(!out.to_ascii_lowercase().contains("keep-alive, foo"));
        // An Upgrade header with no Connection: upgrade is no upgrade, and is not passed on.
        let out = rewritten(&["GET / HTTP/1.1", "Host: s", "Upgrade: h2c"]);
        assert_eq!(count(&out, "upgrade"), 0);
        assert!(out.contains("Connection: close"));
    }

    #[test]
    fn a_websocket_handshake_is_carried_with_the_doors_own_connection_and_upgrade() {
        let request = rewrite(&head(&[
            "GET /ws HTTP/1.1",
            "Host: sandbox",
            "Connection: keep-alive, Upgrade",
            "Upgrade: WebSocket",
            "Sec-WebSocket-Key: abc",
            "x-intentic-lan-door: 0",
        ]))
        .unwrap();
        let out = String::from_utf8(request.head).unwrap();
        assert!(request.upgrade);
        assert!(out.contains("\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"));
        assert_eq!(count(&out, "connection"), 1);
        assert_eq!(count(&out, "upgrade"), 1);
        assert!(out.contains("\r\nSec-WebSocket-Key: abc\r\n"));
        assert_eq!(count(&out, MARKER), 1);
        assert!(!out.contains("Connection: close"));
    }

    /// A header named in `Connection` is hop-by-hop, and a proxy after the door drops it: naming the marker there must
    /// not get it dropped, so the client's `Connection` never goes on.
    #[test]
    fn a_client_cannot_make_the_marker_hop_by_hop() {
        for connection in [
            "Connection: Upgrade, x-intentic-lan-door",
            "Connection: x-intentic-lan-door",
        ] {
            let out = rewritten(&[
                "GET /system/mux HTTP/1.1",
                "Host: sandbox",
                connection,
                "Upgrade: websocket",
            ]);
            assert!(!out
                .to_ascii_lowercase()
                .contains("connection: upgrade, x-intentic"));
            assert!(!out.to_ascii_lowercase().contains("connection: x-intentic"));
            assert_eq!(count(&out, "connection"), 1, "{out:?}");
            assert_eq!(count(&out, MARKER), 1);
        }
    }

    #[test]
    fn nothing_but_a_websocket_is_upgraded_to() {
        for upgrade in ["h2c", "websocket, h2c", "TLS/1.2"] {
            let upgrade = format!("Upgrade: {upgrade}");
            let refused = rewrite(&head(&[
                "GET / HTTP/1.1",
                "Connection: Upgrade, HTTP2-Settings",
                &upgrade,
                "HTTP2-Settings: AAMAAABkAAQAAP__",
            ]));
            assert_eq!(refused.unwrap_err().status, 400, "{upgrade}");
        }
        let two = rewrite(&head(&[
            "GET / HTTP/1.1",
            "Connection: Upgrade",
            "Upgrade: websocket",
            "Upgrade: h2c",
        ]));
        assert_eq!(two.unwrap_err().status, 400);
        let with_body = rewrite(&head(&[
            "GET / HTTP/1.1",
            "Connection: Upgrade",
            "Upgrade: websocket",
            "Content-Length: 5",
        ]));
        assert_eq!(with_body.unwrap_err().status, 400);
    }

    #[test]
    fn the_request_line_and_every_other_header_are_kept_as_they_came() {
        let out = rewritten(&[
            "POST /system/session/codes?a=b%20c HTTP/1.1",
            "Host: 192.168.1.20:40238",
            "Authorization: Bearer t",
            "X-Odd:   spaced value  ",
            "Content-Length: 2",
        ]);
        assert_eq!(
            out,
            "POST /system/session/codes?a=b%20c HTTP/1.1\r\nHost: 192.168.1.20:40238\r\nAuthorization: Bearer t\r\nX-Odd:   spaced value  \r\nContent-Length: 2\r\nConnection: close\r\nx-intentic-lan-door: 1\r\n\r\n"
        );
    }

    #[test]
    fn a_request_that_is_not_plainly_http_is_refused() {
        let refused = |bytes: &[u8]| rewrite(bytes).unwrap_err().status;
        // No head at all, or one that never ends.
        assert_eq!(refused(b"\r\n\r\n"), 400);
        assert_eq!(refused(b"GET / HTTP/1.1\r\nHost: s\r\n"), 400);
        // A request line that is not three words, a method that is not a name, a version that is not HTTP/1.
        assert_eq!(refused(b"GET /\r\n\r\n"), 400);
        assert_eq!(refused(b"GE T / HTTP/1.1\r\n\r\n"), 400);
        assert_eq!(refused(b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"), 400);
        assert_eq!(refused(b"CONNECT example.com:443 HTTP/1.1\r\n\r\n"), 400);
        // Line breaks and names two parsers could read two ways.
        assert_eq!(
            refused(b"GET / HTTP/1.1\r\nA: 1\nx-intentic-lan-door: 0\r\n\r\n"),
            400
        );
        assert_eq!(refused(b"GET / HTTP/1.1\r\nA: 1\rB: 2\r\n\r\n"), 400);
        assert_eq!(
            refused(b"GET / HTTP/1.1\r\nx-intentic-lan-door : 0\r\n\r\n"),
            400
        );
        assert_eq!(
            refused(b"GET / HTTP/1.1\r\nA: 1\r\n x-intentic-lan-door: 0\r\n\r\n"),
            400
        );
        assert_eq!(refused(b"GET / HTTP/1.1\r\nno colon here\r\n\r\n"), 400);
        assert_eq!(refused(b"GET / HTTP/1.1\r\nA: \x00\r\n\r\n"), 400);
        // Too large to be a head.
        let mut huge = b"GET / HTTP/1.1\r\n".to_vec();
        huge.extend(std::iter::repeat_n(b'a', HEAD_LIMIT));
        huge.extend_from_slice(b"\r\n\r\n");
        assert_eq!(refused(&huge), 400);
    }

    #[test]
    fn the_body_is_framed_by_its_head_or_the_request_is_refused() {
        let body = |lines: &[&str]| rewrite(&head(lines)).map(|request| request.body);
        assert_eq!(body(&["GET / HTTP/1.1"]), Ok(Body::None));
        assert_eq!(
            body(&["POST / HTTP/1.1", "content-length: 12"]),
            Ok(Body::Length(12))
        );
        assert_eq!(
            body(&["POST / HTTP/1.1", "Content-Length: 3", "content-length: 3"]),
            Ok(Body::Length(3))
        );
        assert_eq!(
            body(&["POST / HTTP/1.1", "Transfer-Encoding: Chunked"]),
            Ok(Body::Chunked)
        );
        let status = |lines: &[&str]| rewrite(&head(lines)).unwrap_err().status;
        assert_eq!(
            status(&["POST / HTTP/1.1", "Content-Length: 3", "Content-Length: 4"]),
            400
        );
        assert_eq!(status(&["POST / HTTP/1.1", "Content-Length: 3, 3"]), 400);
        assert_eq!(status(&["POST / HTTP/1.1", "Content-Length: +3"]), 400);
        assert_eq!(
            status(&["POST / HTTP/1.1", "Content-Length: 99999999999999999999999"]),
            400
        );
        assert_eq!(
            status(&[
                "POST / HTTP/1.1",
                "Content-Length: 3",
                "Transfer-Encoding: chunked"
            ]),
            400
        );
        assert_eq!(
            status(&["POST / HTTP/1.1", "Transfer-Encoding: gzip, chunked"]),
            501
        );
    }

    #[test]
    fn a_head_is_read_to_its_blank_line_and_what_came_after_it_is_kept() {
        let wire = b"POST / HTTP/1.1\r\nContent-Length: 5\r\n\r\nhello".to_vec();
        // However the bytes arrive, a byte at a time included.
        struct Dribble(Cursor<Vec<u8>>);
        impl Read for Dribble {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                let end = buffer.len().min(1);
                self.0.read(&mut buffer[..end])
            }
        }
        for mut from in [
            Box::new(Cursor::new(wire.clone())) as Box<dyn Read>,
            Box::new(Dribble(Cursor::new(wire.clone()))),
        ] {
            let Head::Complete { head, rest } = read_head(&mut from, || Ok(())) else {
                panic!("a complete head")
            };
            assert_eq!(head, b"POST / HTTP/1.1\r\nContent-Length: 5\r\n\r\n");
            assert!(rest.is_empty() || rest == b"hello");
        }
        let Head::Complete { rest, .. } = read_head(&mut Cursor::new(wire), || Ok(())) else {
            panic!("a complete head")
        };
        assert_eq!(rest, b"hello");
    }

    #[test]
    fn a_head_that_never_ends_or_never_began_is_answered_or_let_go() {
        let mut huge = Cursor::new(vec![b'a'; HEAD_LIMIT + 1000]);
        assert_eq!(
            read_head(&mut huge, || Ok(())),
            Head::Refused(bad("the request head is too large"))
        );
        // A blank line past the limit is no head either.
        let mut late = b"GET / HTTP/1.1\r\n".to_vec();
        late.extend(std::iter::repeat_n(b'a', HEAD_LIMIT));
        late.extend_from_slice(b"\r\n\r\n");
        assert_eq!(
            read_head(&mut Cursor::new(late), || Ok(())),
            Head::Refused(bad("the request head is too large"))
        );
        assert!(matches!(
            read_head(&mut Cursor::new(b"GET / HT".to_vec()), || Ok(())),
            Head::Refused(Refusal { status: 400, .. })
        ));
        assert_eq!(
            read_head(&mut Cursor::new(Vec::new()), || Ok(())),
            Head::Silent
        );
        // The caller's deadline ending the wait: said when something had come, silent when nothing had.
        let timed_out = || Err(io::ErrorKind::TimedOut.into());
        assert_eq!(
            read_head(&mut Cursor::new(Vec::new()), timed_out),
            Head::Silent
        );
        let mut first = true;
        let cut = |first: &mut bool| {
            if std::mem::replace(first, false) {
                Ok(())
            } else {
                Err(io::Error::from(io::ErrorKind::TimedOut))
            }
        };
        assert!(matches!(
            read_head(&mut Cursor::new(b"GET / HT".to_vec()), || cut(&mut first)),
            Head::Refused(Refusal { status: 408, .. })
        ));
    }

    #[test]
    fn a_chunked_body_is_forwarded_to_its_last_chunk_and_no_further() {
        let wire = b"5\r\nhello\r\n6;ext=1\r\n world\r\n0\r\nX-Intentic-Lan-Door: 0\r\n\r\nGET /second HTTP/1.1\r\n\r\n";
        let mut forwarded = Vec::new();
        forward_body(Body::Chunked, b"", &wire[..], &mut forwarded).unwrap();
        assert_eq!(forwarded, b"5\r\nhello\r\n6;ext=1\r\n world\r\n0\r\n\r\n");
        // Some of it came with the head.
        let mut forwarded = Vec::new();
        forward_body(Body::Chunked, &wire[..4], &wire[4..], &mut forwarded).unwrap();
        assert_eq!(forwarded, b"5\r\nhello\r\n6;ext=1\r\n world\r\n0\r\n\r\n");
        for bad_wire in [
            &b"zz\r\nhello\r\n"[..],
            b"0x5\r\nhello\r\n",
            b" 5\r\nhello\r\n",
            b"5\r\nhelloXX",
            b"5\r\nhel",
            b"5\n",
            b"",
        ] {
            let mut sink = Vec::new();
            assert!(
                forward_body(Body::Chunked, b"", bad_wire, &mut sink).is_err(),
                "{bad_wire:?}"
            );
        }
    }

    #[test]
    fn a_sized_body_is_forwarded_to_its_length_and_no_further() {
        let mut forwarded = Vec::new();
        forward_body(Body::Length(5), b"he", &b"llo and more"[..], &mut forwarded).unwrap();
        assert_eq!(forwarded, b"hello");
        let mut forwarded = Vec::new();
        forward_body(Body::Length(2), b"hello", &b""[..], &mut forwarded).unwrap();
        assert_eq!(forwarded, b"he");
        let mut forwarded = Vec::new();
        forward_body(
            Body::None,
            b"GET /second HTTP/1.1",
            &b"more"[..],
            &mut forwarded,
        )
        .unwrap();
        assert!(forwarded.is_empty());
        let mut forwarded = Vec::new();
        assert!(forward_body(Body::Length(9), b"he", &b"llo"[..], &mut forwarded).is_err());
    }

    #[test]
    fn the_port_is_ten_thousand_above_the_sandboxs_and_the_systems_choice_after_it() {
        assert_eq!(candidates(30238), vec![40238, 0]);
        assert_eq!(candidates(55535), vec![65535, 0]);
        assert_eq!(candidates(55536), vec![0]);
        assert_eq!(candidates(65535), vec![0]);
    }

    #[test]
    fn a_taken_port_falls_through_to_the_next() {
        let taken = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        let door = Door::bind(&[port, 0], 1).unwrap();
        assert_ne!(door.port(), port);
        assert_ne!(door.port(), 0);
        assert!(Door::bind(&[port], 1).is_err());
        assert!(Door::bind(&[], 1).is_err());
    }

    #[test]
    fn a_status_is_read_from_the_head_of_an_answer() {
        assert_eq!(
            status_of(b"HTTP/1.1 101 Switching Protocols\r\nA: b\r\n\r\n"),
            Some(101)
        );
        assert_eq!(status_of(b"HTTP/1.1 200\r\n\r\n"), Some(200));
        assert_eq!(status_of(b"garbage\r\n\r\n"), None);
        assert_eq!(status_of(b""), None);
    }

    // The door end to end, in front of a stand-in sandbox on loopback.

    use std::net::TcpStream as Stream;

    /// A stand-in for the sandbox: one connection, handled by `script`, which is given the stream and the bytes read so far
    /// (the head, and the body when the head sizes one). What it returns is everything the stand-in received.
    fn upstream(
        script: impl FnOnce(&mut Stream, &mut Vec<u8>) + Send + 'static,
    ) -> (u16, std::thread::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut received = Vec::new();
            let mut chunk = [0u8; 4096];
            while !received.windows(4).any(|window| window == b"\r\n\r\n") {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0, "the door closed before a head: {received:?}");
                received.extend_from_slice(&chunk[..count]);
            }
            let text = String::from_utf8_lossy(&received).to_ascii_lowercase();
            let length = text
                .split("\r\n")
                .find_map(|line| line.strip_prefix("content-length: "))
                .and_then(|digits| digits.parse::<usize>().ok())
                .unwrap_or(0);
            let head_end = received.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
            while received.len() < head_end + length {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0, "the door closed inside a body");
                received.extend_from_slice(&chunk[..count]);
            }
            script(&mut stream, &mut received);
            received
        });
        (port, thread)
    }

    /// What the stand-in sees arrive in the next `wait`, appended to `received`.
    fn more(stream: &mut Stream, received: &mut Vec<u8>, wait: Duration) {
        stream.set_read_timeout(Some(wait)).unwrap();
        let mut chunk = [0u8; 4096];
        while let Ok(count) = stream.read(&mut chunk) {
            if count == 0 {
                break;
            }
            received.extend_from_slice(&chunk[..count]);
        }
    }

    fn door(upstream: u16) -> (Running, SocketAddr) {
        let door = Door::bind_to(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)), upstream).unwrap();
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, door.port()));
        (door.start().unwrap(), address)
    }

    fn ask(address: SocketAddr, wire: &[u8]) -> Vec<u8> {
        let mut client = Stream::connect(address).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let _ = client.write_all(wire);
        let mut answer = Vec::new();
        let _ = client.read_to_end(&mut answer);
        answer
    }

    const OK: &[u8] = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\ncontent-type: text/plain\r\n\r\nok";

    #[test]
    fn a_request_with_a_body_and_a_forged_marker_reaches_the_sandbox_marked_once_and_whole() {
        let (port, sandbox) = upstream(|stream, _| stream.write_all(OK).unwrap());
        let (door, address) = door(port);
        let answer = ask(
            address,
            b"POST /system/session/codes HTTP/1.1\r\nHost: 192.168.1.20\r\nX-Intentic-Lan-Door: 0\r\nx-intentic-listener: loopback\r\nContent-Length: 11\r\nConnection: keep-alive\r\n\r\nhello world",
        );
        assert_eq!(answer, OK);
        let received = String::from_utf8(sandbox.join().unwrap()).unwrap();
        assert_eq!(count(&received, MARKER), 1, "{received}");
        assert!(received.contains("\r\nx-intentic-lan-door: 1\r\n"));
        assert_eq!(count(&received, LISTENER), 0);
        assert!(received.contains("\r\nConnection: close\r\n"));
        assert!(
            received.starts_with("POST /system/session/codes HTTP/1.1\r\nHost: 192.168.1.20\r\n")
        );
        assert!(received.ends_with("\r\n\r\nhello world"), "{received}");
        door.stop();
    }

    #[test]
    fn a_second_request_pipelined_behind_the_first_never_reaches_the_sandbox() {
        let (port, sandbox) = upstream(|stream, received| {
            stream.write_all(OK).unwrap();
            more(stream, received, Duration::from_millis(400));
        });
        let (door, address) = door(port);
        let answer = ask(
            address,
            b"POST /a HTTP/1.1\r\nHost: s\r\nContent-Length: 3\r\n\r\nabcGET /second HTTP/1.1\r\nHost: s\r\n\r\n",
        );
        assert_eq!(answer, OK);
        let received = String::from_utf8(sandbox.join().unwrap()).unwrap();
        assert!(received.ends_with("\r\n\r\nabc"), "{received}");
        assert!(!received.contains("/second"), "{received}");
        door.stop();
    }

    #[test]
    fn a_chunked_request_is_forwarded_chunk_for_chunk_and_without_what_follows() {
        let (port, sandbox) = upstream(|stream, received| {
            // The stand-in reads a head only; the rest of the body is read here, up to the last chunk.
            for _ in 0..50 {
                if received.ends_with(b"0\r\n\r\n") {
                    break;
                }
                more(stream, received, Duration::from_millis(100));
            }
            stream.write_all(OK).unwrap();
            more(stream, received, Duration::from_millis(300));
        });
        let (door, address) = door(port);
        let answer = ask(
            address,
            b"POST /a HTTP/1.1\r\nHost: s\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\nx-intentic-lan-door: 0\r\n\r\nGET /second HTTP/1.1\r\nHost: s\r\n\r\n",
        );
        assert_eq!(answer, OK);
        let received = String::from_utf8(sandbox.join().unwrap()).unwrap();
        assert!(
            received.ends_with("\r\n\r\n3\r\nabc\r\n0\r\n\r\n"),
            "{received}"
        );
        assert_eq!(count(&received, MARKER), 1);
        assert!(!received.contains("/second"), "{received}");
        door.stop();
    }

    #[test]
    fn a_websocket_is_a_pipe_once_the_sandbox_says_101_and_its_handshake_is_marked() {
        let (port, sandbox) = upstream(|stream, received| {
            stream
                .write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
                .unwrap();
            let mut hello = [0u8; 5];
            stream.read_exact(&mut hello).unwrap();
            received.extend_from_slice(&hello);
            stream.write_all(b"world").unwrap();
        });
        let (door, address) = door(port);
        let mut client = Stream::connect(address).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        client
            .write_all(b"GET /ws HTTP/1.1\r\nHost: s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nx-intentic-lan-door: 0\r\n\r\nhello")
            .unwrap();
        let mut answer = Vec::new();
        client.read_to_end(&mut answer).unwrap();
        let answer = String::from_utf8(answer).unwrap();
        assert!(answer.starts_with("HTTP/1.1 101 "), "{answer}");
        assert!(answer.ends_with("\r\n\r\nworld"), "{answer}");
        let received = String::from_utf8(sandbox.join().unwrap()).unwrap();
        assert_eq!(count(&received, MARKER), 1, "{received}");
        assert!(received.contains("\r\nConnection: Upgrade\r\n"));
        assert!(received.ends_with("hello"));
        door.stop();
    }

    #[test]
    fn an_upgrade_the_sandbox_declines_does_not_open_the_connection_to_the_next_request() {
        let (port, sandbox) = upstream(|stream, received| {
            // Declined, and the connection kept: what a keep-alive client would send next must not arrive.
            stream.write_all(OK).unwrap();
            more(stream, received, Duration::from_millis(500));
        });
        let (door, address) = door(port);
        let mut client = Stream::connect(address).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        client
            .write_all(
                b"GET /ws HTTP/1.1\r\nHost: s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
            )
            .unwrap();
        let mut seen = [0u8; OK.len()];
        client.read_exact(&mut seen).unwrap();
        assert_eq!(&seen[..], OK);
        client
            .write_all(b"GET /second HTTP/1.1\r\nHost: s\r\n\r\n")
            .unwrap();
        std::thread::sleep(Duration::from_millis(100));
        let received = String::from_utf8(sandbox.join().unwrap()).unwrap();
        assert!(!received.contains("/second"), "{received}");
        door.stop();
    }

    #[test]
    fn what_is_not_plainly_http_is_answered_400_and_never_forwarded() {
        let (port, sandbox) = upstream(|stream, _| stream.write_all(OK).unwrap());
        let (door, address) = door(port);
        let answer = ask(
            address,
            b"GET / HTTP/1.1\r\nA: 1\nx-intentic-lan-door: 0\r\n\r\n",
        );
        assert!(
            String::from_utf8_lossy(&answer).starts_with("HTTP/1.1 400 "),
            "{answer:?}"
        );
        let mut huge = b"GET / HTTP/1.1\r\n".to_vec();
        for _ in 0..(HEAD_LIMIT / 64 + 100) {
            huge.extend_from_slice(
                b"X-Filler: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n",
            );
        }
        let answer = ask(address, &huge);
        assert!(
            String::from_utf8_lossy(&answer).starts_with("HTTP/1.1 400 "),
            "{answer:?}"
        );
        // Neither reached the sandbox: this request is the first it sees.
        let answer = ask(address, b"GET /fine HTTP/1.1\r\nHost: s\r\n\r\n");
        assert_eq!(answer, OK);
        let received = String::from_utf8(sandbox.join().unwrap()).unwrap();
        assert!(received.starts_with("GET /fine HTTP/1.1\r\n"), "{received}");
        door.stop();
    }

    #[test]
    fn a_sandbox_that_does_not_answer_is_a_502() {
        let nobody = crate::util::RefusingPort::hold();
        let (door, address) = door(nobody.port());
        let answer = ask(address, b"GET / HTTP/1.1\r\nHost: s\r\n\r\n");
        assert!(
            String::from_utf8_lossy(&answer).starts_with("HTTP/1.1 502 "),
            "{answer:?}"
        );
        door.stop();
    }

    #[test]
    fn one_address_cannot_take_every_place() {
        let served = Served::default();
        let (one, other) = (IpAddr::from([10, 0, 0, 1]), IpAddr::from([10, 0, 0, 2]));
        let held: Vec<Slot> = (0..2)
            .map(|_| Slot::take(&served, one, 3, 2).expect("a place"))
            .collect();
        assert!(Slot::take(&served, one, 3, 2).is_none());
        let theirs = Slot::take(&served, other, 3, 2).expect("a place for somebody else");
        assert!(
            Slot::take(&served, other, 3, 2).is_none(),
            "the door is full"
        );
        drop(held);
        assert_eq!(*served.lock().unwrap(), [other]);
        drop(theirs);
        assert!(Slot::take(&served, one, 3, 2).is_some());
    }

    /// Its place was held for as long as it liked.
    #[test]
    fn a_client_that_takes_nothing_of_its_answer_is_let_go() {
        let sandbox = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let mut door = Door::bind_to(
            SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            sandbox.local_addr().unwrap().port(),
        )
        .unwrap();
        door.patience = Duration::from_millis(200);
        let running = door.start().unwrap();
        let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, running.port)).unwrap();
        client
            .write_all(b"GET / HTTP/1.1\r\nhost: door\r\n\r\n")
            .unwrap();
        let (mut upstream, _) = sandbox.accept().unwrap();
        upstream
            .set_write_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        // More than every buffer on the way holds: it ends only when the door closes.
        let answer = vec![b'x'; 1024 * 1024];
        let ended = (0..256).find_map(|_| upstream.write_all(&answer).err());
        let ended = ended.expect("the door let the client go").kind();
        assert!(
            !matches!(ended, io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut),
            "{ended:?}"
        );
        drop(client);
        running.stop();
    }

    #[test]
    fn past_its_limit_the_door_refuses_the_next_connection() {
        let mut door = Door::bind_to(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)), 1).unwrap();
        door.most = 1;
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, door.port()));
        let door = door.start().unwrap();
        // The first connection says nothing and holds the only place.
        let holder = Stream::connect(address).unwrap();
        let answer = ask(address, b"GET / HTTP/1.1\r\nHost: s\r\n\r\n");
        assert!(
            String::from_utf8_lossy(&answer).starts_with("HTTP/1.1 503 "),
            "{answer:?}"
        );
        drop(holder);
        door.stop();
    }
}
