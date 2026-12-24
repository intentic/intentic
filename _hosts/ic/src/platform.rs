use std::time::Duration;

use intentic_ic_client::SetupPhase;

use crate::util::{bail, kv_lines, step, Result};

/* The setup-code claim. */

/// What a claim can carry. SYNC_DIR is deliberately NOT here — it is the user's local-folder opt-in, carried
/// on the command as an env var, never through the platform.
#[derive(Default)]
pub struct Claim {
    pub connect_token: Option<String>,
    /* WHAT MAKES THE SANDBOX REACHABLE, and the two values are useless apart: a platform-signed grant naming this sandbox's id. */
    pub sandbox_grant: Option<String>,
    pub ingress_url: Option<String>,
    /// The public name the platform published for this sandbox — the address the browser opens, and the
    /// source of the slug every container, network and later command is keyed by.
    pub sandbox_hostname: Option<String>,
    pub sync_pair_token: Option<String>,
    /// The one-shot pairing the CONNECTED-DEVICE agent redeems, so this machine's sandboxes can be managed
    /// from the browser instead of from a terminal here. Minted per claim like the sync one beside it, and inert
    /// when the flow installs no agent.
    pub host_pair_token: Option<String>,
    pub owner_email: Option<String>,
    /// The arriving profile's own sandbox, as base64 TOML. The daemon applies it once, to a workspace that
    /// arrived empty; a machine that already holds work ignores it, so replaying a command cannot overwrite.
    pub definition_seed: Option<String>,
    /// The editor the claiming platform serves: the origin the sandbox's CORS allowlist and passkeys answer. Only
    /// the hosted platform's is the default, so a dev or staging platform names its own.
    pub web_origin: Option<String>,
}

/// Is this address a platform on THIS machine? host.docker.internal is how a container spells "this machine": the same
/// three-host list the daemon's announcer trusts (announce.ts LOCAL_HOSTS), and the spelling a containerized dev run
/// hands this binary. Only the three names as they are written: an address with a user before it is verified like any
/// other. Pure.
pub fn is_local(url: &str) -> bool {
    let Ok(uri) = url.parse::<http::Uri>() else {
        return false;
    };
    let web = uri.scheme_str().is_some_and(|scheme| {
        ["http", "https"]
            .iter()
            .any(|one| scheme.eq_ignore_ascii_case(one))
    });
    web && !url.contains('@')
        && uri.host().is_some_and(|host| {
            ["localhost", "127.0.0.1", INSIDE]
                .iter()
                .any(|name| host.eq_ignore_ascii_case(name))
        })
}

/// This machine, as a container on it names it.
const INSIDE: &str = "host.docker.internal";

/// A platform's address as a container on this machine has it, turned into the one that reaches the same platform from
/// outside the container, where `host.docker.internal` is no name. Any other address is its own. Pure.
pub fn seen_from_here(url: &str) -> String {
    let Some(at) = url.find("//").filter(|_| is_local(url)) else {
        return url.to_string();
    };
    let (before, name) = url.split_at(at + 2);
    match name.get(..INSIDE.len()) {
        Some(host) if host.eq_ignore_ascii_case(INSIDE) => {
            format!("{before}localhost{}", &name[INSIDE.len()..])
        }
        _ => url.to_string(),
    }
}

/// The agent every platform call uses.
pub fn agent_for(platform_url: &str) -> ureq::Agent {
    agent_within(platform_url, Duration::from_secs(30))
}

/// The same agent with a shorter deadline, for calls that only narrate (the fix engine's reports) or only probe.
///
/// LOCAL DEV ONLY: a localhost platform runs on a repo-CA cert the system doesn't trust, so localhost calls skip TLS
/// verification, never those to a real domain. That goes for all an agent reaches, so such a one follows no redirect.
pub fn agent_within(platform_url: &str, limit: Duration) -> ureq::Agent {
    agent_with(platform_url, limit, true)
}

fn agent_with(platform_url: &str, limit: Duration, refusal_is_error: bool) -> ureq::Agent {
    let local = is_local(platform_url);
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(limit))
        .http_status_as_error(refusal_is_error)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .disable_verification(local)
                .build(),
        );
    let config = if local {
        config.max_redirects(0)
    } else {
        config
    };
    config.build().new_agent()
}

