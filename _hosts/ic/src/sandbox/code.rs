use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::docker;
use crate::sandbox::interrupt;
use crate::sandbox::lan_addresses::lan_ipv4s;
use crate::sandbox::lan_door::{self, Door};
use crate::sandbox::loopback;
use crate::sandbox::{container_of, open, resolve_slug, session};
use crate::ui;
use crate::util::{bail, visible, Fail, Result};

/* `ic sandbox code [slug] [--lan] [--for MINUTES] [--json]` — a one-time sign-in code for the sandbox's own editor page, and
for a sandbox on another computer of the person's, a door to it on this network.

Google's sign-in and passkeys belong to the platform's origin (open.rs says why), so with the platform down a laptop's
browser cannot sign in to a sandbox its owner runs on a home server. The sandbox serves its own copy of the editor at
`/editor/` (on its public address and on its loopback port), where a code typed in signs the browser in. The code is made
by the sandbox for its owner, and only on the word of the machine that runs it: this computer mints a host session
(session.rs) and asks the daemon's loopback port for the code with it, the way `ic sandbox attention` asks its counts.

With `--lan` this computer also opens a door (lan_door.rs) on its network for as long as the command runs, for the case the
internet's way in is down too: a device on the same Wi-Fi opens `http://<this computer>:<port>/editor/`. The door says
whose requests they are (a header the daemon takes as "not local"), so reaching the sandbox through it gives the powers of
a stranger on the network, not of this machine.

The code is a credential for ten minutes: it goes to this terminal (or the one JSON line) and nowhere else, never a log. */

/// The daemon's route for it (system/session/codes), authorised by the host session.
const ROUTE: &str = "/system/session/codes";
const ASK_LIMIT: Duration = Duration::from_secs(15);
const CONNECT_LIMIT: Duration = Duration::from_secs(3);
const LARGEST_ANSWER: u64 = 64 * 1024;

/// How long a code lives, as the daemon makes it (for the sentence that tells a person; the daemon enforces it).
const CODE_MINUTES: u64 = 10;

/// What the daemon answered: the code, when it stops working (ms since the epoch) and whose sandbox it signs in to.
#[derive(Clone, PartialEq)]
struct SignInCode {
    code: String,
    expires_at: u64,
    email: String,
}

impl std::fmt::Debug for SignInCode {
    // A code is a credential for as long as it lives: whatever prints this value never prints it.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SignInCode")
            .field("code", &"…")
            .field("expires_at", &self.expires_at)
            .field("email", &self.email)
            .finish()
    }
}

/// The code out of the daemon's answer; None for an answer that is not one (no code, a code with anything in it but the
/// letters, digits and dash a code is made of, no end). Pure.
fn parsed(body: &Value) -> Option<SignInCode> {
    let code = body["code"].as_str()?;
    let plain = !code.is_empty()
        && code.len() <= 32
        && code
            .chars()
            .all(|letter| letter.is_ascii_alphanumeric() || letter == '-');
    plain.then_some(())?;
    Some(SignInCode {
        code: code.to_string(),
        expires_at: body["expiresAt"].as_u64()?,
        email: visible(body["email"].as_str().unwrap_or_default()),
    })
}

/// A sentence of the daemon's own out of an error answer: its `error` field, one line, short. Pure.
fn error_of(body: &str) -> Option<String> {
    let body: Value = serde_json::from_str(body).ok()?;
    let said = visible(body["error"].as_str()?.lines().next()?.trim())
        .chars()
        .take(200)
        .collect::<String>();
    (!said.is_empty()).then_some(said)
}

/// What the daemon's status and body come to: the code, or the sentence that says what to do. Pure.
fn code_from(slug: &str, status: u16, body: &str) -> Result<SignInCode> {
    let doctor = format!("ic sandbox doctor {slug}");
    match status {
        200..=299 => serde_json::from_str::<Value>(body)
            .ok()
            .as_ref()
            .and_then(parsed)
            .ok_or_else(|| {
                Fail(ui::explain(
                    &format!("{slug} answered, but not with a sign-in code."),
                    None,
                    Some(&doctor),
                ))
            }),
        404 => bail!(
            "{}",
            ui::explain(
                &format!("{slug} cannot make a sign-in code yet."),
                Some("It runs a version from before sign-in codes."),
                Some(&format!("ic sandbox update {slug}")),
            )
        ),
        401 | 403 => bail!(
            "{}",
            ui::explain(
                &format!("{slug} refused this computer's host session."),
                error_of(body).as_deref(),
                Some(&doctor),
            )
        ),
        _ => bail!(
            "{}",
            ui::explain(
                &format!("{slug} did not make a sign-in code."),
                Some(&error_of(body).unwrap_or_else(|| format!("it answered {status}."))),
                Some(&doctor),
            )
        ),
    }
}

