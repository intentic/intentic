//! The core's one HTTP client and what it reads: JSON calls to the platform and to a sandbox's daemon, and the
//! daemon's server-sent event streams. Credentials go per request (a daemon's bearer token, the platform's session
//! cookie), never into a shared jar, so signing out of one sandbox cannot leak into another.

pub mod sse;

use futures_util::StreamExt;
use serde::Serialize;
use serde::de::DeserializeOwned;
use sse::{Frame, SseEvent, SseParser, orpc_frame};
use std::sync::{PoisonError, RwLock};
use std::time::Duration;

/// A daemon writes to a stream at least every five seconds (oRPC's keep-alive): this long with no bytes is a dead
/// connection, though nothing closed it. The web client gives a turn's stream the same thirty seconds.
pub const STREAM_IDLE: Duration = Duration::from_secs(30);

/// The most of an answer, or of one event of a stream, that is held in memory: far past anything a daemon sends.
const LARGEST: usize = 64 << 20;

#[derive(Debug, Clone, Copy)]
pub enum Auth<'a> {
    None,
    /// A daemon session token, or a proof `/system/session` exchanges for one.
    Bearer(&'a str),
    /// The platform's session cookie, `name=value`.
    Cookie(&'a str),
}

#[derive(Debug, thiserror::Error)]
pub enum HttpError {
    #[error("no connection: {0}")]
    Network(String),
    #[error("{status}: {body}")]
    Status { status: u16, body: String },
    #[error("an answer that does not read: {0}")]
    Decode(String),
    #[error("the stream went quiet")]
    Idle,
}

impl From<reqwest::Error> for HttpError {
    fn from(error: reqwest::Error) -> Self {
        HttpError::Network(error.to_string())
    }
}

pub struct Http {
    client: RwLock<reqwest::Client>,
    /// How long a stream may say nothing, and how long its server has to begin it.
    pub(crate) idle: Duration,
}

impl Default for Http {
    fn default() -> Self {
        Http::new()
    }
}

impl Http {
    pub fn new() -> Http {
        // reqwest is built without a provider of its own and takes the process's: aws-lc-rs, X25519MLKEM768 first.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        }
        Http {
            client: RwLock::new(client()),
            idle: STREAM_IDLE,
        }
    }

    /// Lets go of the connections kept for the next call. A phone that slept or changed networks holds connections that
    /// look alive and are not, and a call sent on one waits its whole time for nothing.
    pub fn forget(&self) {
        *self.client.write().unwrap_or_else(PoisonError::into_inner) = client();
    }

    fn request(
        &self,
        method: reqwest::Method,
        url: &str,
        auth: Auth,
        headers: &[(&str, &str)],
    ) -> reqwest::RequestBuilder {
        let mut builder = self
            .client
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .request(method, url);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        match auth {
            Auth::None => builder,
            Auth::Bearer(token) => builder.bearer_auth(token),
            Auth::Cookie(cookie) => builder.header(reqwest::header::COOKIE, cookie),
        }
    }

    /// Sends `body` as JSON (or nothing) and reads the answer as JSON, with its `Set-Cookie` headers.
    pub async fn json<O: DeserializeOwned>(
        &self,
        method: reqwest::Method,
        url: &str,
        auth: Auth<'_>,
        headers: &[(&str, &str)],
        body: Option<&impl Serialize>,
    ) -> Result<Answer<O>, HttpError> {
        let mut builder = self
            .request(method, url, auth, headers)
            .timeout(Duration::from_secs(30));
        if let Some(body) = body {
            builder = builder.json(body);
        }
        let response = builder.send().await?;
        let status = response.status();
        let cookies = set_cookies(&response);
        let bytes = body_of(response).await?;
        if !status.is_success() {
            return Err(refused(status, &bytes));
        }
        // An empty body reads as JSON null, for calls that answer nothing; `empty` says so, for a caller to whom null
        // is a statement (`Platform::me`).
        let empty = bytes.is_empty();
        let text = if empty { &b"null"[..] } else { &bytes[..] };
        let value =
            serde_json::from_slice(text).map_err(|error| HttpError::Decode(error.to_string()))?;
        Ok(Answer {
            value,
            cookies,
            empty,
        })
    }

    /// Reads a picture at a public address, with no credential: its bytes, refused past `most` bytes or when the answer
    /// says it is not an image.
    pub async fn picture(&self, url: &str, most: usize) -> Result<Vec<u8>, HttpError> {
        let response = self
            .request(reqwest::Method::GET, url, Auth::None, &[])
            .timeout(Duration::from_secs(20))
            .send()
            .await?;
        let status = response.status();
        if !status.is_success() {
            return Err(HttpError::Status {
                status: status.as_u16(),
                body: String::new(),
            });
        }
        let kind = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !kind.is_empty() && !kind.starts_with("image/") {
            return Err(HttpError::Decode(format!("not a picture: {kind}")));
        }
        if response
            .content_length()
            .is_some_and(|length| length > most as u64)
        {
            return Err(HttpError::Decode("a picture too large".into()));
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            bytes.extend_from_slice(&chunk?);
            if bytes.len() > most {
                return Err(HttpError::Decode("a picture too large".into()));
            }
        }
        Ok(bytes)
    }

    /// Posts `body` as raw bytes (a file into a workspace) and reads the answer as JSON. Given minutes rather than
    /// seconds, since a phone's upload of a photo or a recording is slow where a JSON call is not.
    pub async fn bytes<O: DeserializeOwned>(
        &self,
        url: &str,
        auth: Auth<'_>,
        body: Vec<u8>,
    ) -> Result<O, HttpError> {
        let response = self
            .request(reqwest::Method::POST, url, auth, &[])
            .timeout(Duration::from_secs(300))
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(body)
            .send()
            .await?;
        let status = response.status();
        let bytes = body_of(response).await?;
        if !status.is_success() {
            return Err(refused(status, &bytes));
        }
        let text = if bytes.is_empty() {
            &b"null"[..]
        } else {
            &bytes[..]
        };
        serde_json::from_slice(text).map_err(|error| HttpError::Decode(error.to_string()))
    }

    /// Opens an oRPC event iterator and hands each frame to `each` until the stream ends, goes quiet, or `each`
    /// returns false. A server that accepts the call and never begins to answer is a quiet stream too.
    pub async fn events<T: DeserializeOwned>(
        &self,
        method: reqwest::Method,
        url: &str,
        auth: Auth<'_>,
        body: Option<&impl Serialize>,
        mut each: impl FnMut(Result<Frame<T>, serde_json::Error>) -> bool,
    ) -> Result<(), HttpError> {
        let mut builder = self
            .request(method, url, auth, &[])
            .header(reqwest::header::ACCEPT, "text/event-stream");
        if let Some(body) = body {
            builder = builder.json(body);
        }
        let quiet = |_| HttpError::Idle;
        let response = tokio::time::timeout(self.idle, builder.send())
            .await
            .map_err(quiet)??;
        let status = response.status();
        if !status.is_success() {
            let body = tokio::time::timeout(self.idle, body_of(response))
                .await
                .map_err(quiet)?
                .unwrap_or_default();
            return Err(refused(status, &body));
        }
        let mut bytes = response.bytes_stream();
        let mut parser = SseParser::default();
        let mut events: Vec<SseEvent> = Vec::new();
        loop {
            let chunk = match tokio::time::timeout(self.idle, bytes.next()).await {
                Err(_) => return Err(HttpError::Idle),
                Ok(None) => {
                    parser.end(&mut events);
                    None
                }
                Ok(Some(chunk)) => Some(chunk?),
            };
            if let Some(chunk) = &chunk {
                parser.feed(chunk, &mut events);
            }
            for event in events.drain(..) {
                if let Some(frame) = orpc_frame::<T>(&event)
                    && !each(frame)
                {
                    return Ok(());
                }
            }
            if chunk.is_none() {
                return Ok(());
            }
            if parser.held() > LARGEST {
                return Err(HttpError::Decode("an event too large".into()));
            }
        }
    }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("IntenticAndroid/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .pool_idle_timeout(Duration::from_secs(90))
        .build()
        .unwrap_or_default()
}

/// The answer's body, refused past [`LARGEST`].
async fn body_of(response: reqwest::Response) -> Result<Vec<u8>, HttpError> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        body.extend_from_slice(&chunk?);
        if body.len() > LARGEST {
            return Err(HttpError::Decode("an answer too large".into()));
        }
    }
    Ok(body)
}