/// The claim's form: the code, and which machine and side of it is claiming (`host`, the name a person knows this
/// machine by; `os`, the side ic stamps on the sandbox it starts, `windows` or `linux/archlinux`), clipped to what the
/// platform keeps (SetupClaimerSchema). (2026-10-05) The platform records the first machine that claims a code and
/// refuses the same code on a different one while it lives, so one pasted command can no longer start two copies of a
/// sandbox (PowerShell and WSL on one PC took turns holding its tunnel). Pure.
pub fn claim_form(code: &str, host: &str, os: &str) -> Vec<(&'static str, String)> {
    let clip = |text: &str, max: usize| text.trim().chars().take(max).collect::<String>();
    let mut form = vec![("code", code.to_string())];
    for (field, value) in [("host", clip(host, 120)), ("os", clip(os, 40))] {
        if !value.is_empty() {
            form.push((field, value));
        }
    }
    form
}

/// The platform's own sentence out of a refusal's body: plain text after `error: `, or a JSON body's `message` or
/// `error`. Pure.
pub fn refusal_sentence(body: &str) -> Option<String> {
    let body = body.trim();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
        return ["message", "error"]
            .iter()
            .find_map(|key| value[*key].as_str())
            .map(str::trim)
            .filter(|said| !said.is_empty())
            .map(str::to_string);
    }
    let said = body.strip_prefix("error:").unwrap_or(body).trim();
    (!said.is_empty()).then(|| said.to_string())
}

/// POST `<platform>/setup/claim` with the code, naming this machine and its side.
pub fn claim(platform_url: &str, code: &str) -> Result<Claim> {
    step(SetupPhase::ClaimingCode, "redeeming the setup code…");
    // Statuses are answers here: a 409's body is the platform's sentence about where the code was already used.
    let agent = agent_with(platform_url, Duration::from_secs(30), false);
    let url = format!("{platform_url}/setup/claim");
    let form = claim_form(
        code,
        &crate::sandbox::connect::machine_label(),
        &crate::sandbox::side::here().wire(),
    );
    let mut response = match agent
        .post(&url)
        .send_form(form.iter().map(|(field, value)| (*field, value.as_str())))
    {
        Ok(response) => response,
        Err(_) => bail!("could not reach the platform at {platform_url} to redeem the setup code."),
    };
    let status = response.status().as_u16();
    let body = response.body_mut().read_to_string().map_err(|err| {
        crate::util::Fail(format!(
            "could not read the platform's claim response: {err}"
        ))
    })?;
    match status {
        200..=299 => {}
        // The code is live, and was redeemed on another machine (or the other side of this one): the platform says
        // where, and what to do, better than any sentence made up here.
        409 => match refusal_sentence(&body) {
            Some(said) => bail!("{said}"),
            None => bail!("this setup code was already used on another machine, and running it here as well would start a second copy of the same sandbox."),
        },
        // Name the real cause instead of always blaming the code: a 405 means PLATFORM_URL hit the static
        // web app (app.*) instead of the API (api.*); a 4xx means the code really is bad or expired.
        405 => bail!("{url} returned HTTP 405 — PLATFORM_URL must be the platform's API origin (e.g. https://api.intentic.dev), not the web app."),
        400 | 401 | 403 | 404 | 410 => {
            bail!("the setup code is invalid or expired — codes last 30 minutes. Copy a fresh command from where you got this one.")
        }
        status => bail!("the platform returned HTTP {status} redeeming the setup code — run the same command again in a minute."),
    }
    let lookup = kv_lines(&body);
    Ok(Claim {
        connect_token: lookup("CONNECT_TOKEN"),
        sandbox_grant: lookup("SANDBOX_GRANT"),
        ingress_url: lookup("INGRESS_URL"),
        sandbox_hostname: lookup("SANDBOX_HOSTNAME"),
        sync_pair_token: lookup("SYNC_PAIR_TOKEN"),
        host_pair_token: lookup("HOST_PAIR_TOKEN"),
        owner_email: lookup("OWNER_EMAIL"),
        definition_seed: lookup("SANDBOX_DEFINITION_SEED"),
        web_origin: lookup("WEB_ORIGIN"),
    })
}

