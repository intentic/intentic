use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use crate::docker;
use crate::sandbox::loopback;
use crate::sandbox::session::{self, HostSession};
use crate::sandbox::{container_of, resolve_slug};
use crate::ui;
use crate::util::{bail, Result};

/* `ic sandbox open [slug] [--print]` — the sandbox's own editor at `/editor/`, opened on this computer's browser.

The platform being down is exactly when this is needed, and a sandbox's loopback address cannot use the sign-ins the
platform's origin owns (Google's registered origins, passkeys bound to app.intentic.dev). The handoff URL carries the
owner session the machine itself mints (session.rs), base64url without padding as the editor's contract spells it. The
URL is a credential: it is printed once, with the warning, and never written to a log. */

#[derive(Serialize)]
struct Handoff<'a> {
    v: u8,
    session: HandoffSession<'a>,
    sandbox: HandoffSandbox<'a>,
}

#[derive(Serialize)]
struct HandoffSession<'a> {
    token: &'a str,
    #[serde(rename = "expiresAt")]
    expires_at: u64,
    email: &'a str,
}

#[derive(Serialize)]
struct HandoffSandbox<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    tier: &'static str,
}

fn known(value: Option<&str>) -> Option<&str> {
    value.filter(|value| !value.trim().is_empty())
}

fn handoff<'a>(
    session: &'a HostSession,
    platform_id: Option<&'a str>,
    name: Option<&'a str>,
) -> Handoff<'a> {
    Handoff {
        v: 1,
        session: HandoffSession {
            token: &session.token,
            expires_at: session.expires_at,
            email: &session.email,
        },
        sandbox: HandoffSandbox {
            id: known(platform_id),
            name: known(name),
            tier: "owner",
        },
    }
}

/// RFC 4648 §5 without padding: the alphabet a URL fragment carries without escaping.
fn base64url(bytes: &[u8]) -> String {
    crate::util::base64(bytes)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

fn payload(session: &HostSession, platform_id: Option<&str>, name: Option<&str>) -> Result<String> {
    let json = serde_json::to_vec(&handoff(session, platform_id, name))
        .map_err(|err| crate::util::Fail(err.to_string()))?;
    Ok(base64url(&json))
}

fn url(port: u16, payload: &str) -> String {
    format!("http://127.0.0.1:{port}/editor/#handoff={payload}")
}

pub(super) fn inspected(container: &str) -> Option<Value> {
    docker::container_read(container, "{{json .}}")
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str(text.trim()).ok())
}