fn refused(status: reqwest::StatusCode, body: &[u8]) -> HttpError {
    HttpError::Status {
        status: status.as_u16(),
        body: String::from_utf8_lossy(body).into_owned(),
    }
}

/// A JSON answer and the cookies it set, `name=value` each.
#[derive(Debug)]
pub struct Answer<T> {
    pub value: T,
    pub cookies: Vec<String>,
    /// The body was empty, and `value` is what JSON null reads as.
    pub empty: bool,
}

/// Whether a refusal's body is the server's own JSON error: an object naming its case, as a non-empty string, under one
/// of `fields`. That is what tells a server refusing a credential from a page something in front of it answered (a
/// proxy's sign-in wall, a placeholder, an outage notice), which says nothing about the credential and must never end
/// a session or forget a token. Pure.
pub fn refusal_names(body: &str, fields: &[&str]) -> bool {
    let Ok(serde_json::Value::Object(refusal)) = serde_json::from_str::<serde_json::Value>(body)
    else {
        return false;
    };
    fields.iter().any(|field| {
        refusal
            .get(*field)
            .and_then(serde_json::Value::as_str)
            .is_some_and(|case| !case.is_empty())
    })
}

fn set_cookies(response: &reqwest::Response) -> Vec<String> {
    response
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .filter_map(|value| value.split(';').next())
        .map(|pair| pair.trim().to_owned())
        .filter(|pair| !pair.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Harvest-now-decrypt-later: the session cookie and daemon tokens this client carries must ride a key exchange a
    // future quantum computer cannot undo, so the hybrid group leads what it offers.
    #[test]
    fn the_client_offers_x25519mlkem768_first() {
        let _ = Http::new();
        let installed = rustls::crypto::CryptoProvider::get_default().unwrap();
        assert_eq!(
            installed.kx_groups[0].name(),
            rustls::NamedGroup::X25519MLKEM768
        );
    }

    #[test]
    fn only_a_servers_own_json_error_names_its_refusal() {
        let rpc =
            r#"{"defined":false,"code":"UNAUTHORIZED","status":401,"message":"Unauthorized"}"#;
        assert!(refusal_names(rpc, &["code"]));
        assert!(refusal_names(
            r#"{"error":"session expired"}"#,
            &["code", "error"]
        ));
        for page in [
            "",
            "Unauthorized",
            "<!DOCTYPE html><html><body>Sign in to continue</body></html>",
            "null",
            "{}",
            r#"{"code":""}"#,
            r#"{"code":401}"#,
            r#"["UNAUTHORIZED"]"#,
        ] {
            assert!(!refusal_names(page, &["code", "error"]), "{page}");
        }
        // A field the caller does not take is not its server's word.
        assert!(!refusal_names(r#"{"error":"Forbidden"}"#, &["code"]));
    }

    #[tokio::test]
    async fn a_picture_is_its_bytes_and_nothing_else_is() {
        use wiremock::matchers::path;
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let server = MockServer::start().await;
        let answer = |kind: &str, body: Vec<u8>| {
            ResponseTemplate::new(200)
                .insert_header("content-type", kind)
                .set_body_bytes(body)
        };
        Mock::given(path("/photo"))
            .respond_with(answer("image/jpeg", vec![0xFF, 0xD8, 0xFF]))
            .mount(&server)
            .await;
        Mock::given(path("/page"))
            .respond_with(answer("text/html", b"<html>".to_vec()))
            .mount(&server)
            .await;
        Mock::given(path("/large"))
            .respond_with(answer("image/png", vec![0; 64]))
            .mount(&server)
            .await;
        Mock::given(path("/gone"))
            .respond_with(ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let http = Http::new();
        let at = |route: &str| format!("{}{route}", server.uri());
        assert_eq!(
            http.picture(&at("/photo"), 32).await.unwrap(),
            vec![0xFF, 0xD8, 0xFF]
        );
        assert!(http.picture(&at("/page"), 32).await.is_err());
        assert!(http.picture(&at("/large"), 32).await.is_err());
        assert!(http.picture(&at("/gone"), 32).await.is_err());
    }

    /// A server that answers each connection with `head`, then what `more` writes, and leaves it open.
    fn server(
        head: &'static str,
        more: impl Fn(&mut std::net::TcpStream) + Send + 'static,
    ) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let mut open = Vec::new();
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let _ = stream.read(&mut [0; 4096]);
                let _ = stream.write_all(head.as_bytes());
                more(&mut stream);
                open.push(stream);
            }
        });
        format!("http://{address}")
    }

    async fn streamed(http: &Http, url: &str) -> Result<(), HttpError> {
        let streamed = http.events::<serde_json::Value>(
            reqwest::Method::GET,
            url,
            Auth::None,
            None::<&()>,
            |_| true,
        );
        tokio::time::timeout(Duration::from_secs(20), streamed)
            .await
            .expect("the stream ends by itself")
    }

    #[tokio::test]
    async fn a_stream_that_never_begins_is_a_quiet_one() {
        let mut http = Http::new();
        http.idle = Duration::from_millis(300);
        let url = server("", |_| {});
        assert!(matches!(streamed(&http, &url).await, Err(HttpError::Idle)));
        let url = server("HTTP/1.1 503 Busy\r\ncontent-length: 9\r\n\r\n", |_| {});
        assert!(matches!(streamed(&http, &url).await, Err(HttpError::Idle)));
    }

    #[tokio::test]
    async fn an_answer_or_an_event_without_an_end_is_refused() {
        use std::io::Write;
        fn endless(stream: &mut std::net::TcpStream) {
            let _ = stream.write_all(b"data: \"");
            let part = vec![b'a'; 1 << 20];
            for _ in 0..80 {
                if stream.write_all(&part).is_err() {
                    return;
                }
            }
        }
        const HEAD: &str = "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n";
        let http = Http::new();
        assert!(matches!(
            streamed(&http, &server(HEAD, endless)).await,
            Err(HttpError::Decode(_))
        ));
        let url = server(HEAD, endless);
        let answer = http
            .json::<serde_json::Value>(reqwest::Method::GET, &url, Auth::None, &[], None::<&()>)
            .await;
        assert!(
            matches!(&answer, Err(HttpError::Decode(why)) if why.contains("too large")),
            "{answer:?}"
        );
    }

    #[tokio::test]
    async fn a_call_after_forget_goes_out_on_a_connection_of_its_own() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicU32, Ordering};
        let taken = Arc::new(AtomicU32::new(0));
        let count = taken.clone();
        // Answers the first call of a connection, and is deaf to the rest.
        let url = server(
            "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}",
            move |_| {
                count.fetch_add(1, Ordering::SeqCst);
            },
        );
        let http = Http::new();
        for calls in 1..=2 {
            let answer = http.json::<serde_json::Value>(
                reqwest::Method::GET,
                &url,
                Auth::None,
                &[],
                None::<&()>,
            );
            tokio::time::timeout(Duration::from_secs(10), answer)
                .await
                .expect("answered")
                .unwrap();
            assert_eq!(taken.load(Ordering::SeqCst), calls);
            http.forget();
        }
    }
}
