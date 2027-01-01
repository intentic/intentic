//! The bottom bar's counts and the other sandboxes' waiting counts (redesign area 2) against a fake platform and daemon:
//! nothing is read while the app is out of sight; once it is in sight, each count is read after the daemon's hello and
//! said as one event, and the other sandbox's attention is read for the board. One test per binary: the core is one per
//! process.

use intentic_mobile::Core;
use intentic_mobile::bridge::{
    BarCounts, Config, Event, LinkState, NeedsKind, Outcome, Request, SandboxWaiting, WhenAway,
};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const COOKIE: &str = "__Secure-better-auth.session_token=tok.sig";
const OTHER: &str = "sbx_other";

fn samples(file: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(format!("src/wire/samples/{file}.json")).unwrap())
        .unwrap()
}

fn sample(file: &str, schema: &str) -> Value {
    samples(file)[schema]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone()
}

fn named(file: &str, schema: &str, name: &str) -> Value {
    samples(file)[schema][name].clone()
}

/// Events until one matches, failing after five seconds with what did come.
fn until(events: &Receiver<Event>, wanted: impl Fn(&Event) -> bool) -> Event {
    let mut seen = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let Ok(event) = events.recv_timeout(left) else {
            panic!("the event never came; these did: {seen:#?}");
        };
        if wanted(&event) {
            return event;
        }
        if matches!(event, Event::Counts { .. } | Event::Waiting { .. }) {
            seen.push(event);
        }
    }
}

/// Events until every one of `wanted` has matched one, in any order, failing after fifteen seconds with what did come:
/// the link says itself again every second or two, so there is never a silence to fail on.
fn all(events: &Receiver<Event>, wanted: &[&dyn Fn(&Event) -> bool]) -> Vec<Event> {
    let mut found: Vec<Option<Event>> = vec![None; wanted.len()];
    let mut seen = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(15);
    while found.iter().any(Option::is_none) {
        let left = deadline.saturating_duration_since(Instant::now());
        let Ok(event) = events.recv_timeout(left) else {
            panic!("an event never came; these did: {seen:#?}");
        };
        for (slot, wanted) in found.iter_mut().zip(wanted) {
            if slot.is_none() && wanted(&event) {
                *slot = Some(event.clone());
            }
        }
        if matches!(event, Event::Counts { .. } | Event::Waiting { .. }) {
            seen.push(event);
        }
    }
    found.into_iter().flatten().collect()
}

