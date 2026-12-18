#![cfg(target_os = "linux")]

use std::{fs, process::Command};

#[test]
fn agent_commands_cannot_read_or_acknowledge_local_recovery_material() {
    let dir = tempfile::tempdir().unwrap();
    let release = dir.path().join("usr/lib/intentic-os");
    let store = dir.path().join("var/lib/intentic-os-recovery");
    fs::create_dir_all(&release).unwrap();
    fs::create_dir_all(&store).unwrap();
    fs::write(release.join("release.json"), r#"{"name":"Intentic OS","edition":"server","version":"1.0.0","channel":"stable","repository":"ghcr.io/intentic/os"}"#).unwrap();
    let key = store.join("disk-recovery-key.json");
    let body = r#"{"keys":[{"key":"sample-recovery"}]}"#;
    fs::write(&key, body).unwrap();
    fs::write(
        store.join("boot-menu.json"),
        r#"{"user":"root","password":"sample-grub"}"#,
    )
    .unwrap();
    let run = |agent: bool, args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_ic"))
            .env("INTENTIC_OS_ROOT", dir.path())
            .env("INTENTIC_AGENT_COMMAND", if agent { "1" } else { "0" })
            .args(["os", "recovery"])
            .args(args)
            .output()
            .unwrap()
    };
    for args in [&["show"][..], &["show", "--json"], &["acknowledge"]] {
        let out = run(true, args);
        assert!(!out.status.success());
        let logs = String::from_utf8([out.stdout, out.stderr].concat()).unwrap();
        assert!(logs.contains("only to the owner"), "{logs}");
        assert!(!logs.contains("sample-"));
        assert_eq!(fs::read_to_string(&key).unwrap(), body);
        assert!(!store.join("acknowledged").exists());
    }
    let out = run(false, &["show", "--json"]);
    assert!(out.status.success());
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(json["recoveryKeys"][0]["key"], "sample-recovery");
    assert_eq!(json["bootMenu"]["password"], "sample-grub");
    assert!(run(false, &["acknowledge"]).status.success());
    assert!(!key.exists());
    assert!(store.join("acknowledged").is_file());
    assert!(store.join("boot-menu.json").is_file());
}
