//! That a test of the whole program has the computer it was given, and no other.
#![cfg(unix)]

mod common;
use common::{Machine, Reply};

#[test]
fn a_run_sees_the_scripted_docker_and_its_own_home() {
    let machine = Machine::new();
    machine.docker.on(
        "ps -a --filter",
        Reply::Refused("Cannot connect to the Docker daemon at tcp://127.0.0.1:1".into()),
    );
    machine
        .docker
        .said("ps -a --filter name=intentic-sandbox-", "");
    let ran = machine.ic(&["sandbox", "list"]);
    assert_eq!(ran.code, 0, "{}", ran.said());
    assert!(!machine.docker.ran_with("ps").is_empty());
}

#[test]
fn a_saved_repository_that_does_not_read_is_said() {
    let machine = Machine::new();
    machine.docker.said("", "");
    machine.write("keys/backup-a.key", "0123");
    machine.write("backups/a/repo.json", "{\"repo\":");
    let mut kit = machine.command(&["sandbox", "backup-kit", "--out", "-", "--passphrase-stdin"]);
    kit.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = kit.spawn().unwrap();
    std::io::Write::write_all(
        &mut child.stdin.take().unwrap(),
        b"a passphrase of a test\n",
    )
    .unwrap();
    let ran = common::Ran::from(child.wait_with_output().unwrap());
    assert_eq!(ran.code, 0, "{}", ran.said());
    assert!(
        ran.stderr
            .contains("repo.json does not name a repository ic can use"),
        "{}",
        ran.said()
    );
}

#[test]
fn help_does_not_show_the_secrets_a_shell_holds() {
    let machine = Machine::new();
    for (args, name) in [
        (["sandbox", "connect", "--help"], "SETUP_CODE"),
        (["sandbox", "fix", "--help"], "FIX_CODE"),
        (["runner", "up", "--help"], "RUNNER_PAIR_TOKEN"),
    ] {
        let mut help = machine.command(&args);
        let ran = common::Ran::from(help.env(name, "s3cret").output().unwrap());
        assert_eq!(ran.code, 0, "{}", ran.said());
        assert!(ran.stdout.contains(name), "{}", ran.stdout);
        assert!(!ran.stdout.contains("s3cret"), "{}", ran.stdout);
    }
}
