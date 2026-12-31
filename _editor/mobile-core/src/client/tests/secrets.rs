//! Answers given as secrets: stored first, sent as what names them, and nothing sent where one could not be stored.

use super::fake::{Asked, Fake, Reply, json, refusal};
use super::*;
use crate::bridge::{CardAnswer, GivenSecrets, LeftAnswer, LeftKind};
use std::collections::HashMap;

const PASSWORD: &str = "correct horse battery";
const KEEP: &str = "/sbx_1/needs/secrets";
const ASIDE: &str = "/sbx_1/agents/cnv_left/left-open/set-aside";
const DOWN: &str = r#"{"code":"INTERNAL_SERVER_ERROR","message":"The store is locked."}"#;

fn asking_for(items: &[(&str, &str)]) -> AgentSummary {
    let items: Vec<serde_json::Value> = items
        .iter()
        .map(|(id, text)| serde_json::json!({"id": id, "text": text, "kind": "owner", "secret": true}))
        .collect();
    AgentSummary {
        left_open: serde_json::from_value(
            serde_json::json!({"at": 1, "run": "r1", "items": items}),
        )
        .unwrap(),
        ..agent("cnv_left", "landed")
    }
}

fn giving(answers: &[(&str, &str)]) -> Request {
    Request::AnswerLeft {
        agent: "cnv_left".into(),
        answers: answers
            .iter()
            .map(|(id, value)| LeftAnswer {
                id: id.to_string(),
                pick: None,
                words: String::new(),
                secret: Some(value.to_string()),
            })
            .collect(),
        note: None,
        attachments: Vec::new(),
        options: SendOptions::default(),
    }
}

fn stored(asked: &[Asked]) -> Vec<String> {
    let of = |asked: &Asked| {
        let sent: serde_json::Value = serde_json::from_str(&asked.body).unwrap();
        let word = |name: &str| sent[name].as_str().unwrap().to_owned();
        [word("conversationId"), word("asked"), word("value")].join(": ")
    };
    asked.iter().map(of).collect()
}

fn not_kept(outcome: &Outcome) -> bool {
    matches!(outcome, Outcome::Failed { message, code } if code.as_deref() == Some("SECRET_NOT_KEPT") && message.contains("The store is locked."))
}

fn settled() -> Reply {
    json(serde_json::to_string(&agent("cnv_left", "landed")).unwrap())
}

