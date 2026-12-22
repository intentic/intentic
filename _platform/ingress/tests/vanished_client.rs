//! A browser that went away without a word (a laptop asleep, a phone on another network): its connection ends here too,
//! rather than holding one of the machine's for as long as the edge runs.

mod support;

use std::net::SocketAddr;
use std::time::Duration;

use bytes::Bytes;
use http::{Request, Response};
use http_body_util::Empty;
use hyper_util::rt::{TokioExecutor, TokioIo};
use intentic_ingress::body;
use intentic_ingress::serve;
use tokio::io::DuplexStream;
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

fn served(stream: DuplexStream) -> JoinHandle<()> {
    let browser: SocketAddr = "192.0.2.1:443".parse().unwrap();
    tokio::spawn(serve::serve(stream, browser, |_, _| async {
        Response::new(body::full("here"))
    }))
}

// A browser's h2 connection to `edge` that made one request and stays open past it. Once `leaves` resolves nothing more
// crosses either way, with both ends still open: what the edge sees of a client that vanished.
async fn browser(mut edge: DuplexStream, leaves: oneshot::Receiver<()>) {
    let (near, mut wire) = tokio::io::duplex(1 << 16);
    tokio::spawn(async move {
        tokio::select! {
            _ = tokio::io::copy_bidirectional(&mut wire, &mut edge) => {}
            Ok(()) = leaves => std::future::pending().await,
        }
    });
    let (mut sender, connection) =
        hyper::client::conn::http2::handshake(TokioExecutor::new(), TokioIo::new(near))
            .await
            .unwrap();
    tokio::spawn(connection);
    let answer = sender
        .send_request(
            Request::builder()
                .uri("https://sandbox-abcdef012345.sbx.example.test/")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(answer.status().is_success());
    tokio::spawn(async move {
        let _sender = sender;
        std::future::pending::<()>().await;
    });
}

#[tokio::test(start_paused = true)]
async fn an_h2_connection_ends_minutes_after_its_browser_vanished() {
    let (near, far) = tokio::io::duplex(1 << 16);
    let serving = served(far);
    let (leave, leaves) = oneshot::channel();
    browser(near, leaves).await;
    leave.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5 * 60), serving)
        .await
        .expect("the edge still holds a connection nobody answers on")
        .unwrap();
}

#[tokio::test(start_paused = true)]
async fn an_h2_connection_nobody_uses_stays_while_its_browser_answers() {
    let (near, far) = tokio::io::duplex(1 << 16);
    let mut serving = served(far);
    let (_stays, leaves) = oneshot::channel();
    browser(near, leaves).await;
    assert!(
        tokio::time::timeout(Duration::from_secs(60 * 60), &mut serving)
            .await
            .is_err(),
        "the edge dropped a connection whose browser is there"
    );
}

// What the kernel says of the edge's end of an idle connection: `02:` in the timer column is a keepalive armed.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn the_kernel_asks_after_the_far_end_of_an_idle_connection() {
    let keys = support::Keys::default();
    let running = support::start(support::lone(&keys)).await;
    let browser = TcpStream::connect(("127.0.0.1", running.port))
        .await
        .unwrap();
    let local = format!(":{:04X}", running.port);
    let remote = format!(":{:04X}", browser.local_addr().unwrap().port());
    let mut armed = false;
    for _ in 0..100 {
        let table = std::fs::read_to_string("/proc/self/net/tcp").unwrap();
        armed = table.lines().any(|line| {
            let fields: Vec<&str> = line.split_ascii_whitespace().collect();
            fields.len() > 5
                && fields[1].ends_with(&local)
                && fields[2].ends_with(&remote)
                && fields[5].starts_with("02:")
        });
        if armed {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(armed, "no keepalive on the edge's end of a connection");
    running.listening.stop().await;
}
