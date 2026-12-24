//! What the edge's suites stand up around it, all over real sockets: a platform key that mints grants, a sandbox that
//! dials the tunnel door and answers down it, a platform that answers the reachability question, and a browser.

#![allow(dead_code)]

use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use bytes::Bytes;
use http::header::{self, HeaderMap, HeaderValue};
use http::{Method, Request, Response, StatusCode};
use http_body_util::{BodyExt, Empty, Full};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use intentic_ingress::body::{self, Body};
use intentic_ingress::edge::{Edge, EdgeOptions};
use intentic_ingress::grant::GrantKey;
use intentic_ingress::registry::Registry;
use intentic_ingress::revocation::Revocation;
use intentic_ingress::serve::{self, Listening};
use intentic_ingress::wakes::Wakes;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tunnel::{BULK_HEADER, BulkRoutes, Close, Ended, GRANT_HEADER, LANE_HEADER, Lane, Liveness};

pub const SANDBOX_ID: &str = "abcdef012345";
pub const OTHER_ID: &str = "0123456789ab";
pub const ZONE: &str = "sbx.example.test";

pub fn daemon_host(id: &str) -> String {
    format!("sandbox-{id}.{ZONE}")
}

/// A platform key pair: the edge is given the public half, the suite mints grants with the private one.
pub struct Keys {
    pair: Ed25519KeyPair,
    pub public_pem: String,
}

impl Default for Keys {
    fn default() -> Self {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let mut spki = vec![
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        ];
        spki.extend_from_slice(pair.public_key().as_ref());
        let public_pem = format!(
            "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
            STANDARD.encode(spki)
        );
        Self { pair, public_pem }
    }
}