/// The platform id and owner's name as `ic sandbox list --json` derives them (`loopback::volume_facts`), with the
/// session's own platform id as the fallback for a volume read that could not answer.
fn facts(container: &str, inspected: Option<&Value>) -> loopback::VolumeFacts {
    let inspected_map: HashMap<String, Value> = inspected
        .map(|inspected| {
            [(container.to_string(), inspected.clone())]
                .into_iter()
                .collect()
        })
        .unwrap_or_default();
    loopback::volume_facts(&[container.to_string()], &inspected_map)
        .remove(container)
        .unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn open_url(url: &str) -> Result<()> {
    let status = std::process::Command::new("rundll32")
        .arg("url.dll,FileProtocolHandler")
        .arg(url)
        .status()?;
    if status.success() {
        Ok(())
    } else {
        bail!("Windows' URL opener exited with {status}")
    }
}

#[cfg(target_os = "macos")]
fn open_url(url: &str) -> Result<()> {
    let status = std::process::Command::new("open").arg(url).status()?;
    if status.success() {
        Ok(())
    } else {
        bail!("macOS' opener exited with {status}")
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_url(url: &str) -> Result<()> {
    let status = std::process::Command::new("xdg-open").arg(url).status()?;
    if status.success() {
        Ok(())
    } else {
        bail!("xdg-open exited with {status}")
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", unix)))]
fn open_url(_url: &str) -> Result<()> {
    bail!("this platform has no browser opener ic knows")
}

pub(super) fn no_port(slug: &str) -> Result<()> {
    bail!(
        "{}",
        ui::explain(
            &format!("{slug} has no loopback port for the editor to answer on."),
            Some("It does not publish its local listener."),
            Some(&format!("ic sandbox doctor {slug}")),
        )
    )
}

pub fn run(slug: Option<String>, print: bool) -> Result<()> {
    docker::require_daemon()?;
    let slug = resolve_slug(slug, "ic sandbox open")?;
    let container = container_of(&slug);
    let inspection = inspected(&container);
    if let Some(inspection) = inspection.as_ref() {
        if inspection["State"]["Running"] == true && loopback::addressing(inspection).1.is_none() {
            return no_port(&slug);
        }
    }
    let session = session::mint(&slug)?;
    let Some(port) = session.local_port else {
        return no_port(&slug);
    };
    let found = facts(&container, inspection.as_ref());
    let handoff = payload(
        &session,
        found
            .platform_id
            .as_deref()
            .or(session.platform_id.as_deref()),
        found.display_name.as_deref(),
    )?;
    let url = url(port, &handoff);
    if print {
        // allow(terminal-output): --print is the link alone on stdout, for a script or a browser ic does not open.
        println!("{url}");
        return Ok(());
    }
    match open_url(&url) {
        Ok(()) => ui::done(&format!("Opened {slug}'s own editor in your browser.")),
        Err(err) => {
            ui::warn(&format!(
                "The link could not be opened in a browser ({}). Open it yourself; it signs in as the owner until the session expires, so do not share it.",
                err.0
            ));
            // allow(terminal-output): the link itself, to paste into a browser on this computer when ic could not open one.
            println!("{url}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> HostSession {
        HostSession {
            slug: "work".to_string(),
            sandbox_id: Some("3c469e9d6c58".to_string()),
            platform_id: Some("cm1".to_string()),
            local_port: Some(30238),
            email: "o@x.dev".to_string(),
            token: "t".to_string(),
            expires_at: 5,
        }
    }

    #[test]
    fn base64url_is_the_url_alphabet_without_padding() {
        assert_eq!(base64url(&[0xfb, 0xff, 0xbf]), "-_-_");
        assert_eq!(base64url(&[0xfb]), "-w");
        assert_eq!(base64url(b"hello"), "aGVsbG8");
    }

    #[test]
    fn the_payload_is_base64url_of_the_contract_json() {
        assert_eq!(
            payload(&session(), Some("cm1"), Some("Work")).unwrap(),
            "eyJ2IjoxLCJzZXNzaW9uIjp7InRva2VuIjoidCIsImV4cGlyZXNBdCI6NSwiZW1haWwiOiJvQHguZGV2In0sInNhbmRib3giOnsiaWQiOiJjbTEiLCJuYW1lIjoiV29yayIsInRpZXIiOiJvd25lciJ9fQ"
        );
    }

    #[test]
    fn unknown_platform_id_and_name_are_omitted() {
        let session = session();
        let handoff = handoff(&session, None, None);
        let json = serde_json::to_value(&handoff).unwrap();
        assert_eq!(json["v"], 1);
        assert_eq!(json["session"]["token"], "t");
        assert_eq!(json["session"]["expiresAt"], 5);
        assert_eq!(json["session"]["email"], "o@x.dev");
        assert_eq!(json["sandbox"], serde_json::json!({ "tier": "owner" }));
        assert_eq!(
            payload(&session, Some(" "), Some("\t")).unwrap(),
            payload(&session, None, None).unwrap()
        );
    }

    #[test]
    fn the_url_is_the_sandboxs_editor_with_the_payload_in_its_fragment() {
        assert_eq!(
            url(30238, "abc-_"),
            "http://127.0.0.1:30238/editor/#handoff=abc-_"
        );
    }
}
