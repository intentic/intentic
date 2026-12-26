#![cfg(target_os = "linux")]

#[path = "common/base.rs"]
mod base;

use std::{fs, process::Command};

use serde_json::{json, Value};

#[test]
fn the_recovery_key_is_the_bases_and_no_agents_command_sees_it() {
    let dir = tempfile::tempdir().unwrap();
    let release = dir.path().join("usr/lib/intentic-os");
    fs::create_dir_all(&release).unwrap();
    fs::write(release.join("release.json"), r#"{"name":"Intentic OS","edition":"server","version":"1.0.0","channel":"stable","repository":"https://example.org/os"}"#).unwrap();
    base::answers(dir.path(), |request| match request.as_str() {
        Some("Status") => json!({"Status": {"guard": "tpm"}}),
        Some("RecoveryKey") => json!({"RecoveryKey": {"key": "sample-recovery"}}),
        _ => json!({"Refused": {"why": "nobody asks that here"}}),
    });
    let show = |agent: bool| {
        Command::new(env!("CARGO_BIN_EXE_ic"))
            .env("INTENTIC_OS_ROOT", dir.path())
            .env("INTENTIC_AGENT_COMMAND", if agent { "1" } else { "0" })
            .args(["os", "recovery", "show", "--json"])
            .output()
            .unwrap()
    };
    let out = show(true);
    assert!(!out.status.success());
    let logs = String::from_utf8([out.stdout, out.stderr].concat()).unwrap();
    assert!(logs.contains("only to the owner"), "{logs}");
    assert!(!logs.contains("sample-"), "{logs}");
    let out = show(false);
    assert!(out.status.success());
    let said: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        said,
        json!({"recoveryKeys": [{"volume": "intentic-data", "key": "sample-recovery"}]})
    );
}
