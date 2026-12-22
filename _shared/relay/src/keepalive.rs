//! Finding out that a TCP peer is gone. A laptop that slept, a phone that changed networks or a machine that lost power
//! sends no FIN, and a socket with nothing to send never learns of it: a spliced WebSocket or an idle h2 connection to
//! one was kept, with its buffers, its task and the socket behind it, for as long as the process ran. TCP's own probe
//! asks instead, at the cost of one empty segment every `ASKED_AFTER` on a connection that carries nothing.

use std::io;
use std::time::Duration;

use socket2::{SockRef, TcpKeepalive};

/// How long a connection carries nothing before its peer is asked whether it is there.
pub const ASKED_AFTER: Duration = Duration::from_secs(120);

/// How long between asking again, while no answer comes.
pub const ASKED_AGAIN: Duration = Duration::from_secs(30);

/// How many go unanswered before the connection ends: five minutes in all, which a train tunnel or a short nap outlasts.
pub const UNANSWERED: u32 = 6;

/// Ends `socket` once its peer stops answering. On a listening socket it holds for every connection accepted from it,
/// which on Linux inherits these options.
pub fn end_when_gone<'s, S>(socket: &'s S) -> io::Result<()>
where
    SockRef<'s>: From<&'s S>,
{
    SockRef::from(socket).set_tcp_keepalive(
        &TcpKeepalive::new()
            .with_time(ASKED_AFTER)
            .with_interval(ASKED_AGAIN)
            .with_retries(UNANSWERED),
    )
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use tokio::net::{TcpListener, TcpStream};

    use super::*;

    #[tokio::test]
    async fn a_connection_accepted_from_a_watched_listener_is_watched_too() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let _before = TcpStream::connect(address).await.unwrap();
        let (unwatched, _) = listener.accept().await.unwrap();
        assert!(!SockRef::from(&unwatched).keepalive().unwrap());

        end_when_gone(&listener).unwrap();
        let _after = TcpStream::connect(address).await.unwrap();
        let (accepted, _) = listener.accept().await.unwrap();
        let accepted = SockRef::from(&accepted);
        assert!(accepted.keepalive().unwrap());
        assert_eq!(accepted.tcp_keepalive_time().unwrap(), ASKED_AFTER);
        assert_eq!(accepted.tcp_keepalive_interval().unwrap(), ASKED_AGAIN);
        assert_eq!(accepted.tcp_keepalive_retries().unwrap(), UNANSWERED);
    }
}