/// The status and body of the daemon's answer to the request for a code, over its loopback port with the host session.
/// Err says why nothing answered. Neither the token nor the code is in anything this returns on failure.
fn post(port: u16, token: &str) -> std::result::Result<(u16, String), String> {
    // No proxy: a loopback address is this machine's own, whatever HTTP_PROXY says about the rest of the world. No
    // redirect either: the daemon sends nobody anywhere else.
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(ASK_LIMIT))
        .timeout_connect(Some(CONNECT_LIMIT))
        .http_status_as_error(false)
        .proxy(None)
        .max_redirects(0)
        .build()
        .new_agent();
    let mut response = agent
        .post(format!("http://127.0.0.1:{port}{ROUTE}"))
        .header("authorization", format!("Bearer {token}"))
        .send_json(serde_json::json!({}))
        .map_err(|err| err.to_string())?;
    let status = response.status().as_u16();
    let body = response
        .body_mut()
        .with_config()
        .limit(LARGEST_ANSWER)
        .read_to_string()
        .unwrap_or_default();
    Ok((status, body))
}

fn made(slug: &str, port: u16, token: &str) -> Result<SignInCode> {
    match post(port, token) {
        Ok((status, body)) => code_from(slug, status, &body),
        Err(why) => bail!(
            "{}",
            ui::explain(
                &format!("{slug} did not answer on its loopback port."),
                Some(&why),
                Some(&format!("ic sandbox doctor {slug}")),
            )
        ),
    }
}

/// The sandbox's public address as its container was made with it, without a trailing slash; None when it has none or
/// what it carries is not a web address. Pure.
fn public_base(inspected: &Value) -> Option<String> {
    let url = loopback::env_of(inspected, "SANDBOX_PUBLIC_URL")?
        .trim()
        .trim_end_matches('/');
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    (!rest.is_empty() && !url.contains(char::is_whitespace) && visible(url) == url)
        .then(|| url.to_string())
}

/// An address with a trailing slash, to hang a path on.
fn root(base: &str) -> String {
    format!("{}/", base.trim_end_matches('/'))
}

fn editor(root: &str) -> String {
    format!("{root}editor/")
}

/// The door's addresses on this network, one per address of this computer. Pure.
fn lan_roots(addresses: &[std::net::Ipv4Addr], port: u16) -> Vec<String> {
    addresses
        .iter()
        .map(|address| format!("http://{address}:{port}/"))
        .collect()
}

/// The one line `--json` prints.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Printed<'a> {
    code: &'a str,
    expires_at: u64,
    email: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    public_url: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lan: Option<&'a [String]>,
}

fn printed_json(
    issued: &SignInCode,
    public: Option<&str>,
    lan: Option<&[String]>,
) -> Result<String> {
    serde_json::to_string(&Printed {
        code: &issued.code,
        expires_at: issued.expires_at,
        email: &issued.email,
        public_url: public,
        lan,
    })
    .map_err(|err| Fail(err.to_string()))
}

/// A door on this network in front of the sandbox's loopback port, bound but not yet serving.
fn bound(slug: &str, local_port: u16) -> Result<Door> {
    Door::bind(&lan_door::candidates(local_port), local_port).map_err(|err| {
        Fail(ui::explain(
            &format!("The door for {slug} could not be opened on this network."),
            Some(&err.to_string()),
            None,
        ))
    })
}

