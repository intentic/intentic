//! One netd per run directory: a second one started on a directory in use leaves the first one's sockets alone.

mod support;

use std::sync::Arc;
use std::time::Duration;

use support::Harness;
use tokio::net::UnixStream;
use tokio::process::Command;

#[tokio::test]
async fn a_second_netd_on_a_run_directory_in_use_ends_and_leaves_its_sockets() {
    let harness = Harness::start(
        "one-run-dir",
        Arc::new(|_: &str, _: bool| support::nothing_here()),
    )
    .await;
    let socket = harness.dir.join("netd.sock");
    let started = || {
        let mut command = Command::new(env!("CARGO_BIN_EXE_intentic-netd"));
        command
            .args(["--run-dir", harness.dir.to_str().unwrap()])
            .args(["--", "sleep", "3600"])
            .kill_on_drop(true);
        command
    };

    let second = tokio::time::timeout(Duration::from_secs(10), started().output())
        .await
        .expect("the second netd kept running on a directory another one serves")
        .unwrap();
    assert!(!second.status.success());
    let said = String::from_utf8_lossy(&second.stderr);
    assert!(said.contains("another intentic-netd"), "{said}");

    // The first one still answers where it did: its socket was neither removed nor bound over.
    UnixStream::connect(&socket)
        .await
        .expect("the first netd's control socket is gone");
    harness.hello().await;
}