/// Why a request to the platform did not land.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// No answer: the network, a timeout, a name that did not resolve.
    Unreached,
    /// An answer, with this status.
    Status(u16),
}

/* When this container goes, it stops holding its tunnel — and so does a container that is merely stopped, and so does one whose machine went to sleep. */
pub fn farewell(
    platform_url: &str,
    connect_token: &str,
    removed_by: &str,
) -> std::result::Result<(), Refusal> {
    // The container's own PLATFORM_URL is spelled from INSIDE it; on a dev box that is host.docker.internal,
    // which resolves nowhere out here.
    let from_host = seen_from_here(platform_url);
    let agent = agent_within(&from_host, Duration::from_secs(5));
    // The path and the header are api-contract's (`PLATFORM_INGRESS.farewell`, `CONNECT_TOKEN_HEADER`), spelled here
    // because Rust cannot import them; its ingress.test.ts reads both off this file and fails when they drift.
    match agent
        .post(format!("{from_host}/sandbox/farewell"))
        .header("x-intentic-connect", connect_token)
        .send_json(serde_json::json!({ "removedBy": removed_by }))
    {
        Ok(_) => Ok(()),
        Err(ureq::Error::StatusCode(status)) => Err(Refusal::Status(status)),
        Err(_) => Err(Refusal::Unreached),
    }
}

/* SETUP TELEMETRY FOR THE WIZARD — the terminal is not where the user is looking.
 *
 * (2026-10-21) Sent from a thread of its own, in order, rather than on the setup's own path: each report waited up to
 * five seconds for the platform at every stage, five times a setup, for a page the person is not looking at while the
 * desktop app runs it. The queue keeps the order (a failure is never overtaken by the stage before it), and the run's
 * end waits for it to drain, a few seconds at most, so a failure or the last stage still reaches the wizard. */
pub struct Reporter {
    code: Option<String>,
    stage: std::cell::RefCell<String>,
    // A structured failure already went out — the flow's closing prose must not overwrite it with less.
    reported: std::cell::Cell<bool>,
    // The sender's thread; none without a code, which reports nothing.
    sending: Option<Sending>,
}

/// The thread that sends the reports, and how its end is heard.
struct Sending {
    queue: std::sync::mpsc::Sender<serde_json::Value>,
    drained: std::sync::mpsc::Receiver<()>,
}

/// How long a run's end waits for its last reports to go out.
const DRAIN: Duration = Duration::from_secs(8);

impl Drop for Reporter {
    fn drop(&mut self) {
        if let Some(Sending { queue, drained }) = self.sending.take() {
            drop(queue);
            let _ = drained.recv_timeout(DRAIN);
        }
    }
}

impl Reporter {
    pub fn new(platform_url: &str, code: Option<String>) -> Self {
        let sending = code.as_ref().map(|_| {
            let (queue, reports) = std::sync::mpsc::channel::<serde_json::Value>();
            let (done, drained) = std::sync::mpsc::channel();
            let url = format!("{platform_url}/setup/report");
            std::thread::spawn(move || {
                // Not agent_for's 30s: a slow platform must not stall the setup it is only narrating.
                let agent = agent_within(&url, Duration::from_secs(5));
                for body in reports {
                    let _ = agent.post(&url).send_json(&body);
                }
                let _ = done.send(());
            });
            Sending { queue, drained }
        });
        Reporter {
            code,
            stage: std::cell::RefCell::new("preflight".to_string()),
            reported: std::cell::Cell::new(false),
            sending,
        }
    }

    /// A stage transition: remembered (it names any later failure) and shown on the wizard as live progress.
    pub fn stage(&self, stage: &str) {
        *self.stage.borrow_mut() = stage.to_string();
        self.post(stage, Vec::new());
    }

    /// A check run's collected findings — preflight or postflight — under the stage that ran them.
    pub fn findings_failed(&self, stage: &str, failures: Vec<crate::checks::WireFailure>) {
        self.reported.set(true);
        self.post(stage, failures);
    }