impl Keys {
    pub fn grant(&self, id: &str) -> String {
        let payload = format!(r#"{{"sub":"{id}","iat":1700000000}}"#);
        let signature = self.pair.sign(payload.as_bytes());
        format!(
            "ig1.{}.{}",
            URL_SAFE_NO_PAD.encode(payload),
            URL_SAFE_NO_PAD.encode(signature.as_ref())
        )
    }

    pub fn key(&self) -> GrantKey {
        GrantKey::from_pem(&self.public_pem).unwrap()
    }
}

/// One machine's options with nothing around it: no platform, no cluster.
pub fn lone(keys: &Keys) -> EdgeOptions {
    EdgeOptions {
        key: keys.key(),
        revocation: Revocation::new(""),
        registry: Arc::new(Registry::new()),
        cluster: None,
        peers: None,
        instance: "solo".into(),
        build: String::new(),
        transports: Vec::new(),
        wakes: Wakes::new("", ""),
        own_domains: Arc::default(),
    }
}

pub struct Running {
    pub edge: Arc<Edge>,
    pub port: u16,
    pub listening: Listening,
}

pub async fn start(options: EdgeOptions) -> Running {
    let edge = Edge::new(options);
    let serving = edge.clone();
    let listening = serve::listen("127.0.0.1:0", move |request, remote| {
        serving.clone().handle(request.map(body::incoming), remote)
    })
    .await
    .unwrap();
    Running {
        edge,
        port: listening.address.port(),
        listening,
    }
}

pub struct Door {
    pub running: Running,
    pub quic: SocketAddr,
    pub trust: rustls::pki_types::CertificateDer<'static>,
}

// An edge with both doors: the WebSocket one and the QUIC one, on a certificate for the zone, declaring the second.
pub async fn door(keys: &Keys) -> Door {
    let running = start(EdgeOptions {
        transports: tunnel::Transport::ALL.to_vec(),
        ..lone(keys)
    })
    .await;
    let issued =
        rcgen::generate_simple_self_signed(vec![format!("*.{ZONE}"), ZONE.to_owned()]).unwrap();
    let slot = Arc::new(intentic_ingress::tls::CertificateSlot::default());
    slot.replace(&issued.cert.pem(), &issued.signing_key.serialize_pem())
        .unwrap();
    let endpoint = intentic_ingress::quic::endpoint("127.0.0.1:0".parse().unwrap(), slot).unwrap();
    let address = endpoint.local_addr().unwrap();
    tokio::spawn(intentic_ingress::quic::accept(
        endpoint,
        running.edge.clone(),
    ));
    Door {
        running,
        quic: address,
        trust: issued.cert.der().clone(),
    }
}

/// Polls until `condition` holds, or fails naming what it waited for rather than hanging.
pub async fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
    for _ in 0..300 {
        if condition() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

/// What the fake sandbox's daemon answers a plain request with.
pub type Answering = Arc<dyn Fn(&Request<Incoming>) -> Response<Body> + Send + Sync>;

/// Answers `served <host><path>`, the Host the request was made to proving it survived every hop.
pub fn serving(name: &'static str) -> Answering {
    Arc::new(move |request| {
        let host = request
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
            .or_else(|| {
                request
                    .uri()
                    .authority()
                    .map(|authority| authority.to_string())
            })
            .unwrap_or_default();
        let path = request
            .uri()
            .path_and_query()
            .map_or("/", |path| path.as_str());
        Response::new(body::full(format!("{name} {host}{path}")))
    })
}

/// A sandbox holding one tunnel: its daemon answers every stream as HTTP/1.1 (every h2 stream, on a legacy session), and
/// an upgrade to a host starting `nobody` is declined, any other answered 101 and echoed.
pub struct Sandbox {
    closing: watch::Sender<Option<Close>>,
    pub ended: JoinHandle<Ended>,
    pub seen: Arc<Mutex<Vec<HeaderMap>>>,
}

impl Sandbox {
    pub fn close(&self) {
        self.closing.send_replace(Some(Close::AWAY));
    }

    pub fn last_seen(&self) -> HeaderMap {
        self.seen
            .lock()
            .unwrap()
            .last()
            .cloned()
            .unwrap_or_default()
    }
}

// Upgrades are answered here whichever carrier brought them: a declined one with a 502, an accepted one echoed.
fn daemon(
    answering: Answering,
    seen: Arc<Mutex<Vec<HeaderMap>>>,
    mut request: Request<Incoming>,
) -> Response<Body> {
    seen.lock().unwrap().push(request.headers().clone());
    if request.headers().get(header::UPGRADE).is_none() {
        return answering(&request);
    }
    let declined = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|host| host.starts_with("nobody"));
    if declined {
        let mut refused = Response::new(body::full("nope"));
        *refused.status_mut() = StatusCode::BAD_GATEWAY;
        return refused;
    }
    let upgrading = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        let mut stream = TokioIo::new(upgrading.await.unwrap());
        let mut buffer = [0_u8; 4096];
        while let Ok(read) = stream.read(&mut buffer).await {
            if read == 0 || stream.write_all(&buffer[..read]).await.is_err() {
                return;
            }
        }
    });
    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(header::CONNECTION, "Upgrade")
        .header(header::UPGRADE, "echo")
        .body(body::empty())
        .unwrap()
}

// Opens a tunnel's WebSocket at `path`; `Err` carries the status of a refused upgrade.
async fn open(
    port: u16,
    path: &str,
    grant: &str,
    headers: &[(&'static str, String)],
) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>, u16> {
    let mut request = format!("ws://127.0.0.1:{port}{path}")
        .into_client_request()
        .unwrap();
    if !grant.is_empty() {
        request
            .headers_mut()
            .insert(GRANT_HEADER, HeaderValue::from_str(grant).unwrap());
    }
    for (name, value) in headers {
        request
            .headers_mut()
            .insert(*name, HeaderValue::from_str(value).unwrap());
    }
    match tokio_tungstenite::connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            Err(response.status().as_u16())
        }
        Err(error) => panic!("the dial failed: {error}"),
    }
}

/// Dials the tunnel door as today's netd does (`/tunnel/v2`), its interactive socket announcing no transfers: a
/// WebSocket carrying yamux, each stream the edge opens served as one HTTP/1.1 connection. `Err` carries the status of a
/// refused upgrade.
pub async fn dial(port: u16, grant: &str, answering: Answering) -> Result<Sandbox, u16> {
    dial_lane(port, grant, Lane::Interactive, &[], answering).await
}

/// Dials one of a netd's two `/tunnel/v2` sockets, announcing `bulk` as its daemon's transfer routes.
pub async fn dial_lane(
    port: u16,
    grant: &str,
    lane: Lane,
    bulk: &[&str],
    answering: Answering,
) -> Result<Sandbox, u16> {
    dial_with(port, grant, lane, bulk, None, answering).await
}