/// `ic sandbox code`.
pub fn run(slug: Option<String>, lan: bool, minutes: u64, json: bool) -> Result<()> {
    if json {
        // The one JSON line owns stdout; whatever a person reads goes to stderr.
        ui::send_human_to_stderr();
    }
    docker::require_daemon()?;
    let slug = resolve_slug(slug, "ic sandbox code")?;
    let addresses = if lan { lan_ipv4s() } else { Vec::new() };
    if lan && addresses.is_empty() {
        bail!(
            "{}",
            ui::explain(
                "This computer has no network address another device could reach it by.",
                Some("It is not on a network, or only on virtual ones."),
                Some("connect it to the network the other device is on, then run this again."),
            )
        );
    }
    // The host session is what proves this machine runs the sandbox (and raises the refusals for a sandbox nobody has
    // signed in to, one that is stopped, or one too old); the door is only ever opened after it.
    let host = session::mint(&slug)?;
    let Some(local_port) = host.local_port else {
        return open::no_port(&slug);
    };
    let issued = made(&slug, local_port, &host.token)?;
    let public = open::inspected(&container_of(&slug))
        .as_ref()
        .and_then(public_base)
        .map(|base| root(&base));
    let door = if lan {
        Some(bound(&slug, local_port)?)
    } else {
        None
    };
    let lan_doors = door.as_ref().map(|door| lan_roots(&addresses, door.port()));

    if json {
        let line = printed_json(&issued, public.as_deref(), lan_doors.as_deref())?;
        // Straight to stdout, not through println!, which sends a --json run's lines to stderr with the human ones.
        {
            use std::io::Write;
            let mut out = crate::answer::stdout();
            let _ = writeln!(out, "{line}");
            let _ = out.flush();
        }
    } else {
        tell(
            &slug,
            &issued,
            public.as_deref(),
            lan_doors.as_deref(),
            local_port,
        );
    }

    let Some(door) = door else {
        return Ok(());
    };
    // Everything a person needs is on screen before the first connection can come.
    interrupt::arm();
    let serving = door.start().map_err(|err| Fail(err.to_string()))?;
    ui::done(&format!(
        "The door is open on this network for {minutes} minutes. Press Ctrl+C to close it sooner."
    ));
    #[cfg(windows)]
    ui::note("Windows may ask to allow ic through its firewall: allow it on private networks, or the other device cannot connect.");
    let interrupted = interrupt::wait(Duration::from_secs(minutes.saturating_mul(60)));
    serving.stop();
    ui::done(&if interrupted {
        "Closed the door.".to_string()
    } else {
        format!("Closed the door after {minutes} minutes.")
    });
    Ok(())
}