    /// A terminal failure anywhere in the flow: the current stage plus the flow's own message. The remedy is
    /// left empty — the flow's messages already carry their fix, and the wizard adds the one instruction
    /// that is always true (fix it and re-run the same command).
    pub fn failure(&self, message: &str) {
        self.stopped(message, "");
    }

    /// A terminal failure that knows its fix apart from what happened (a stopped download, docker.rs `PullStop`): the
    /// wizard shows `remedy` as the fix, and the flow's closing [`Reporter::failure`] does not overwrite it with less.
    pub fn stopped(&self, problem: &str, remedy: &str) {
        if self.reported.replace(true) {
            return;
        }
        let stage = self.stage.borrow().clone();
        self.post(
            &stage,
            vec![crate::checks::WireFailure {
                check: stage.clone(),
                problem: problem.to_string(),
                remedy: remedy.to_string(),
            }],
        );
    }

    fn post(&self, stage: &str, failed: Vec<crate::checks::WireFailure>) {
        let Some(code) = &self.code else {
            return;
        };
        // The platform's schema caps each field at 2000 chars and rejects the WHOLE report past it — and a
        // flow failure can carry a docker log tail. A clipped reason on the wizard beats none at all. The text is
        // scrubbed first (scrub.rs): the platform keeps it beside the owner's address, and a cut must not leave half
        // a token that the scrub would have recognised whole.
        let scrubbed = |text: &str| crate::scrub::scrub_known(text, &[code]);
        let failed: Vec<crate::checks::WireFailure> = failed
            .into_iter()
            .map(|failure| crate::checks::WireFailure {
                check: clip(failure.check, 120),
                problem: clip(scrubbed(&failure.problem), 2000),
                remedy: clip(scrubbed(&failure.remedy), 2000),
            })
            .collect();
        let body = serde_json::json!({ "code": code, "stage": stage, "failed": failed });
        if let Some(sending) = &self.sending {
            let _ = sending.queue.send(body);
        }
    }
}

