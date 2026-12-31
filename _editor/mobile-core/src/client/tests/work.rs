//! Files, counts and the board, where the network or another piece of work comes between.

use super::fake::{Reply, json, refusal};
use super::*;
use crate::client::board_key;

const PART: usize = 8 * 1024 * 1024;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_large_file_goes_up_in_parts_and_a_lost_part_goes_again() {
    let mut stage = Stage::new();
    stage.live("sbx_1", &[]).await;
    let file = std::env::temp_dir().join(format!("intentic-mobile-upload-{}", std::process::id()));
    let bytes: Vec<u8> = (0..PART * 2 + 5).map(|at| b'a' + (at % 23) as u8).collect();
    std::fs::write(&file, &bytes).unwrap();
    let upload = "/sbx_1/workspace/upload";
    stage.fake.on("POST", upload, json(r#"{"ok":true}"#));
    stage.fake.once("POST", upload, refusal(503, ""));
    stage.fake.once("POST", upload, Reply::Gone);
    let sent = stage
        .call(Request::Upload {
            file: file.to_str().unwrap().into(),
            name: "../holiday.mp4".into(),
        })
        .await;
    let _ = std::fs::remove_file(&file);
    let Outcome::Uploaded { path } = sent else {
        panic!("{sent:?}");
    };
    assert!(path.ends_with("/holiday.mp4") && !path.contains(".."));
    let asked = stage.fake.asked(upload);
    let offset = |path: &str| -> usize {
        let at = path.split("offset=").nth(1).unwrap();
        at.split('&').next().unwrap().parse().unwrap()
    };
    let offsets: Vec<usize> = asked.iter().map(|asked| offset(&asked.path)).collect();
    assert_eq!(offsets, [0, 0, 0, PART, PART * 2]);
    let whole: String = asked[2..].iter().map(|asked| asked.body.as_str()).collect();
    assert!(whole.as_bytes() == bytes);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_counts_of_a_sandbox_opened_meanwhile_are_read_and_the_left_ones_are_not_shown_for_it()
{
    // The second is opened as the first one's counts are about to be read, and as they are being read.
    for asked in ["/sbx_1/events", "/sbx_1/git/changes"] {
        opened_meanwhile(asked).await;
    }
}

async fn opened_meanwhile(asked: &str) {
    let mut stage = Stage::new();
    stage.platform(&["sbx_1", "sbx_2"]);
    let changed = |files: usize| {
        let files: Vec<_> = (0..files)
            .map(|at| serde_json::json!({ "path": format!("{at}.md"), "status": "modified" }))
            .collect();
        serde_json::json!({ "repos": [{
            "repo": "root", "branch": "main", "mainBranch": "main", "conflicted": [], "staged": [],
            "unstaged": files,
        }] })
        .to_string()
    };
    for (sandbox, files) in [("sbx_1", 7), ("sbx_2", 3)] {
        stage.up(sandbox, &[]);
        // Its hello is what asks for the counts.
        stage.fake.on(
            "GET",
            format!("/{sandbox}/events"),
            streaming([r#"{"kind":"hello","workspaceId":"w1"}"#, HEARTBEAT]),
        );
        stage.fake.on(
            "GET",
            format!("/{sandbox}/git/changes"),
            Reply::Slow(Duration::from_millis(700), Box::new(json(changed(files)))),
        );
    }
    // Nothing is counted for an app that is out of sight.
    stage.done(Request::Visible { visible: true }).await;
    stage.sign_in().await;
    stage.fake.expect(asked, 1).await;
    stage
        .done(Request::OpenSandbox {
            sandbox: "sbx_2".into(),
        })
        .await;
    let counted = |event: &Event| matches!(event, Event::Counts { sandbox, counts } if sandbox == "sbx_2" && counts.workspace == Some(3));
    stage.until("the second one's counts", counted).await;
    for event in stage.during(Duration::from_millis(1000)).await {
        if let Event::Counts { sandbox, counts } = &event {
            assert!(
                sandbox == "sbx_2" && counts.workspace == Some(3),
                "{event:?}"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn answers_that_come_at_once_all_stay_on_the_board() {
    let stage = Stage::new();
    let client = stage.client;
    std::thread::scope(|threads| {
        for thread in 0..8 {
            threads.spawn(move || {
                for card in 0..25 {
                    let card = agent(&format!("cnv_{thread}_{card}"), "idle");
                    client.board_patched("sbx_1", |board| board.push(card));
                }
            });
        }
    });
    let kept: Vec<AgentSummary> = client
        .stored(|store| store.get_json(&board_key("sbx_1")))
        .unwrap_or_default();
    assert_eq!(kept.len(), 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_that_comes_before_the_kept_state_was_read_finds_it() {
    let config = Config {
        api_url: Fake::open().base,
        web_url: "https://app.test".into(),
        passkey_origin: None,
        secret_key: TEST_KEY.into(),
    };
    let store = Store::open(Path::new(":memory:"), Sealer::new(TEST_KEY).unwrap()).unwrap();
    store.put_secret("platform", "a cookie").unwrap();
    store.put("email", "ada@example.com").unwrap();
    store.put("open", "sbx_1").unwrap();
    let kept = serde_json::json!({
        "drafts": { "cnv_new": { "text": "Half a thought", "attachments": [], "since": 5 } },
        "new": "cnv_new"
    });
    store.put_json("drafts:sbx_1", &kept).unwrap();
    let client: &'static Client = Box::leak(Box::new(Client::new(config, store, Box::new(|_| {}))));
    let asked = tokio::spawn(client.handle(Request::Draft { agent: None }));
    tokio::time::sleep(Duration::from_millis(50)).await;
    client.boot();
    let outcome = asked.await.unwrap();
    assert!(
        matches!(&outcome, Outcome::Draft { words, .. } if words.text == "Half a thought"),
        "{outcome:?}"
    );
}