/// What a person reads: the code, how long it lasts, and every address to type it at.
fn tell(
    slug: &str,
    issued: &SignInCode,
    public: Option<&str>,
    lan: Option<&[String]>,
    local_port: u16,
) {
    let who = if issued.email.is_empty() {
        slug.to_string()
    } else {
        format!("{slug} ({})", issued.email)
    };
    ui::done(&format!("Made a sign-in code for {who}."));
    let mut fields = vec![
        ("code".to_string(), issued.code.clone()),
        (
            "works".to_string(),
            format!("once, for {CODE_MINUTES} minutes"),
        ),
    ];
    if let Some(public) = public {
        fields.push(("enter it at".to_string(), editor(public)));
    }
    for door in lan.unwrap_or_default() {
        fields.push(("on this network".to_string(), editor(door)));
    }
    fields.push((
        "on this computer".to_string(),
        editor(&format!("http://127.0.0.1:{local_port}/")),
    ));
    ui::fields(&fields);
    if public.is_none() && lan.is_none() {
        ui::warn(&format!(
            "{slug} has no public address, so only a browser on this computer can reach it now. To sign in from another device on this network, run:\nic sandbox code {slug} --lan"
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::Ipv4Addr;

    #[test]
    fn the_daemons_answer_is_read_to_a_code() {
        let body = json!({ "code": "ABCDE-FGHJK", "expiresAt": 1797600000000u64, "email": "owner@example.com" });
        assert_eq!(
            code_from("lab", 200, &body.to_string()).unwrap(),
            SignInCode {
                code: "ABCDE-FGHJK".to_string(),
                expires_at: 1797600000000,
                email: "owner@example.com".to_string(),
            }
        );
        // No email still signs in; no code, no end or a code with anything in it a terminal could act on does not.
        assert_eq!(
            code_from("lab", 200, r#"{"code":"ABCDE-FGHJK","expiresAt":5}"#)
                .unwrap()
                .email,
            ""
        );
        for answer in [
            "",
            "not json",
            "{}",
            r#"{"code":"ABCDE-FGHJK"}"#,
            r#"{"code":"","expiresAt":5}"#,
            r#"{"code":"AB\u001b[2JDE","expiresAt":5}"#,
            r#"{"code":5,"expiresAt":5}"#,
        ] {
            let refused = code_from("lab", 200, answer).unwrap_err().0;
            assert!(
                refused.contains("not with a sign-in code"),
                "{answer}: {refused}"
            );
        }
    }

    #[test]
    fn each_status_says_what_a_person_does_about_it() {
        let missing = code_from("lab", 404, "{}").unwrap_err().0;
        assert!(missing.contains("ic sandbox update lab"), "{missing}");
        for status in [401, 403] {
            let refused = code_from("lab", status, r#"{"error":"bad session"}"#)
                .unwrap_err()
                .0;
            assert!(
                refused.contains("refused this computer's host session"),
                "{refused}"
            );
            assert!(refused.contains("bad session"), "{refused}");
            assert!(refused.contains("ic sandbox doctor lab"), "{refused}");
        }
        let failed = code_from("lab", 500, r#"{"error":"disk full\nsecond line"}"#)
            .unwrap_err()
            .0;
        assert!(
            failed.contains("disk full") && !failed.contains("second line"),
            "{failed}"
        );
        let silent = code_from("lab", 503, "<html>").unwrap_err().0;
        assert!(silent.contains("it answered 503"), "{silent}");
        assert!(silent.contains("ic sandbox doctor lab"), "{silent}");
    }

    #[test]
    fn a_code_is_never_in_what_prints_it_or_what_failed() {
        let issued = code_from("lab", 200, r#"{"code":"ABCDE-FGHJK","expiresAt":5}"#).unwrap();
        assert!(!format!("{issued:?}").contains("ABCDE"));
        let failed = code_from("lab", 200, r#"{"code":"ABCDE-FGHJK\n","expiresAt":5}"#)
            .unwrap_err()
            .0;
        assert!(!failed.contains("ABCDE"), "{failed}");
    }

    #[test]
    fn the_sandboxs_public_address_is_read_from_its_container() {
        let with =
            |value: &str| json!({ "Config": { "Env": [format!("SANDBOX_PUBLIC_URL={value}")] } });
        assert_eq!(
            public_base(&with("https://sandbox-82789f4106b4.sbx.intentic.dev")).as_deref(),
            Some("https://sandbox-82789f4106b4.sbx.intentic.dev")
        );
        assert_eq!(
            public_base(&with(" https://x.example/ ")).as_deref(),
            Some("https://x.example")
        );
        for unusable in [
            "",
            "ftp://x.example",
            "https://",
            "javascript:alert(1)",
            "https://a b",
        ] {
            assert_eq!(public_base(&with(unusable)), None, "{unusable}");
        }
        assert_eq!(public_base(&json!({ "Config": { "Env": ["A=b"] } })), None);
        assert_eq!(public_base(&json!({})), None);
        assert_eq!(
            editor(&root("https://x.example")),
            "https://x.example/editor/"
        );
    }

    #[test]
    fn the_door_is_offered_on_every_address_of_this_computer() {
        assert_eq!(
            lan_roots(
                &[Ipv4Addr::new(192, 168, 1, 20), Ipv4Addr::new(10, 0, 0, 7)],
                40238
            ),
            vec!["http://192.168.1.20:40238/", "http://10.0.0.7:40238/"]
        );
        assert!(lan_roots(&[], 40238).is_empty());
    }

    #[test]
    fn the_json_line_carries_what_it_has_and_nothing_else() {
        let issued = SignInCode {
            code: "ABCDE-FGHJK".to_string(),
            expires_at: 1797600000000,
            email: "owner@example.com".to_string(),
        };
        assert_eq!(
            serde_json::from_str::<Value>(&printed_json(&issued, None, None).unwrap()).unwrap(),
            json!({ "code": "ABCDE-FGHJK", "expiresAt": 1797600000000u64, "email": "owner@example.com" })
        );
        let lan = vec!["http://192.168.1.20:40238/".to_string()];
        assert_eq!(
            serde_json::from_str::<Value>(
                &printed_json(&issued, Some("https://x.example/"), Some(&lan)).unwrap()
            )
            .unwrap(),
            json!({
                "code": "ABCDE-FGHJK",
                "expiresAt": 1797600000000u64,
                "email": "owner@example.com",
                "publicUrl": "https://x.example/",
                "lan": ["http://192.168.1.20:40238/"],
            })
        );
    }

    /// The daemon's side of one request, on loopback: what it was sent, and the answer given.
    fn serve(status: &'static str, body: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut chunk = [0u8; 2048];
            while !request.windows(2).any(|pair| pair == b"{}") {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0, "closed before a body: {request:?}");
                request.extend_from_slice(&chunk[..count]);
            }
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            String::from_utf8_lossy(&request).to_lowercase()
        });
        (port, thread)
    }

    #[test]
    fn the_code_is_asked_for_with_the_host_session_and_an_empty_body() {
        let (port, daemon) = serve(
            "200 OK",
            r#"{"code":"ABCDE-FGHJK","expiresAt":1797600000000,"email":"o@x.dev"}"#,
        );
        let issued = made("lab", port, "s3cr3t-token").unwrap();
        assert_eq!(issued.code, "ABCDE-FGHJK");
        let request = daemon.join().unwrap();
        assert!(
            request.starts_with("post /system/session/codes "),
            "{request}"
        );
        assert!(
            request.contains("authorization: bearer s3cr3t-token"),
            "{request}"
        );
        assert!(request.ends_with("{}"), "{request}");

        let (port, daemon) = serve("403 Forbidden", r#"{"error":"no"}"#);
        let refused = made("lab", port, "s3cr3t-token").unwrap_err().0;
        assert!(
            refused.contains("refused this computer's host session"),
            "{refused}"
        );
        daemon.join().unwrap();

        let (port, daemon) = serve("404 Not Found", "{}");
        assert!(made("lab", port, "s3cr3t-token")
            .unwrap_err()
            .0
            .contains("ic sandbox update lab"));
        daemon.join().unwrap();
    }

    /// The host session is the daemon's alone: what listens on its port cannot send the request on, nor fill this process.
    #[test]
    fn a_redirect_is_not_followed_and_an_answer_without_end_is_not_read() {
        let elsewhere = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        elsewhere.set_nonblocking(true).unwrap();
        let there = elsewhere.local_addr().unwrap();
        let (port, daemon) = serve(
            format!("302 Found\r\nlocation: http://{there}/x").leak(),
            "{}",
        );
        assert_ne!(post(port, "t").map(|(status, _)| status), Ok(200));
        assert!(elsewhere.accept().is_err());
        daemon.join().unwrap();
        for (length, whole) in [(1000, true), (100_000, false)] {
            let (port, daemon) = serve("200 OK", "x".repeat(length).leak());
            let (status, body) = post(port, "t").unwrap();
            assert_eq!((status, body.len() == length), (200, whole));
            daemon.join().unwrap();
        }
    }

    #[test]
    fn what_the_daemon_says_does_not_drive_the_terminal() {
        let body = json!({ "code": "A", "expiresAt": 1, "email": "o\u{1b}[2J@x.dev" });
        assert_eq!(parsed(&body).unwrap().email, "o[2J@x.dev");
        assert_eq!(
            error_of(r#"{"error":"no\u001b]0;x\u0007\nmore"}"#).as_deref(),
            Some("no]0;x")
        );
        let object =
            |url: &str| json!({ "Config": { "Env": [format!("SANDBOX_PUBLIC_URL={url}")] } });
        assert_eq!(public_base(&object("https://x.example/\u{1b}[2J")), None);
        assert!(public_base(&object("https://x.example/")).is_some());
    }

    /// A port nothing listens on answers at once: said as the sandbox not answering, not as a wait for the deadline.
    #[test]
    fn a_port_nothing_listens_on_is_said_so() {
        let nobody = crate::util::RefusingPort::hold();
        let started = std::time::Instant::now();
        let failed = made("lab", nobody.port(), "s3cr3t-token").unwrap_err().0;
        assert!(
            failed.contains("did not answer on its loopback port"),
            "{failed}"
        );
        assert!(failed.contains("ic sandbox doctor lab"), "{failed}");
        assert!(!failed.contains("s3cr3t"), "{failed}");
        assert!(started.elapsed() < ASK_LIMIT);
    }
}