async fn answers(server: &MockServer, route: &str, body: Value) {
    Mock::given(method("GET"))
        .and(path(route))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

async fn asked(server: &MockServer, route: &str) -> usize {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|request| request.url.path() == route)
        .count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn counts_the_bar_and_the_other_sandboxes_only_in_sight() {
    let server = MockServer::start().await;
    let base = server.uri();
    let mut sandboxes = sample("platform", "sandbox.list:output");
    let mut open = sandboxes["sandboxes"][0].clone();
    open["daemonUrl"] = json!(base);
    open["hosted"] = Value::Null;
    open["token"] = Value::Null;
    open["tier"] = json!("owner");
    let mut other = open.clone();
    other["id"] = json!(OTHER);
    other["name"] = json!("Other");
    sandboxes["sandboxes"] = json!([open.clone(), other]);
    let open = open["id"].as_str().unwrap().to_owned();
    let mut session = sample("session", "DaemonSessionSchema");
    session["expiresAt"] = json!(4_102_444_800_000_i64);
    let roster = json!({
        "agents": [{
            "id": "cnv_asks", "status": "awaiting", "provider": "claude", "harness": "native",
            "updatedAt": 1_760_870_461_000_i64, "run": "r1",
            "attention": {"plan": false, "question": true, "permission": false, "capability": false, "credential": false, "conflict": false},
        }, {
            "id": "cnv_held", "status": "ready", "provider": "claude", "harness": "native",
            "updatedAt": 1_760_870_461_000_i64, "autoLand": false, "board": {"lane": "finished", "why": "none"},
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
        }],
        "rev": 7,
        "held": [{"id": "held_1", "automationId": "inbox-triage", "createdAt": 1_760_870_000_000_i64, "title": "A new support mail"}],
    });
    let mut hello = named("events", "SystemEventSchema", "hello");
    hello["rawRoutes"] = json!([
        "GET /s2s/threads",
        "GET /s2s/tasks",
        "GET /system/needs-you",
        "GET /alerts",
        "POST /agent/attach",
    ]);
    let stream: String = [hello, json!({"kind": "heartbeat", "rev": 7})]
        .iter()
        .map(|frame| format!("event: message\ndata: {frame}\n\n"))
        .collect();

    Mock::given(method("POST"))
        .and(path("/api/auth/one-tap/callback"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("set-cookie", format!("{COOKIE}; Path=/; HttpOnly; Secure"))
                .set_body_json(sample("auth", "unschemed:SignedIn")),
        )
        .mount(&server)
        .await;
    answers(&server, "/rpc/sandbox/list", sandboxes).await;
    Mock::given(method("POST"))
        .and(path("/rpc/sandbox/identity-assertion"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"assertion": "ia1.proof", "expiresAt": "2100-01-01T00:00:00.000Z"}),
        ))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/system/session"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&session))
        .mount(&server)
        .await;
    answers(&server, "/agents", roster).await;
    Mock::given(method("GET"))
        .and(path("/events"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/event-stream")
                .set_body_string(stream),
        )
        .mount(&server)
        .await;
    let counts = "counts";
    answers(
        &server,
        "/git/changes",
        named("git", "GitChangesSchema", "with scratch folders, cut short"),
    )
    .await;
    answers(
        &server,
        "/s2s/threads",
        named(
            counts,
            "S2sThreadsListSchema",
            "two unread threads and a contact request",
        ),
    )
    .await;
    answers(
        &server,
        "/s2s/tasks",
        named(
            counts,
            "S2sContactTasksSchema",
            "one held, one running, one finished",
        ),
    )
    .await;
    answers(
        &server,
        "/panels",
        named(counts, "PanelsListSchema", "installed, nothing running"),
    )
    .await;
    answers(
        &server,
        "/runs/targets",
        named(
            counts,
            "RunTargetsListSchema",
            "three computers, one to ask",
        ),
    )
    .await;
    answers(
        &server,
        "/runs/active",
        named(counts, "DeviceRunsSchema", "a program running"),
    )
    .await;
    answers(
        &server,
        "/system/needs-you",
        named(counts, "NeedsYouSchema", "every row there is"),
    )
    .await;
    answers(
        &server,
        "/alerts",
        named(counts, "AlertsListSchema", "one of each"),
    )
    .await;
    answers(
        &server,
        "/settings",
        named(counts, "ServedSettingsSchema", "the owner at the editor"),
    )
    .await;
    answers(
        &server,
        "/settings/audience",
        named(
            counts,
            "MemberAudienceSchema",
            "run hands-off, in plain words",
        ),
    )
    .await;
    answers(
        &server,
        "/system/hosts",
        named(counts, "HostsListSchema", "two computers, one away"),
    )
    .await;
    answers(
        &server,
        "/agents/attention/mine",
        named(
            counts,
            "AgentsAttentionSchema",
            "three need you, two working",
        ),
    )
    .await;

    let dir = std::env::temp_dir().join(format!("intentic-mobile-counts-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (sender, events) = mpsc::channel();
    let sender = Mutex::new(sender);
    let config = Config {
        api_url: base.clone(),
        web_url: "https://app.test".into(),
        passkey_origin: None,
        secret_key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=".into(),
    };
    let core = Core::start(&dir, config, move |event| {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send(event);
        }
    })
    .unwrap();
    core.call(Request::SignInWithGoogle {
        id_token: "google-id-token".into(),
    });
    until(&events, |event| {
        matches!(
            event,
            Event::Link {
                state: LinkState::Live,
                ..
            }
        )
    });
    // Out of sight: the board on screen asks nothing of the other sandbox, and the counts wait.
    core.call(Request::WatchSandboxes { on: true });
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(asked(&server, "/agents/attention/mine").await, 0);
    assert_eq!(asked(&server, "/git/changes").await, 0);
    // Nor has the sandbox said how it runs: its rows speak git's words.
    let opened = core.call(Request::OpenSpecimen {
        agent: "cnv_read".into(),
        json: json!([{"role": "notice", "text": "Applied.", "noticeCode": {"code": "landed", "params": {}}}])
            .to_string(),
    });
    until(
        &events,
        |event| matches!(event, Event::Reply { id, .. } if *id == opened),
    );
    let row = || {
        let rows = core.conversation("cnv_read").unwrap();
        let mut rows = rows.lock().unwrap();
        rows.rendered(0).unwrap().1.text.clone()
    };
    assert!(row().contains("· Applied"), "{}", row());

    core.call(Request::Visible { visible: true });
    let wanted = BarCounts {
        // The waiting card and the automation wake held for an owner's yes.
        agents: 2,
        workspace: Some(26),
        // Two unread threads, a contact request and a contact's task held for an Allow.
        messages: Some(4),
        // Nothing of the repository's runs, but a program on one of the owner's computers does.
        running: true,
        // Every row somebody owes that the phone has words for, the messages aside: they are the Contacts tile's.
        more: 17,
        // Compared below, row by row.
        needs: Vec::new(),
        // Redesign area 3b: the computer seen through its two sides answers; the one away does not.
        live: Some(1),
        when_away: Some(WhenAway {
            carry_on: false,
            after_minutes: 30,
            defer: false,
            left_at: None,
        }),
        hands_off: true,
        // Named below.
        alerts: Vec::new(),
    };
    let seen = all(
        &events,
        &[
            &|event| matches!(event, Event::Counts { sandbox, counts } if *sandbox == open && !counts.alerts.is_empty() && BarCounts { needs: Vec::new(), alerts: Vec::new(), ..counts.clone() } == wanted),
            &|event| matches!(event, Event::Waiting { sandboxes } if !sandboxes.is_empty()),
            // (2026-12-28) The app said git's words in a hands-off sandbox, where the web says plain ones: the board and
            // the rows are said again in its words.
            &|event| matches!(event, Event::Board { cards, .. } if cards.iter().any(|card| card.kept_separate == Some(true))),
        ],
    );
    assert!(row().contains("· Accepted"), "{}", row());
    // Redesign area 3 (shell): More's "Needs you" is the daemon's list in its order, less the row only an app on a
    // computer can mend.
    let Event::Counts { counts, .. } = &seen[0] else {
        unreachable!()
    };
    let kinds: Vec<NeedsKind> = counts.needs.iter().map(|row| row.kind).collect();
    assert_eq!(
        kinds,
        [
            NeedsKind::Disk,
            NeedsKind::Gpu,
            NeedsKind::Away,
            NeedsKind::Uninstalled,
            NeedsKind::Unlinked,
            NeedsKind::CiDiskStopped,
            NeedsKind::BackupDamagedOutside,
            NeedsKind::BackupOutsideNone,
            NeedsKind::Backup,
            NeedsKind::NoAccount,
            NeedsKind::Rebuild,
            NeedsKind::Apply,
            NeedsKind::Building,
            NeedsKind::Proposal,
            NeedsKind::MovedExtension,
            NeedsKind::Extensions,
            NeedsKind::Sync,
            NeedsKind::NoRemote,
            NeedsKind::Ports,
            NeedsKind::UpdateReady,
            NeedsKind::Access,
            NeedsKind::Unread,
            NeedsKind::Contacts,
        ]
    );
    let noted: Vec<NeedsKind> = counts
        .needs
        .iter()
        .filter(|row| !row.owed)
        .map(|row| row.kind)
        .collect();
    assert_eq!(
        noted,
        [
            NeedsKind::BackupOutsideNone,
            NeedsKind::Building,
            NeedsKind::Ports,
            NeedsKind::UpdateReady
        ]
    );
    // What an agent raised, for its banner.
    let raised: Vec<&str> = counts.alerts.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(
        raised,
        ["alr_reply", "alr_deploy", "alr_failed", "alr_missed"]
    );
    let ci = &counts.needs[5];
    assert_eq!(
        (ci.subject.as_deref(), ci.detail.as_deref(), ci.bytes),
        (Some("rig"), Some("C:"), Some(48_000_000_000.0))
    );
    let Event::Waiting { sandboxes } = &seen[1] else {
        unreachable!()
    };
    assert_eq!(
        *sandboxes,
        [SandboxWaiting {
            sandbox: OTHER.into(),
            needs_you: Some(3),
            working: Some(2),
            asleep: false,
        }]
    );
    // The open sandbox is counted by its own bar, never asked here.
    assert_eq!(asked(&server, "/agents/attention/mine").await, 1);

    // Redesign area 3b: the moon says the owner is leaving. The setting is read fresh and written back with only that
    // added and nothing else sent, and the moon hears it at once.
    Mock::given(method("POST"))
        .and(path("/settings/patch"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
        .mount(&server)
        .await;
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as f64;
    let call = core.call(Request::Leave { leaving: true });
    let Event::Counts { counts, .. } = until(
        &events,
        |event| matches!(event, Event::Counts { counts, .. } if counts.when_away.as_ref().is_some_and(|away| away.left_at.is_some())),
    ) else {
        unreachable!()
    };
    assert!(counts.when_away.unwrap().left_at.unwrap() >= before);
    until(
        &events,
        |event| matches!(event, Event::Reply { id, outcome: Outcome::Done } if *id == call),
    );
    let written: Vec<Value> = server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|request| {
            request.method.as_str() == "POST" && request.url.path() == "/settings/patch"
        })
        .map(|request| serde_json::from_slice(&request.body).unwrap())
        .collect();
    let mut away =
        named("counts", "ServedSettingsSchema", "the owner at the editor")["whenAway"].clone();
    away["leftAt"] = written[0]["whenAway"]["leftAt"].clone();
    assert!(away["leftAt"].is_u64());
    assert_eq!(written, [json!({ "whenAway": away })]);
}
