//! What a terminal says it runs, on Windows with its own shells: PowerShell's from the processes it started, a distro's
//! from the distro. By hand where there is one: `cargo test -p intentic-terminals --test windows -- --ignored`.
#![cfg(windows)]

use std::time::{Duration, Instant};
use terminals::consoles;
use terminals::environments::Environment;
use terminals::session::Session;
use terminals::shell;

async fn until(what: &str, mut holds: impl FnMut() -> bool) {
    let started = Instant::now();
    while !holds() {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "not in time: {what}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn opened(environment: &Environment, name: &str) -> std::sync::Arc<Session> {
    let launch = shell::launch(environment, None, None, None).await.unwrap();
    Session::start(name.into(), environment.name(), launch, 80, 24, |_| {}).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_is_busy_while_a_program_runs_in_it_and_not_at_its_prompt() {
    let session = opened(&Environment::Native, "t-native").await;
    let seat = session.join(1, 80, 24, true, false);
    let front = || session.info.front.lock().unwrap().clone();
    tokio::time::sleep(Duration::from_secs(2)).await;
    until("at its prompt", || !session.busy()).await;
    seat.controls().input(b"ping -n 60 127.0.0.1\r".to_vec());
    until("ping is in front", || session.busy()).await;
    until("and is named", || {
        front().is_some_and(|name| name.eq_ignore_ascii_case("ping"))
    })
    .await;
    // Force quit: the program goes, the shell stays.
    seat.controls().kill();
    until("back at its prompt", || {
        !session.busy() && front().is_none()
    })
    .await;
    session.end("done");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a WSL distro, the first one listed"]
async fn a_distros_shell_is_busy_by_its_own_word() {
    let distro = terminals::environments::list()
        .await
        .into_iter()
        .find_map(|name| match Environment::parse(&name) {
            Some(Environment::Wsl(distro)) => Some(distro),
            _ => None,
        })
        .expect("no distro here");
    let name = format!("t-wsl-{}", std::process::id());
    let session = opened(&Environment::Wsl(distro.clone()), &name).await;
    let seat = session.join(1, 80, 24, true, false);
    tokio::time::sleep(Duration::from_secs(3)).await;
    let busy = || {
        let started = Instant::now();
        let busy =
            consoles::busy_in(&distro, Duration::from_secs(2)).map(|names| names.contains(&name));
        println!("{distro}: busy={busy:?} in {:?}", started.elapsed());
        busy
    };
    until("at its prompt", || busy() == Some(false)).await;
    seat.controls().input(b"sleep 60\r".to_vec());
    until("sleep is in front", || busy() == Some(true)).await;
    // Windows' own list says nothing of it.
    assert!(!session.busy());
    seat.controls().input(b"\x03".to_vec());
    until("back at its prompt", || busy() == Some(false)).await;
    session.end("done");
}
