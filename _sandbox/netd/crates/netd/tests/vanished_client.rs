//! A browser on the sandbox's own ports that went away without a word: the kernel asks after it, so the connection, and
//! whatever dev server's socket it is spliced to, ends rather than staying for as long as netd runs.

#![cfg(target_os = "linux")]

mod support;

use std::sync::Arc;
use std::time::Duration;

use netd_wire::{Endpoint, FromNode, ListenConfig};
use support::{Harness, SANDBOX_ID, bound, free_port};
use tokio::net::TcpStream;

// What the kernel says of netd's end of the connection: `02:` in the timer column is a keepalive armed.
fn asked_after(local: u16, remote: u16) -> bool {
    let (local, remote) = (format!(":{local:04X}"), format!(":{remote:04X}"));
    std::fs::read_to_string("/proc/net/tcp")
        .unwrap()
        .lines()
        .any(|line| {
            let fields: Vec<&str> = line.split_ascii_whitespace().collect();
            fields.len() > 5
                && fields[1].ends_with(&local)
                && fields[2].ends_with(&remote)
                && fields[5].starts_with("02:")
        })
}

#[tokio::test]
async fn the_kernel_asks_after_the_far_end_of_every_connection_netd_accepted() {
    let route = Arc::new(|_: &str, _: bool| support::nothing_here());
    let harness = Harness::start("vanished-client", route).await;
    let ports = [free_port(), free_port(), free_port()];
    let endpoint = |port| Endpoint {
        host: "127.0.0.1".into(),
        port,
    };
    harness
        .send(&FromNode::Listen {
            config: ListenConfig {
                daemon: endpoint(ports[0]),
                preview: Some(endpoint(ports[1])),
                loopback: Some(endpoint(ports[2])),
                sandbox_id: Some(SANDBOX_ID.into()),
                own_domain: None,
                frame_ancestors: vec![],
                preview_probe_path: "/__intentic/preview-probe".into(),
                preview_guard: None,
            },
        })
        .await;
    harness.hello().await;
    for port in ports {
        bound(port).await;
        let idle = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let from = idle.local_addr().unwrap().port();
        tokio::time::timeout(Duration::from_secs(10), async {
            while !asked_after(port, from) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("nothing asks after the far end of a connection to {port}"));
    }
}