/// Clip to `max` chars on a char boundary, marking the cut — validators count Unicode code points, and a
/// byte-truncation could split a multi-byte character and produce invalid UTF-8 wire bytes.
fn clip(text: String, max: usize) -> String {
    if text.chars().count() <= max {
        return text;
    }
    let mut clipped: String = text.chars().take(max.saturating_sub(1)).collect();
    clipped.push('…');
    clipped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipping_respects_char_boundaries_and_short_text() {
        assert_eq!(clip("short".into(), 10), "short");
        let clipped = clip("é".repeat(30), 10);
        assert_eq!(clipped.chars().count(), 10);
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn a_claim_names_the_machine_and_its_side_within_what_the_platform_keeps() {
        let form = claim_form("abc", "ROG", "linux/archlinux");
        assert_eq!(
            form,
            vec![
                ("code", "abc".to_string()),
                ("host", "ROG".to_string()),
                ("os", "linux/archlinux".to_string()),
            ]
        );
        let long = claim_form("abc", "", &format!("linux/{}", "d".repeat(60)));
        assert_eq!(long.len(), 2, "an empty host is left out");
        assert_eq!(long[1].1.chars().count(), 40);
    }

    #[test]
    fn a_refused_claim_says_the_platforms_own_sentence() {
        assert_eq!(
            refusal_sentence(
                "error: this setup code was already used on rog (windows) 3 minutes ago, and …"
            )
            .as_deref(),
            Some("this setup code was already used on rog (windows) 3 minutes ago, and …")
        );
        assert_eq!(
            refusal_sentence(r#"{"message":"already used on rog (windows)"}"#).as_deref(),
            Some("already used on rog (windows)")
        );
        assert_eq!(
            refusal_sentence(r#"{"error":"used elsewhere"}"#).as_deref(),
            Some("used elsewhere")
        );
        assert_eq!(refusal_sentence("  "), None);
        assert_eq!(refusal_sentence("error: "), None);
    }

    #[test]
    fn only_a_real_local_host_skips_verification() {
        assert!(is_local("http://localhost:6480"));
        assert!(is_local("https://127.0.0.1:6480/api"));
        assert!(is_local("http://LOCALHOST:6480"));
        assert!(!is_local("https://api.intentic.dev"));
    }

    /* Every one of these contains "//localhost" or "//127.0.0.1" somewhere, and not one of them is served by this machine. */
    #[test]
    fn a_remote_host_cannot_dress_itself_up_as_local() {
        assert!(!is_local("https://evil.example//localhost"));
        assert!(!is_local("https://evil.example/x//127.0.0.1"));
        assert!(!is_local("https://evil.example/?next=//localhost"));
        assert!(!is_local("https://localhost.evil.example"));
        assert!(!is_local("https://x@localhost"));
        assert!(!is_local("https://x:y@127.0.0.1:6480/api"));
        assert!(!is_local("https://host.docker.internal.example"));
    }

    /// Any host that begins with the name was turned into this machine, and a token went there unverified.
    #[test]
    fn only_a_containers_name_for_this_machine_is_turned_into_it() {
        for (inside, here) in [
            ("http://host.docker.internal:6480", "http://localhost:6480"),
            (
                "https://HOST.docker.internal/x//host.docker.internal",
                "https://localhost/x//host.docker.internal",
            ),
        ] {
            assert_eq!(seen_from_here(inside), here);
        }
        for its_own in [
            "https://api.intentic.dev//host.docker.internal",
            "https://host.docker.internal.example",
            "https://x@host.docker.internal",
            "http://localhost:6480",
        ] {
            assert_eq!(seen_from_here(its_own), its_own);
        }
    }

    /// Its certificate checks are off, which would hold for the address it is sent on to.
    #[test]
    fn an_agent_for_a_local_platform_follows_no_redirect() {
        use std::io::{Read as _, Write as _};
        let elsewhere = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        elsewhere.set_nonblocking(true).unwrap();
        let to = elsewhere.local_addr().unwrap();
        let platform = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/x", platform.local_addr().unwrap());
        let serving = std::thread::spawn(move || {
            let (mut stream, _) = platform.accept().unwrap();
            let _ = stream.read(&mut [0u8; 2048]);
            let _ = write!(
                stream,
                "HTTP/1.1 302 Found\r\nlocation: http://{to}/\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
            );
        });
        let answer = agent_within(&url, Duration::from_secs(5)).get(&url).call();
        assert_eq!(answer.unwrap().status().as_u16(), 302);
        serving.join().unwrap();
        assert!(elsewhere.accept().is_err());
    }

    /// The reports leave the setup's path but not their order, and the run's end waits for the last of them.
    #[test]
    fn reports_go_out_in_order_and_the_last_before_the_run_ends() {
        use std::io::{BufRead, BufReader, Read as _, Write as _};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let heard = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let into = std::sync::Arc::clone(&heard);
        let problems = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let problems_into = std::sync::Arc::clone(&problems);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream);
                let mut length = 0usize;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap_or(0);
                    }
                }
                let mut body = vec![0; length];
                let _ = reader.read_exact(&mut body);
                let report: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let failed = report["failed"].as_array().map_or(0, Vec::len);
                if let Some(problem) = report["failed"][0]["problem"].as_str() {
                    problems_into.lock().unwrap().push(problem.to_string());
                }
                into.lock().unwrap().push(format!(
                    "{}:{failed}",
                    report["stage"].as_str().unwrap_or("")
                ));
                let _ = reader.get_mut().write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });
        let reporter = Reporter::new(&url, Some("AbC123xyZ90".to_string()));
        reporter.stage("pulling-image");
        reporter.stage("starting-sandbox");
        reporter.failure("it stopped: claim AbC123xyZ90 with Bearer abcdefgh1234 from 203.0.113.7");
        drop(reporter);
        assert_eq!(
            *heard.lock().unwrap(),
            [
                "pulling-image:0",
                "starting-sandbox:0",
                "starting-sandbox:1"
            ]
        );
        // What failed leaves without the setup code, a credential or an address (scrub.rs).
        assert_eq!(
            *problems.lock().unwrap(),
            ["it stopped: claim <redacted> with Bearer <redacted> from <ip>"]
        );
        // Without a code nothing is reported, and nothing is waited for.
        let quiet = Reporter::new(&url, None);
        quiet.stage("preflight");
        drop(quiet);
        assert_eq!(heard.lock().unwrap().len(), 3);
    }
}