/// Dials the interactive socket as a netd of instance `instance` running on `host` (2026-10-05).
pub async fn dial_as(
    port: u16,
    grant: &str,
    instance: &str,
    host: &str,
    answering: Answering,
) -> Result<Sandbox, u16> {
    dial_with(
        port,
        grant,
        Lane::Interactive,
        &[],
        Some((instance, host)),
        answering,
    )
    .await
}

async fn dial_with(
    port: u16,
    grant: &str,
    lane: Lane,
    bulk: &[&str],
    identity: Option<(&str, &str)>,
    answering: Answering,
) -> Result<Sandbox, u16> {
    let announced: Vec<String> = bulk.iter().map(|route| (*route).to_owned()).collect();
    let mut headers = vec![
        (LANE_HEADER, lane.name().to_owned()),
        (BULK_HEADER, BulkRoutes::announce(&announced)),
    ];
    if let Some((instance, host)) = identity {
        headers.push((tunnel::INSTANCE_HEADER, instance.to_owned()));
        headers.push((tunnel::HOST_HEADER, host.to_owned()));
    }
    let socket = open(port, tunnel::TUNNEL_PATH, grant, &headers).await?;
    let (closing, closed) = watch::channel(None);
    let (session_side, mut pumping) = tunnel::pump(socket, Liveness::Pings, closed);
    let (mut streams, driving) = tunnel::mux::server(session_side);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seeing = seen.clone();
    let serving = tokio::spawn(async move {
        while let Some(stream) = streams.recv().await {
            let answering = answering.clone();
            let seen = seeing.clone();
            let service = service_fn(move |request: Request<Incoming>| {
                let answered = daemon(answering.clone(), seen.clone(), request);
                async move { Ok::<_, Infallible>(answered) }
            });
            tokio::spawn(
                hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .with_upgrades(),
            );
        }
    });
    let ended = tokio::spawn(async move {
        let ended = pumping.ended().await;
        serving.abort();
        driving.abort();
        ended
    });
    Ok(Sandbox {
        closing,
        ended,
        seen,
    })
}

/// Dials the legacy door as a netd that predates `/tunnel/v2` does: `/tunnel/v1` on the lane named, an h2 session on
/// it, and an upgrade carried as a CONNECT whose h1 head rides under `x-ingress-*`.
pub async fn dial_legacy(
    port: u16,
    grant: &str,
    lane: Option<&str>,
    answering: Answering,
) -> Result<Sandbox, u16> {
    let headers: Vec<(&'static str, String)> = lane
        .map(|lane| (LANE_HEADER, lane.to_owned()))
        .into_iter()
        .collect();
    let socket = open(port, "/tunnel/v1", grant, &headers).await?;
    let (closing, closed) = watch::channel(None);
    let (session_side, mut pumping) = tunnel::pump(socket, Liveness::Pings, closed);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seeing = seen.clone();
    let service = service_fn(move |mut request: Request<Incoming>| {
        let answering = answering.clone();
        let seen = seeing.clone();
        async move {
            if request.method() != Method::CONNECT {
                seen.lock().unwrap().push(request.headers().clone());
                return Ok::<_, Infallible>(answering(&request));
            }
            let head = unwrap_envelope(request.headers());
            seen.lock().unwrap().push(head.clone());
            let declined = head
                .get(header::HOST)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|host| host.starts_with("nobody"));
            let upgrading = hyper::upgrade::on(&mut request);
            tokio::spawn(async move {
                let mut stream = TokioIo::new(upgrading.await.unwrap());
                if declined {
                    let _ = stream
                        .write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nnope")
                        .await;
                    let _ = stream.shutdown().await;
                    return;
                }
                if stream
                    .write_all(b"HTTP/1.1 101 Switching Protocols\r\nupgrade: echo\r\nconnection: Upgrade\r\n\r\n")
                    .await
                    .is_err()
                {
                    return;
                }
                let mut buffer = [0_u8; 4096];
                while let Ok(read) = stream.read(&mut buffer).await {
                    if read == 0 || stream.write_all(&buffer[..read]).await.is_err() {
                        return;
                    }
                }
            });
            Ok(Response::new(body::empty()))
        }
    });
    let serving = tokio::spawn(
        hyper::server::conn::http2::Builder::new(TokioExecutor::new())
            .serve_connection(TokioIo::new(session_side), service),
    );
    let ended = tokio::spawn(async move {
        let ended = pumping.ended().await;
        serving.abort();
        ended
    });
    Ok(Sandbox {
        closing,
        ended,
        seen,
    })
}

