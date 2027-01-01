//! SSH ON THIS PC: who may sign in to it from another computer, and who is in. Only the local System settings window has
//! these commands, and what they start is `ic os ssh`. Neither is what keeps an agent out: the system itself asks on a screen
//! of its own before anybody new may sign in, which no program sees or types into (`_hosts/os/base/ssh`).

use super::{change, intentic_os, off_thread, owned, scripts, Image, READ_LIMIT};
use serde::Deserialize;
use serde_json::Value;
use std::time::Duration;

/// Somebody has a minute to answer on the system's own screen, and ic waits half a minute longer.
const ANSWER_LIMIT: Duration = Duration::from_secs(100);
/// GitHub is asked over whatever network there is.
const GITHUB_LIMIT: Duration = Duration::from_secs(40);

#[derive(Debug, Deserialize)]
#[serde(tag = "verb", rename_all = "camelCase", deny_unknown_fields)]
pub enum Asked {
    Status,
    /// On, with these keys beside the ones from before.
    On {
        #[serde(default)]
        keys: Vec<String>,
    },
    Off,
    Add {
        keys: Vec<String>,
    },
    Remove {
        fingerprint: String,
    },
    From {
        home: bool,
    },
    End {
        id: String,
    },
    /// What a GitHub account has, to choose from.
    Keys {
        account: String,
    },
}

/// A public key's own line, or several. Half of a pair stays where it is: a private one pasted by mistake must not be seen in
/// the list of what runs, where each command line is.
fn is_public(key: &str) -> bool {
    key.len() <= 8192 && !key.contains('\0') && !key.contains("PRIVATE KEY")
}

fn args(asked: &Asked) -> Result<Vec<String>, String> {
    let with_keys = |verb: &str, keys: &[String]| {
        let mut args = owned(&["os", "ssh", verb]);
        for key in keys {
            if !is_public(key) {
                return Err("private".to_string());
            }
            args.push(format!("--key={key}"));
        }
        Ok(args)
    };
    let word = |text: &str, extra: &str| {
        (1..=64).contains(&text.len())
            && !text.starts_with('-')
            && text
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
    };
    let mut args = match asked {
        Asked::Status => owned(&["os", "ssh", "status"]),
        Asked::On { keys } => with_keys("on", keys)?,
        Asked::Off => owned(&["os", "ssh", "off"]),
        Asked::Add { keys } => with_keys("add", keys)?,
        Asked::Remove { fingerprint } if word(fingerprint, ":+/") => {
            owned(&["os", "ssh", "remove", fingerprint])
        }
        Asked::From { home } => {
            owned(&["os", "ssh", "from", if *home { "home" } else { "anywhere" }])
        }
        Asked::End { id } if word(id, "") => owned(&["os", "ssh", "end", id]),
        Asked::Keys { account } if word(account, "-") => owned(&["os", "ssh", "keys", account]),
        _ => return Err("account".into()),
    };
    args.push("--json".into());
    Ok(args)
}

fn limit(asked: &Asked) -> Duration {
    match asked {
        Asked::Status => READ_LIMIT,
        Asked::Keys { .. } => GITHUB_LIMIT,
        _ => ANSWER_LIMIT,
    }
}

fn run(image: &Image, asked: &Asked) -> Result<Value, String> {
    let ran = change(image, &args(asked)?, limit(asked))?;
    scripts::json_object_in(&ran.answer).ok_or_else(|| "ic said nothing of SSH".into())
}

#[tauri::command]
pub async fn os_ssh(asked: Asked) -> Result<Value, String> {
    intentic_os()?;
    off_thread(move |image| run(image, &asked)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(json: &str) -> Result<Vec<String>, String> {
        args(&serde_json::from_str(json).map_err(|e| e.to_string())?)
    }

    #[test]
    fn each_step_is_one_verb_and_nothing_pasted_becomes_a_flag() {
        assert_eq!(
            said(r#"{"verb":"status"}"#).unwrap(),
            ["os", "ssh", "status", "--json"]
        );
        assert_eq!(
            said(r#"{"verb":"on","keys":["--anywhere","ssh-ed25519 AAAA me"]}"#).unwrap(),
            [
                "os",
                "ssh",
                "on",
                "--key=--anywhere",
                "--key=ssh-ed25519 AAAA me",
                "--json"
            ]
        );
        assert_eq!(
            said(r#"{"verb":"from","home":false}"#).unwrap()[3],
            "anywhere"
        );
        assert_eq!(
            said(r#"{"verb":"remove","fingerprint":"SHA256:a/b+c"}"#).unwrap()[3],
            "SHA256:a/b+c"
        );
        for bad in [
            r#"{"verb":"keys","account":"--json"}"#,
            r#"{"verb":"keys","account":"a/b"}"#,
            r#"{"verb":"end","id":"../x"}"#,
            r#"{"verb":"remove","fingerprint":""}"#,
            r#"{"verb":"log"}"#,
        ] {
            assert!(said(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_private_key_never_reaches_a_command_line() {
        for verb in ["on", "add"] {
            let asked = serde_json::json!({ "verb": verb, "keys": ["-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA"] });
            assert_eq!(said(&asked.to_string()).unwrap_err(), "private");
        }
    }
}