#[tokio::test]
async fn a_secret_is_stored_then_what_names_it_goes_and_nothing_kept_on_the_phone_holds_it() {
    let store = std::env::temp_dir().join(format!("intentic-mobile-secret-{}", std::process::id()));
    let _ = std::fs::remove_file(&store);
    let mut stage = Stage::with(Fake::open(), &store, IDLE);
    stage
        .live(
            "sbx_1",
            &[asking_for(&[("pass", "Give the database password")])],
        )
        .await;
    // Said by a daemon that keeps them, to a reader who may give one; again until it is heard, since the link is live a
    // moment before its stream is open.
    let begun = Instant::now();
    while !stage.client.takes_secrets("sbx_1") {
        assert!(begun.elapsed() < PATIENCE, "the hello was never heard");
        stage.fake.push(
            "/sbx_1/events",
            r#"{"kind":"hello","workspaceId":"w1","routes":["agents.list","needs.keepSecret"]}"#,
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let read = stage
        .call(Request::SessionFacts {
            agent: "cnv_left".into(),
        })
        .await;
    let Outcome::SessionFacts { facts: Some(facts) } = read else {
        panic!("{read:?}")
    };
    assert!(facts.secrets && facts.left.unwrap().items[0].kind == LeftKind::Secret);

    stage
        .fake
        .on("POST", KEEP, json(r#"{"name":"DATABASE_PASSWORD"}"#));
    stage.fake.on("POST", ASIDE, settled());
    // Not even in the outbox, where the message waits while nothing answers.
    stage.fake.on("POST", "/sbx_1/agent", Reply::Gone);
    let sent = stage
        .call(giving(&[("pass", &format!("  {PASSWORD} "))]))
        .await;
    assert!(
        matches!(sent, Outcome::Sent { queued: true, .. }),
        "{sent:?}"
    );
    assert_eq!(
        stored(&stage.fake.asked(KEEP)),
        [format!("cnv_left: Give the database password: {PASSWORD}")]
    );
    let messages = stage.fake.asked("/sbx_1/agent");
    assert!(
        messages[0]
            .body
            .contains("Give the database password\\n→ {{secret:DATABASE_PASSWORD}}")
    );
    let aside = stage.fake.asked(ASIDE);
    assert!(aside[0].body.contains("{{secret:DATABASE_PASSWORD}}"));
    assert!(
        messages
            .iter()
            .chain(&aside)
            .all(|one| !one.body.contains(PASSWORD))
    );
    // Its answer went, so nothing is held for another try of it.
    assert!(stage.client.secrets.lock().unwrap().is_empty());
    for ending in ["", "-wal"] {
        let mut file = store.clone().into_os_string();
        file.push(ending);
        let bytes = std::fs::read(&file).unwrap_or_default();
        assert!(
            !bytes
                .windows(PASSWORD.len())
                .any(|run| run == PASSWORD.as_bytes())
        );
    }
}

#[tokio::test]
async fn where_a_secret_cannot_be_stored_nothing_goes_and_those_that_were_are_not_stored_again() {
    let mut stage = Stage::new();
    let asked = [
        ("pass", "Give the database password"),
        ("token", "Give the release token"),
    ];
    stage.live("sbx_1", &[asking_for(&asked)]).await;
    stage.fake.on("POST", ASIDE, settled());
    stage.fake.on(
        "POST",
        "/sbx_1/agent",
        json(r#"{"delivered":"started","run":"r2"}"#),
    );
    stage.fake.holding(
        "POST",
        KEEP,
        "password",
        json(r#"{"name":"DATABASE_PASSWORD"}"#),
    );
    stage
        .fake
        .holding("POST", KEEP, "release token", refusal(500, DOWN));
    let both = || giving(&[("pass", PASSWORD), ("token", "not one")]);
    let refused = stage.call(both()).await;
    assert!(not_kept(&refused), "{refused:?}");
    assert_eq!(
        (stage.fake.count(ASIDE), stage.fake.count("/sbx_1/agent")),
        (0, 0)
    );

    // Pressed again once the store answers: only what is not there yet is stored.
    stage.fake.holding(
        "POST",
        KEEP,
        "release token",
        json(r#"{"name":"RELEASE_TOKEN"}"#),
    );
    let sent = stage.call(both()).await;
    assert!(
        matches!(sent, Outcome::Sent { queued: false, .. }),
        "{sent:?}"
    );
    assert_eq!(
        stored(&stage.fake.asked(KEEP)),
        [
            format!("cnv_left: Give the database password: {PASSWORD}"),
            "cnv_left: Give the release token: not one".to_owned(),
            "cnv_left: Give the release token: not one".to_owned(),
        ]
    );
    assert!(stage.fake.asked("/sbx_1/agent")[0].body.contains(
        "password\\n→ {{secret:DATABASE_PASSWORD}}\\n\\nGive the release token\\n→ {{secret:RELEASE_TOKEN}}"
    ));
}

#[tokio::test]
async fn a_question_answered_with_a_secret_and_one_whose_secret_could_not_be_stored_left_as_it_was()
{
    let mut stage = Stage::new();
    let mut asking = at_work("cnv_ask", "r1");
    asking.attention.question = true;
    stage.platform(&["sbx_1"]);
    stage.up("sbx_1", &[asking]);
    stage.run_head(
        "sbx_1",
        "cnv_ask",
        "r1",
        r#"[{"role":"assistant","text":"","run":"r1","question":{"requestId":"req_login","status":"pending","questions":[{"question":"Which password?","header":"Password","multiSelect":false,"secret":true,"options":[]}]}}]"#,
    );
    stage.sign_in().await;
    stage
        .until("the question on its card", |event| {
            matches!(event, Event::Board { cards, .. } if cards.len() == 1 && cards[0].ask.is_some())
        })
        .await;
    let read = stage
        .call(Request::PendingAsks {
            agent: "cnv_ask".into(),
            sandbox: None,
        })
        .await;
    assert!(
        matches!(&read, Outcome::Asks { asks, .. } if asks.len() == 1 && asks[0].card.questions[0].secret),
        "{read:?}"
    );

    let given = || Request::Answer {
        answer: CardAnswer::Question {
            request_id: "req_login".into(),
            answers: HashMap::new(),
            cancelled: false,
            secrets: Some(GivenSecrets {
                agent: "cnv_ask".into(),
                values: [("Which password?".to_owned(), PASSWORD.to_owned())].into(),
            }),
        },
        sandbox: None,
    };
    stage
        .fake
        .on("POST", "/sbx_1/agent/reply", json(r#"{"ok":true}"#));
    stage.fake.once("POST", KEEP, refusal(500, DOWN));
    let refused = stage.call(given()).await;
    assert!(not_kept(&refused), "{refused:?}");
    assert_eq!(stage.fake.count("/sbx_1/agent/reply"), 0);

    stage
        .fake
        .on("POST", KEEP, json(r#"{"name":"REGISTRY_PASSWORD"}"#));
    stage.done(given()).await;
    assert_eq!(
        stored(&stage.fake.asked(KEEP))[1],
        format!("cnv_ask: Which password?: {PASSWORD}")
    );
    let reply: serde_json::Value =
        serde_json::from_str(&stage.fake.asked("/sbx_1/agent/reply")[0].body).unwrap();
    assert_eq!(
        reply,
        serde_json::json!({"kind": "question", "requestId": "req_login", "answers": {"Which password?": ["{{secret:REGISTRY_PASSWORD}}"]}})
    );
}