// The h1 head a legacy CONNECT's envelope carried: every `x-ingress-h-` header, unprefixed.
fn unwrap_envelope(envelope: &HeaderMap) -> HeaderMap {
    let mut head = HeaderMap::new();
    for (name, value) in envelope {
        if let Some(original) = name.as_str().strip_prefix("x-ingress-h-") {
            head.append(
                http::header::HeaderName::from_bytes(original.as_bytes()).unwrap(),
                value.clone(),
            );
        }
    }
    head
}

pub struct Answer {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: String,
}

pub async fn get(port: u16, host: &str, path: &str) -> Answer {
    send(port, Method::GET, host, path, &[], Bytes::new()).await
}

/// One request on a connection of its own, with the Host chosen, since Host is the only routing input.
pub async fn send(
    port: u16,
    method: Method,
    host: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Bytes,
) -> Answer {
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .unwrap();
    tokio::spawn(connection);
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, host);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = sender
        .send_request(request.body(Full::new(body)).unwrap())
        .await
        .unwrap();
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    Answer {
        status,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
    }
}

/// Opens an upgrade the way a browser does, on a connection of its own: answers the response head, and the socket to
/// speak on past it.
pub async fn upgrade(port: u16, host: &str, path: &str, protocol: &str) -> (String, TcpStream) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream
        .write_all(
            format!(
                "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: Upgrade\r\nUpgrade: {protocol}\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte).await.unwrap() == 0 {
            break;
        }
        head.push(byte[0]);
    }
    (String::from_utf8_lossy(&head).into_owned(), stream)
}

/// What the api answers `/api/reachability/<id>` for a sandbox it deleted (app.ts), the record the edge acts on.
pub const DELETION_RECORD: &str = r#"{"error":"deleted sandbox"}"#;

/// A platform answering `/api/reachability/<id>` from a table, `(status, body)` per id and the deletion record for the
/// rest, recording every question. `answer` changes an id's entry while it runs.
pub struct Platform {
    pub url: String,
    pub asked: Arc<Mutex<Vec<String>>>,
    answers: Arc<Mutex<HashMap<String, (u16, String)>>>,
    _listening: Listening,
}

impl Platform {
    pub fn answer(&self, id: &str, status: u16, body: &str) {
        self.answers
            .lock()
            .unwrap()
            .insert(id.to_owned(), (status, body.to_owned()));
    }
}

pub async fn platform(answers: HashMap<String, (u16, String)>) -> Platform {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let recording = asked.clone();
    let answers = Arc::new(Mutex::new(answers));
    let table = answers.clone();
    let listening = serve::listen("127.0.0.1:0", move |request, _| {
        let answers = table.clone();
        let asked = recording.clone();
        async move {
            let path = request.uri().path().to_owned();
            // Only the question counts: a port-watcher on the machine may probe any new listener.
            if path.starts_with("/api/reachability/") {
                asked.lock().unwrap().push(path.clone());
            }
            let id = path.rsplit('/').next().unwrap_or_default();
            let (status, answer) = answers
                .lock()
                .unwrap()
                .get(id)
                .cloned()
                .unwrap_or((404, DELETION_RECORD.to_owned()));
            let mut response = Response::new(body::full(answer));
            *response.status_mut() = StatusCode::from_u16(status).unwrap();
            response
        }
    })
    .await
    .unwrap();
    Platform {
        url: format!("http://127.0.0.1:{}", listening.address.port()),
        asked,
        answers,
        _listening: listening,
    }
}

pub fn empty_request(uri: &str) -> Request<Empty<Bytes>> {
    Request::get(uri).body(Empty::new()).unwrap()
}

/// A session over a pipe nothing answers, for a registry entry that is never asked anything; keep the pipe alive.
pub async fn idle_session() -> (intentic_ingress::session::Session, tokio::io::DuplexStream) {
    let (near, far) = tokio::io::duplex(1 << 16);
    let (opener, _driving) = tunnel::mux::client(near);
    (
        intentic_ingress::session::Session::mux(opener, BulkRoutes::default()),
        far,
    )
}
