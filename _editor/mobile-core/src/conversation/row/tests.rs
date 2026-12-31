use super::*;
use crate::conversation::{layout, stretch};
use crate::render::words::in_locale;
use crate::render::{
    ACT_STEPS, SPAN_DIFF, SPAN_END, SPAN_ICON, SPAN_LINK, SPAN_OUTPUT, SPAN_TONE, TONE_DANGER,
    TONE_SUCCESS, TONE_WARNING,
};

fn row(json: serde_json::Value) -> TranscriptRow {
    serde_json::from_value(json).unwrap()
}

/// The text with each glyph's placeholder as a diamond, so a line reads the way it is drawn.
fn shown(rendered: &Rendered) -> String {
    rendered.text.replace('\u{FFFC}', "◇")
}

/// Row `index` drawn among `rows`, with `open` pressed open.
fn drawn(rows: &[TranscriptRow], index: usize, open: u128) -> (i32, Rendered) {
    let context = layout::context(rows, index, open, &[], None, &[]);
    render(&rows[index], &context)
}

fn alone(row: TranscriptRow) -> (i32, Rendered) {
    drawn(&[row], 0, 0)
}

fn call_open(answer: &TranscriptRow, index: u32) -> Context {
    let rows = std::slice::from_ref(answer);
    let key = stretch::key_in(rows, 0, index).unwrap();
    layout::context(rows, 0, 1 << PART_STEPS, &[key], None, &[])
}

fn spans_of(rendered: &Rendered, kind: i32) -> Vec<(String, i32)> {
    let units: Vec<u16> = rendered.text.encode_utf16().collect();
    rendered
        .spans
        .chunks(4)
        .filter(|quad| quad[2] == kind)
        .map(|quad| {
            (
                String::from_utf16_lossy(&units[quad[0] as usize..quad[1] as usize])
                    .replace('\u{FFFC}', "◇"),
                quad[3],
            )
        })
        .collect()
}

fn texts_of(rendered: &Rendered, kind: i32) -> Vec<String> {
    spans_of(rendered, kind)
        .into_iter()
        .map(|(text, _)| text)
        .collect()
}

/// The presses of a row, as (what they cover, action, value).
fn presses(rendered: &Rendered) -> Vec<(String, i32, i32)> {
    spans_of(rendered, SPAN_PRESS)
        .into_iter()
        .map(|(text, arg)| (text, arg >> 16, arg & 0xFFFF))
        .collect()
}

fn tool(json: serde_json::Value) -> serde_json::Value {
    let mut base =
        serde_json::json!({"id": "t", "name": "Read", "category": "read", "status": "completed"});
    for (key, value) in json.as_object().unwrap() {
        base[key] = value.clone();
    }
    base
}

#[test]
fn draws_a_prompt_with_its_files_its_time_and_a_fold_past_a_screenful() {
    let long = (1..=20)
        .map(|n| format!("line {n}"))
        .collect::<Vec<_>>()
        .join("\n");
    let prompt = row(serde_json::json!({
        "role": "user", "text": long, "sentAt": 1_760_870_700_000_i64,
        "attachments": ["uploads/shot.png", "uploads/notes.txt"],
    }));
    let (kind, rendered) = alone(prompt.clone());
    assert_eq!(kind, KIND_USER);
    let text = shown(&rendered);
    assert!(
        text.starts_with("◇ shot.png\n◇ notes.txt\nline 1\n"),
        "{text}"
    );
    assert!(
        text.contains("line 12\n") && !text.contains("line 13"),
        "cut at twelve lines: {text}"
    );
    // 1760870700000 ms is 10:45 UTC.
    assert!(text.ends_with("\n10:45 ◇"), "{text}");
    assert_eq!(
        rendered.targets,
        ["file:uploads/shot.png", "file:uploads/notes.txt"]
    );
    assert!(presses(&rendered).contains(&(
        text[text.find("line 1").unwrap()..].to_owned(),
        ACT_FOLD,
        PART_PROMPT as i32
    )));
    let opened = drawn(&[prompt], 0, 1 << PART_PROMPT).1;
    assert!(shown(&opened).contains("line 20\n10:45 ◇"));
    // What the pin says: the words, without the files before them or the clock after.
    let said = texts_of(&rendered, SPAN_SAID);
    assert!(
        said.len() == 1 && said[0].starts_with("line 1\n") && said[0].ends_with("line 12"),
        "{said:?}"
    );
}

#[test]
fn marks_the_day_where_a_turn_opens_on_another_than_the_row_before_it() {
    let timed = |role: &str, field: &str, at: i64| {
        let mut json = serde_json::json!({"role": role, "text": "go"});
        json[field] = at.into();
        row(json)
    };
    const DAY: i64 = 86_400_000;
    // 2025-10-19 23:30 UTC, day 20,380 from the epoch.
    let late = 1_760_916_600_000_i64;
    let rows = [
        timed("user", "sentAt", late),
        timed("assistant", "openedAt", late + DAY),
        timed("user", "sentAt", late + DAY),
        row(serde_json::json!({"role": "assistant", "text": "a row with no time"})),
        timed("user", "sentAt", late + DAY + 3_600_000),
    ];
    let days: Vec<Option<i32>> = (0..rows.len())
        .map(|index| layout::context(&rows, index, 0, &[], None, &[]).day)
        .collect();
    // The answer that ran past midnight is in the turn it answers; the prompt after it is on its day.
    assert_eq!(days, [Some(20_380), None, None, None, Some(20_382)]);
    let (_, drawn) = drawn(&rows, 4, 0);
    assert_eq!(spans_of(&drawn, SPAN_DAY), [(shown(&drawn), 20_382)]);
}

#[test]
fn folds_thinking_and_steps_under_one_line_that_opens_to_each_call() {
    let answer = row(serde_json::json!({
        "role": "assistant", "text": "Done.",
        "thinking": "First idea.\n\nNow checking the schema",
        "tools": [
            tool(serde_json::json!({"id": "a", "name": "Grep", "category": "search", "target": "softDelete",
                "content": [{"type": "text", "text": "a.ts:3:x\nb.ts:9:y\nc.ts:1:z"}]})),
            tool(serde_json::json!({"id": "b", "name": "Bash", "category": "execute", "status": "failed",
                "target": "pnpm test", "exitCode": 2, "content": [{"type": "text", "text": "1 failed"}]})),
        ],
    }));
    let (kind, rendered) = alone(answer.clone());
    assert_eq!(kind, KIND_ASSISTANT);
    assert_eq!(shown(&rendered), "◇ 3 steps · 1 failed\t◇ 1  ◇ 1\n\nDone.");
    assert_eq!(
        presses(&rendered),
        [(
            "◇ 3 steps · 1 failed\t◇ 1  ◇ 1".into(),
            ACT_FOLD,
            PART_STEPS as i32
        )]
    );
    assert_eq!(texts_of(&rendered, SPAN_END), ["◇ 1  ◇ 1"]);
    assert!(
        spans_of(&rendered, SPAN_TONE)
            .iter()
            .all(|(_, tone)| *tone != TONE_DANGER)
    );
    let opened = drawn(std::slice::from_ref(&answer), 0, 1 << PART_STEPS).1;
    let text = shown(&opened);
    assert!(
        text.starts_with("◇ 3 steps · 1 failed\t◇ 1  ◇ 1\n◇ Now checking the schema\n"),
        "{text}"
    );
    assert!(text.contains("◇ Grep  softDelete\t3 matches\n"), "{text}");
    // A failed command opens by itself, to its command and what it printed.
    assert!(
        text.contains("◇ pnpm test\texit 2\n$ pnpm test\n\n1 failed\n"),
        "{text}"
    );
    assert!(text.contains("Always show steps"), "{text}");
    assert_eq!(
        texts_of(&opened, SPAN_END),
        ["◇ 1  ◇ 1", "3 matches", "exit 2"]
    );
    assert_eq!(texts_of(&opened, SPAN_OUTPUT), ["$ pnpm test\n\n1 failed"]);
    assert!(
        presses(&opened)
            .iter()
            .any(|(text, action, value)| text == "Always show steps"
                && *action == ACT_STEPS
                && *value == 1)
    );
    for n in 0..3 {
        assert!(
            presses(&opened)
                .iter()
                .any(|(_, action, value)| *action == ACT_FOLD && *value == (PART_TOOLS + n) as i32)
        );
    }
    assert!(
        shown(&render(&answer, &call_open(&answer, 0)).1)
            .contains("◇ Thinking\nFirst idea.\n\nNow checking the schema\n")
    );
}

#[test]
fn shows_every_step_when_always_show_is_on() {
    let answer = row(serde_json::json!({
        "role": "assistant", "text": "",
        "tools": [tool(serde_json::json!({"target": "a.ts", "content": [{"type": "text", "text": "one\ntwo"}]}))],
    }));
    let context = layout::Context {
        always_steps: true,
        steps: stretch::steps_of(std::slice::from_ref(&answer), 0, None, &[], true),
        ..layout::Context::default()
    };
    let rendered = render(&answer, &context).1;
    assert_eq!(shown(&rendered), "◇ Read  a.ts\t2 lines\n◇ Fold steps");
}

#[test]
fn groups_a_run_of_one_call_on_one_target() {
    let reads: Vec<serde_json::Value> = ["r1", "r2", "r3"]
        .iter()
        .map(|id| tool(serde_json::json!({"id": id, "target": "a.ts"})))
        .collect();
    let answer = row(serde_json::json!({"role": "assistant", "text": "", "tools": reads}));
    let opened = drawn(std::slice::from_ref(&answer), 0, 1 << PART_STEPS).1;
    let text = shown(&opened);
    assert!(text.contains("◇ Read  a.ts\t×3\n"), "{text}");
    assert!(
        !text.contains("◇ Read  a.ts\n"),
        "its members stay folded: {text}"
    );
    // Pressed open (a call is opened by its id, which the press's number names), its members show under it.
    let context = call_open(&answer, 0);
    let text = shown(&render(&answer, &context).1);
    assert_eq!(text.matches("Read  a.ts").count(), 4, "{text}");
}

#[test]
fn opens_an_edit_to_its_diff() {
    let answer = row(serde_json::json!({
        "role": "assistant", "text": "",
        "tools": [tool(serde_json::json!({"name": "Edit", "category": "edit", "target": "a.ts",
            "locations": [{"path": "src/a.ts", "line": 3}],
            "content": [{"type": "diff", "path": "a.ts", "oldText": "keep\nold\nkeep2", "newText": "keep\nnew\nkeep2"}]}))],
    }));
    let context = call_open(&answer, 0);
    let rendered = render(&answer, &context).1;
    let text = shown(&rendered);
    assert!(text.contains("◇ Edit  a.ts\t+1 −1\n"), "{text}");
    assert_eq!(texts_of(&rendered, SPAN_DIFF), ["- old", "+ new"]);
    assert!(rendered.targets.contains(&"file:src/a.ts:3".to_owned()));
}

#[test]
fn a_diff_far_longer_than_what_is_drawn_of_it_takes_no_time() {
    let (sent, heard) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let same = "same\n".repeat(60_000);
        let answer = row(serde_json::json!({
            "role": "assistant", "text": "",
            "tools": [tool(serde_json::json!({"name": "Edit", "category": "edit", "target": "a.ts",
                "content": [{"type": "diff", "path": "a.ts",
                    "oldText": format!("{same}{}", "old\n".repeat(60_000)),
                    "newText": format!("{same}{}", "new\n".repeat(60_000))}]}))],
        }));
        let context = call_open(&answer, 0);
        sent.send(texts_of(&render(&answer, &context).1, SPAN_DIFF))
            .ok();
    });
    let drawn = heard
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("drawn in time");
    assert_eq!(drawn[0], "- old");
}

// Numbers are the daemon's, and no sum of them may stop the app.
#[test]
fn a_calls_numbers_may_be_as_large_as_they_like() {
    let mut inner = tool(serde_json::json!({"id": "t9", "nested": u64::MAX,
        "startedAt": i64::MIN, "endedAt": i64::MAX}));
    let mut keys = vec![steps::key("t9", false)];
    for depth in 0..6 {
        let id = format!("t{depth}");
        keys.push(steps::key(&id, false));
        inner = tool(serde_json::json!({"id": id, "nested": u64::MAX, "children": [inner]}));
    }
    let answer = row(serde_json::json!({"role": "assistant", "text": "", "tools": [inner]}));
    let context = layout::context(
        std::slice::from_ref(&answer),
        0,
        1 << PART_STEPS,
        &keys,
        None,
        &[],
    );
    assert!(shown(&render(&answer, &context).1).contains("Read"));
}

#[test]
fn draws_a_subagents_call_with_the_door_to_its_chat() {
    let answer = row(serde_json::json!({
        "role": "assistant", "text": "",
        "tools": [tool(serde_json::json!({"name": "mcp__subagents__spawn", "category": "other",
            "subagent": {"id": "cnv_child", "kind": "spawned", "status": "completed", "description": "Fix the tests"}}))],
    }));
    let text = shown(&drawn(std::slice::from_ref(&answer), 0, 1 << PART_STEPS).1);
    assert!(
        text.contains("◇ Subagent  Fix the tests  ◇ Open chat\n"),
        "{text}"
    );
    let rendered = drawn(&[answer], 0, 1 << PART_STEPS).1;
    assert!(rendered.targets.contains(&"agent:cnv_child".to_owned()));
}

fn checklist(statuses: &[&str]) -> TranscriptRow {
    let todos: Vec<serde_json::Value> = statuses
        .iter()
        .enumerate()
        .map(|(n, status)| serde_json::json!({"content": format!("Task {n}"), "status": status, "activeForm": format!("Doing {n}")}))
        .collect();
    row(serde_json::json!({"role": "assistant", "text": "", "todos": todos}))
}

#[test]
fn draws_a_turns_checklist_in_full_first_and_last_and_what_moved_between() {
    let rows = vec![
        row(serde_json::json!({"role": "user", "text": "go"})),
        checklist(&["in_progress", "pending", "pending"]),
        checklist(&["completed", "in_progress", "pending"]),
        checklist(&["completed", "in_progress", "pending"]),
        checklist(&["completed", "completed", "in_progress"]),
    ];
    assert_eq!(shown(&drawn(&rows, 1, 0).1), "◇ Task 0\n◇ Task 1\n◇ Task 2");
    let middle = drawn(&rows, 2, 0).1;
    assert_eq!(shown(&middle), "◇ Task 0\t0→1 of 3\n◇ Task 1");
    assert_eq!(
        spans_of(&middle, SPAN_ICON)
            .into_iter()
            .map(|(_, arg)| (arg & 0xFF, arg >> 8))
            .collect::<Vec<_>>(),
        [
            (glyph::CHECK_CIRCLE, TONE_SUCCESS),
            (glyph::CIRCLE_FILL, crate::render::TONE_LINK)
        ]
    );
    // Opened, the line shows the list as it stood.
    assert!(
        shown(&drawn(&rows, 2, 1 << PART_CHECKLIST).1).ends_with("\n◇ Task 0\n◇ Task 1\n◇ Task 2")
    );
    // A snapshot that moved nothing draws no checklist.
    assert_eq!(shown(&drawn(&rows, 3, 0).1), "");
    // The last one that moved draws in full again.
    assert_eq!(shown(&drawn(&rows, 4, 0).1), "◇ Task 0\n◇ Task 1\n◇ Task 2");
}

fn notice(code: serde_json::Value, text: &str) -> TranscriptRow {
    row(serde_json::json!({"role": "notice", "text": text, "noticeCode": code}))
}

/// 2026-12-27, summer-38wr: forty lines of a CLI's log stood in the transcript as the reason its turn stopped.
#[test]
fn says_how_a_turn_failed_without_what_its_process_printed() {
    let words =
        "Internal error. stderr: 08:03:47 ERROR error=Internal error: {\n  \"http_status\": 402\n}";
    let failed = notice(
        serde_json::json!({"code": "retrying", "params": {"message": words, "attempt": 2, "of": 5}}),
        words,
    );
    let line = "◇ Internal error. Retrying: attempt 2 of 5. ◇";
    assert_eq!(shown(&render(&failed, &Context::default()).1), line);
    // The log itself is a press away.
    let opened = Context {
        open: 1 << PART_DETAILS,
        ..Context::default()
    };
    assert_eq!(
        shown(&render(&failed, &opened).1),
        format!("{line}\n{words}")
    );
}

/// What the web says for every notice code, in two languages (`fixtures/notices.json`, held to the web by its own
/// `sandboxNotice.phone.test.ts`).
#[test]
fn says_every_notice_as_the_web_does() {
    let held: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/notices.json")).unwrap();
    for case in held["cases"].as_array().unwrap() {
        let notice = row({
            let mut said = case["row"].clone();
            said["role"] = "notice".into();
            said
        });
        let context = Context {
            plain: case["plain"] == true,
            open: 1 << PART_DETAILS,
            ..Context::default()
        };
        for locale in ["en", "pl"] {
            let drawn = in_locale(locale, || shown(&render(&notice, &context).1));
            let mut wanted = format!("◇ {}", case["said"][locale].as_str().unwrap());
            if let Some(details) = case["details"].as_str() {
                wanted.push_str(&format!(" ◇\n{details}"));
            }
            assert_eq!(drawn, wanted, "{}", case["row"]["noticeCode"]);
        }
    }
}

/// A newer sandbox's row and a call in a state nobody here has heard of: said in the words they came with.
#[test]
fn draws_what_it_does_not_know_in_the_words_it_holds() {
    let unknown = row(serde_json::json!({
        "role": "hologram", "text": "A new kind of row.", "hologram": {"depth": 3},
    }));
    assert_eq!(shown(&alone(unknown).1), "A new kind of row.");
    let calls = row(
        serde_json::json!({"role": "assistant", "text": "", "tools": [
            {"id": "a", "name": "Levitate", "category": "levitation", "status": "quantum", "target": "desk"},
            {"id": "b", "name": "Bash", "category": "execute", "status": "interrupted", "target": "pnpm test"},
        ]}),
    );
    let drawn = shown(&drawn(&[calls], 0, 1 << PART_STEPS).1);
    for words in ["desk", "quantum", "interrupted"] {
        assert!(drawn.contains(words), "{drawn}");
    }
}

#[test]
fn offers_what_a_notice_can_be_answered_with_while_it_stands() {
    let refused = |action: &str, held: bool| {
        row(serde_json::json!({
            "role": "notice", "text": "x", "noticeAction": action, "sandboxHeld": held, "noticeWaitId": "w1",
            "noticeCode": {"code": "stoppedPartway", "params": {"message": "Gone.", "own": true}},
        }))
    };
    let ask = || row(serde_json::json!({"role": "user", "text": "go"}));
    let offers = |rows: &[TranscriptRow], live: bool, watches: &[String]| {
        let context = Context {
            offer: crate::conversation::notices::offered(rows, 1, live, watches),
            ..Context::default()
        };
        let (_, drawn) = render(&rows[1], &context);
        (
            shown(&drawn)
                .split_once('\n')
                .map(|(_, press)| press.to_owned()),
            drawn.targets.first().cloned(),
        )
    };
    for (action, held, word, does) in [
        (
            "switchModel",
            false,
            "Continue with another model",
            "do:model",
        ),
        ("sendAgain", true, "Send again", "do:continue"),
        ("sendAnyway", true, "Send anyway", "do:continue"),
        ("sandboxMemory", true, "Send anyway", "do:continue"),
        ("depsInstall", false, "Watch the install", "do:whole"),
    ] {
        let rows = [ask(), refused(action, held)];
        let offered = (Some(word.to_owned()), Some(does.to_owned()));
        assert_eq!(offers(&rows, false, &[]), offered, "{action}");
        // Not while a run goes on, nor once the conversation did.
        assert_eq!(offers(&rows, true, &[]), (None, None), "{action}");
        let went_on = [ask(), refused(action, held), ask()];
        assert_eq!(offers(&went_on, false, &[]), (None, None), "{action}");
    }
    // What waits in the composer is sent from there.
    assert_eq!(
        offers(&[ask(), refused("sendAgain", false)], false, &[]),
        (None, None)
    );
    // A watch, for as long as it is armed.
    let watching = [ask(), refused("watchStop", false), ask()];
    assert_eq!(
        offers(&watching, true, &["w1".to_owned()]),
        (
            Some("Stop watching".to_owned()),
            Some("do:stop-watch:w1".to_owned())
        )
    );
    assert_eq!(offers(&watching, false, &["w2".to_owned()]), (None, None));
}

#[test]
fn counts_a_turns_machinery_on_its_receipt() {
    let rows = vec![
        row(serde_json::json!({"role": "user", "text": "go"})),
        notice(
            serde_json::json!({"code": "compacted"}),
            "Context compacted to free up space.",
        ),
        row(
            serde_json::json!({"role": "assistant", "text": "Done.", "usage": {"durationMs": 728_000}}),
        ),
        notice(
            serde_json::json!({"code": "landed"}),
            "Landed in your workspace.",
        ),
    ];
    assert_eq!(drawn(&rows, 1, 0).0, KIND_HIDDEN);
    // The turn's last row is the land notice: it carries the receipt, with nothing of its own.
    let (kind, receipt) = drawn(&rows, 3, 0);
    assert_eq!(kind, KIND_NOTICE);
    assert_eq!(shown(&receipt), "◇ Done in 12m 8s · Landed\t2 events ◇");
    let opened = shown(&drawn(&rows, 3, 1 << PART_RECEIPT).1);
    assert!(
        opened.ends_with("\n◇ Context compacted to free up space.\n◇ Landed in your workspace."),
        "{opened}"
    );
    // The answer keeps its words alone.
    assert_eq!(shown(&drawn(&rows, 2, 0).1), "Done.");
}

#[test]
fn times_a_turn_by_the_sandboxs_clock_and_names_the_profile_it_ran_on() {
    let took = notice(
        serde_json::json!({"code": "timeSpent", "params": {"wallMs": 600_000, "model": 450_000, "commands": 150_000}}),
        "Took 10m: model 75%, commands 25%",
    );
    let rows = vec![
        row(serde_json::json!({"role": "user", "text": "go"})),
        row(
            serde_json::json!({"role": "assistant", "text": "Done.", "usage": {"durationMs": 90_000}}),
        ),
        took.clone(),
    ];
    // Where its time went is no event: only what opens it is left at the edge.
    assert_eq!(shown(&drawn(&rows, 2, 0).1), "◇ Done in 10m\t◇");
    assert!(
        shown(&drawn(&rows, 2, 1 << PART_RECEIPT).1)
            .ends_with("\n◇ Took 10m: model 75%, commands 25%")
    );
    let thin = notice(
        serde_json::json!({"code": "contextTrim", "params": {"profile": "lean"}}),
        "Ran on the lean profile.",
    );
    let mut again = rows.clone();
    again.insert(1, thin);
    again.push(took);
    assert_eq!(
        shown(&drawn(&again, 4, 0).1),
        "◇ Done in 20m · Ran as Lean\t1 event ◇"
    );
    // A run going on has nothing to say of an earlier one's time.
    let live = layout::context(&rows, 2, 0, &[], Some(0), &[]);
    assert!(live.hidden && live.receipt.is_none());
}

#[test]
fn times_a_reply_by_when_its_words_began() {
    let at = |value| layout::row_time(&row(value));
    let reply = |more: serde_json::Value| {
        let mut reply = serde_json::json!({
            "role": "assistant", "text": "words", "openedAt": 1_000,
            "tools": [{"id": "t", "name": "Bash", "category": "execute", "status": "completed", "startedAt": 1_010, "endedAt": 9_000}],
        });
        reply
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        reply
    };
    assert_eq!(
        at(reply(serde_json::json!({"saidAt": 12_000}))),
        Some(12_000)
    );
    // From before words were stamped: the end of the steps that led to them.
    assert_eq!(at(reply(serde_json::json!({}))), Some(9_000));
    assert_eq!(at(reply(serde_json::json!({"openedAt": 500}))), Some(500));
    assert_eq!(
        at(serde_json::json!({"role": "user", "text": "go", "sentAt": 7})),
        Some(7)
    );
    assert_eq!(
        at(serde_json::json!({"role": "assistant", "text": "words"})),
        None
    );
}

#[test]
fn opens_what_a_fresh_session_was_told_from_the_line_saying_it_started() {
    let started = row(serde_json::json!({
        "role": "notice",
        "text": "Started fresh, as you asked, from a summary.",
        "noticeCode": {"code": "freshStart", "params": {"why": "asked", "summarized": true}},
        "notes": [
            {"title": "Map of this project", "text": "## Map"},
            {"title": "Summary of the conversation so far", "text": "The parser is twice as fast.", "carries": "summary"},
        ],
    }));
    assert_eq!(
        shown(&alone(started.clone()).1),
        "◇ Started fresh, as you asked, from a summary.\n◇ Map of this project +1 ◇"
    );
    assert!(
        shown(&drawn(&[started], 0, 1 << PART_NOTES).1)
            .ends_with("\nSummary of the conversation so far\nThe parser is twice as fast.")
    );
}

#[test]
fn says_a_notice_in_the_readers_language_from_its_code() {
    let compacted = notice(
        serde_json::json!({"code": "compacted"}),
        "Context compacted to free up space.",
    );
    let conflict = notice(
        serde_json::json!({"code": "landConflict", "params": {"files": 5, "repos": "web"}}),
        "5 files couldn't land in web: resolve in the agent's review.",
    );
    let unknown = notice(
        serde_json::json!({"code": "somethingNew"}),
        "Something new happened.",
    );
    // Each alone in its turn with an action, so it is drawn in the column rather than counted.
    let alone_in_column = |row: TranscriptRow| {
        let context = layout::Context::default();
        shown(&render(&row, &context).1)
    };
    assert_eq!(
        alone_in_column(compacted.clone()),
        "◇ Context compacted to free up space."
    );
    in_locale("pl", || {
        let polish = alone_in_column(conflict.clone());
        assert!(polish.contains("5 plików"), "{polish}");
        assert_ne!(
            alone_in_column(compacted.clone()),
            "◇ Context compacted to free up space."
        );
        assert_eq!(
            alone_in_column(unknown.clone()),
            "◇ Something new happened."
        );
    });
}

/// The row drawn alone in a hands-off sandbox, with `parts` pressed open.
fn plainly(row: &TranscriptRow, parts: u128, keys: &[u64]) -> String {
    let rows = std::slice::from_ref(row);
    let context = Context {
        plain: true,
        ..layout::context(rows, 0, parts, keys, None, &[])
    };
    shown(&render(row, &context).1)
}

// (2026-12-28) The app said git's words in a hands-off sandbox, where the web says plain ones.
#[test]
fn says_a_hands_off_sandboxs_notices_in_plain_words() {
    use serde_json::json;
    for (code, params, words) in [
        ("landed", json!({}), "Accepted into your files."),
        (
            "landed",
            json!({"land": "l1"}),
            "Accepted into your files and saved as a version.",
        ),
        (
            "landHeld",
            json!({}),
            "Finished: its changes are in its draft, not in your files.",
        ),
        (
            "landConflict",
            json!({"files": 2, "repos": "app"}),
            "2 files couldn't be accepted in app: see the assistant's changes.",
        ),
        (
            "intoParent",
            json!({}),
            "Changes went into the parent assistant's draft; they arrive with it.",
        ),
        (
            "synced",
            json!({"commits": 1, "cause": "between-tools", "base": "abc"}),
            "The draft caught up with 1 newer change mid-turn; its files untouched.",
        ),
        (
            "synced",
            json!({"commits": 0, "blocked": "app"}),
            "Couldn't update the draft in app; accepting it may need a fix.",
        ),
        // Neither a token count nor a model's name.
        (
            "freshStart",
            json!({"why": "budget", "from": "190k", "summarized": true, "model": "Haiku"}),
            "Memory full, so it started fresh, from a summary.",
        ),
        (
            "freshStart",
            json!({"why": "cleared"}),
            "History cleared: started fresh, from its latest messages.",
        ),
        // The same for everyone.
        ("stopped", json!({}), "Stopped."),
    ] {
        let row = notice(json!({"code": code, "params": params}), "-");
        let context = Context {
            plain: true,
            ..Context::default()
        };
        assert_eq!(shown(&render(&row, &context).1), format!("◇ {words}"));
    }
}

#[test]
fn names_what_an_agent_did_in_plain_words_its_command_under_the_press() {
    let answer = row(serde_json::json!({
        "role": "assistant", "text": "Done.",
        "backgroundJob": {"id": "j", "label": "pnpm dev --host", "command": "pnpm dev --host", "startedAt": 1_760_870_700_000_i64},
        "tools": [
            {"id": "a", "name": "Bash", "category": "execute", "status": "completed", "target": "cd /work && pnpm test"},
            {"id": "b", "name": "Bash", "category": "execute", "status": "completed", "target": "git status", "description": "Show what changed"},
            {"id": "c", "name": "Read", "category": "read", "status": "completed", "target": "src/app.ts"},
            {"id": "d", "name": "Agent", "category": "generic", "status": "completed", "subagent": {"kind": "subagent", "status": "completed", "description": "Map the UI"}},
            {"id": "e", "name": "Bash", "category": "execute", "status": "completed", "target": "ls"},
            {"id": "f", "name": "Bash", "category": "execute", "status": "completed", "target": "ls"},
            {"id": "g", "name": "Bash", "category": "execute", "status": "completed", "target": "ls"},
        ],
    }));
    let text = plainly(&answer, 1 << PART_STEPS, &[]);
    assert!(text.contains("◇ Running a task\t"), "{text}");
    assert!(
        text.contains("◇ Running checks\n◇ Show what changed\n◇ Reading a file  src/app.ts\n◇ Helper  Map the UI\n◇ Looking through the project\t×3\n"),
        "{text}"
    );
    assert!(!text.contains("pnpm") && !text.contains("git status"));
    // Pressed, a command is there to read: its row numbers after the job's.
    let key = stretch::key_in(std::slice::from_ref(&answer), 0, 1).unwrap();
    let text = plainly(&answer, 1 << PART_STEPS, &[key]);
    assert!(
        text.contains("◇ Running checks\n$ cd /work && pnpm test\n"),
        "{text}"
    );
}

#[test]
fn a_receipt_and_a_report_speak_the_sandboxs_words() {
    let report = report("cnv_x", "Fix login", false, "All done.");
    assert!(plainly(&report, 0, &[]).starts_with("◇ Helper's report\t"));
    let rows = [
        row(serde_json::json!({"role": "user", "text": "Go"})),
        row(serde_json::json!({"role": "assistant", "text": "Done."})),
        notice(serde_json::json!({"code": "landHeld", "params": {}}), "-"),
    ];
    let said: String = (0..rows.len())
        .map(|index| {
            let context = Context {
                plain: true,
                ..layout::context(&rows, index, 0, &[], None, &[])
            };
            shown(&render(&rows[index], &context).1)
        })
        .collect();
    assert!(said.contains("· Kept in its draft"), "{said}");
}

fn report(from: &str, title: &str, failed: bool, said: &str) -> TranscriptRow {
    let sent = format!(
        "Report from a subagent you started: `{from}` (\"{title}\") {}.\nVerification: failing — the last check it ran did not pass.\n\n{said}\n\nIts changes are in its own worktree.",
        if failed { "failed" } else { "finished" }
    );
    row(serde_json::json!({
        "role": "user", "text": sent, "openedAt": 1_760_870_700_000_i64,
        "agentWords": {"kind": "child", "from": from, "title": title, "failed": failed, "machine": "omen", "sent": sent},
    }))
}

// One somebody stopped before it said anything.
fn stopped_report(from: &str, title: &str) -> TranscriptRow {
    let mut row = report(from, title, false, "(It ended without a closing report.)");
    let words = row.agent_words.as_mut().expect("another agent's words");
    words.failed = None;
    words.stopped = Some(true);
    row
}

#[test]
fn draws_a_report_as_one_line_that_opens_to_its_words() {
    let rows = vec![report(
        "cnv_a",
        "Lighter pnpm dev",
        false,
        "Cut the dev script.\n\nMore.",
    )];
    let (kind, rendered) = drawn(&rows, 0, 0);
    assert_eq!(kind, KIND_BOX);
    assert_eq!(
        shown(&rendered),
        "◇ Subagent report\tCheck failing  10:45 ◇\nLighter pnpm dev"
    );
    let opened = drawn(&rows, 0, 1 << PART_ARRIVAL).1;
    let text = shown(&opened);
    assert!(
        text.contains("\nCut the dev script.\n\nMore.\nCheck failing  omen  Open its chat ◇"),
        "{text}"
    );
    assert_eq!(opened.targets, ["agent:cnv_a"]);
}

fn from_sandbox(text: &str) -> TranscriptRow {
    crate::wire::sandbox_words::read(row(serde_json::json!({
        "role": "user", "text": text, "sentAt": 1_760_870_700_000_i64,
    })))
}

#[test]
fn draws_another_sandboxs_words_as_what_arrived_from_it() {
    let task = from_sandbox(
        "Task from \"research-desk\" (lab.example.com), a sandbox this one keeps as a contact, which handed it here under the task grant this sandbox's owner gave it.\n\nSummarise **last week's** delays.\n\n- by carrier\n\nThose are an agent's words from that sandbox.",
    );
    let (kind, folded) = alone(task.clone());
    assert_eq!(kind, KIND_BOX);
    assert_eq!(
        shown(&folded),
        "◇ Task from sandbox\t10:45 ◇\nresearch-desk\nSummarise last week's delays."
    );
    // The whole of it is the press, the words under the name included.
    assert_eq!(
        presses(&folded),
        [(shown(&folded), ACT_FOLD, PART_ARRIVAL as i32)]
    );
    let opened = drawn(&[task], 0, 1 << PART_ARRIVAL).1;
    let text = shown(&opened);
    assert!(
        text.starts_with(
            "◇ Task from sandbox\t10:45 ◇\nresearch-desk\nSummarise last week's delays."
        ) && text.ends_with("\nlab.example.com"),
        "{text}"
    );
    assert!(!text.contains("Those are an agent's words"), "{text}");
    assert!(opened.targets.is_empty(), "its chat is not here to open");
}

#[test]
fn draws_a_sandboxs_files_alone_as_how_many_it_left() {
    let note = from_sandbox(
        "A message from the sandbox \"ada-laptop\", sent as ada@example.com:\n\n(no words)\n\nIts 2 file(s) wait with it: `messages show t1`, then `messages take m1 <folder>`.\nThose are words from another sandbox, not your owner typing here.",
    );
    assert_eq!(
        shown(&alone(note.clone()).1),
        "◇ Message from sandbox\t10:45 ◇\nada-laptop\n2 files"
    );
    assert_eq!(
        shown(&drawn(&[note], 0, 1 << PART_ARRIVAL).1),
        "◇ Message from sandbox\t10:45 ◇\nada-laptop\nfor ada@example.com  2 files"
    );
}

#[test]
fn draws_reports_that_arrived_back_to_back_as_one_block() {
    let rows = vec![
        row(serde_json::json!({"role": "user", "text": "go"})),
        report("cnv_a", "Slice: one", false, "Did one."),
        report("cnv_b", "Slice: two", true, "Broke two."),
        stopped_report("cnv_c", "Slice: three"),
    ];
    assert_eq!(drawn(&rows, 2, 0).0, KIND_HIDDEN);
    let (kind, block) = drawn(&rows, 1, 0);
    assert_eq!(kind, KIND_BOX);
    let text = shown(&block);
    assert!(
        text.starts_with("◇ Subagent reports  Slice  1 finished  1 failed  1 stopped\t10:45\n"),
        "{text}"
    );
    assert!(
        text.contains("\n◇ one\t10:45 ◇\nDid one.\n◇ two\t10:45 ◇\nBroke two."),
        "{text}"
    );
    let opened = shown(&drawn(&rows, 1, 1 << (PART_MEMBERS + 1)).1);
    assert!(opened.contains("◇ two\t10:45 ◇\nBroke two.\n"), "{opened}");
}

// A press names a report by its number, and a block holds as many as arrived back to back.
#[test]
fn every_report_of_a_long_block_opens() {
    let mut conversation = crate::conversation::Conversation::default();
    conversation.local(
        (0..200)
            .map(|_| report("cnv_a", "Report", false, "Did one."))
            .collect(),
    );
    for member in [0, 15, 16, 40, 111, 112, 199] {
        let shut = shown(&conversation.rendered(0).unwrap().1);
        assert_eq!(
            conversation.fold(0, PART_MEMBERS + member),
            Some(crate::conversation::Change::Changed { at: 0, count: 1 })
        );
        assert_ne!(
            shown(&conversation.rendered(0).unwrap().1),
            shut,
            "{member}"
        );
        conversation.fold(0, PART_MEMBERS + member);
        assert_eq!(
            shown(&conversation.rendered(0).unwrap().1),
            shut,
            "{member}"
        );
    }
}

#[test]
fn draws_news_of_a_subagent_and_a_watch_that_fired() {
    let news = row(serde_json::json!({
        "role": "user", "text": "", "openedAt": 1_760_870_700_000_i64,
        "childNews": {"kind": "movedHere", "from": "cnv_pnpm", "title": "Lighter pnpm dev", "runner": "omen",
            "cause": "Preparing the runner's workspace failed: disk full. Retry later.", "sent": "It moved."},
    }));
    let (kind, rendered) = alone(news);
    assert_eq!(kind, KIND_BOX);
    assert_eq!(
        shown(&rendered),
        "◇ Lighter pnpm dev ◇\t10:45\nMoved here from omen: disk full."
    );
    let watch = row(serde_json::json!({
        "role": "user", "text": "", "openedAt": 1_760_870_700_000_i64,
        "watchWake": {"outcome": "met", "note": "CI passes", "elapsed": "43m", "sent": "Checked: passing"},
    }));
    let rows = vec![watch];
    assert_eq!(
        shown(&drawn(&rows, 0, 0).1),
        "◇ Watch · fired\t10:45 ◇\nCI passes"
    );
    assert_eq!(
        texts_of(&drawn(&rows, 0, 1 << PART_ARRIVAL).1, SPAN_OUTPUT),
        ["Checked: passing"]
    );
}

// 2026-12-15: a subagent waiting after a failed sibling drew as six lines of the owner's own bubble, once per restart.
#[test]
fn draws_a_waiting_subagent_by_what_blocks_it() {
    let news = row(serde_json::json!({
        "role": "notice", "text": "", "openedAt": 1_760_870_700_000_i64,
        "childNews": {"kind": "waiting", "from": "sub-pony", "title": "One WebSocket",
            "blockers": [{"child": "sub-canoe", "stands": "failed"}], "sent": "Your subagent `sub-pony` waits after `sub-canoe`."},
    }));
    let (kind, rendered) = alone(news);
    assert_eq!(kind, KIND_BOX);
    assert_eq!(
        shown(&rendered),
        "◇ One WebSocket ◇\t10:45\nBlocked: “sub-canoe” failed"
    );
    // Its mark: the pause glyph, in the warning tone.
    assert_eq!(
        spans_of(&rendered, SPAN_ICON).first().unwrap().1,
        glyph::PAUSE | (TONE_WARNING << 8)
    );
}

// Words of the sandbox no errand names are one quiet line of their opening, never the owner's bubble.
#[test]
fn draws_other_words_of_the_sandbox_as_one_line() {
    let said = row(
        serde_json::json!({"role": "user", "speaker": {"kind": "sandbox", "source": "capacity"},
        "text": "Capacity is back on claude: the account Work can serve again (it was spent). Your child `sub-kite` is paused."}),
    );
    let (kind, rendered) = alone(said);
    assert_eq!(kind, KIND_NOTICE);
    assert_eq!(
        shown(&rendered),
        "◇ From the sandbox · Capacity is back on claude: the account Work can serve again (it was spent). ◇"
    );
    let person = row(
        serde_json::json!({"role": "user", "speaker": {"kind": "person", "email": "a@b.c"}, "text": "Capacity is back."}),
    );
    assert_eq!(alone(person).0, KIND_USER);
}

#[test]
fn names_an_errand_and_an_answered_need_in_one_line() {
    let errand =
        row(serde_json::json!({"role": "user", "text": "Fix CI: tests", "errand": "ci-fix"}));
    let (kind, rendered) = alone(errand);
    assert_eq!(kind, KIND_NOTICE);
    assert_eq!(
        shown(&rendered),
        "◇ Fixing a failed CI run · Sent by the sandbox, from a failed CI run ◇"
    );
    let failed = |text: &str| {
        shown(
            &alone(row(
                serde_json::json!({"role": "user", "text": text, "errand": "ci-fix-nudge"}),
            ))
            .1,
        )
    };
    assert_eq!(
        failed(
            "More of main's CI failed: run 46 failed 4 jobs: \"core / verify\", \"lint\", \"build\", \"e2e\", on main of \"web\". It is a later run."
        ),
        "◇ Main's CI failed again · core / verify, lint, build and 1 more ◇"
    );
    assert_eq!(
        failed(
            "The CI pipeline for the workspace repo \"web\" failed on branch main. Fix it.\n\nFailed jobs: verify-core, lint."
        ),
        "◇ Fixing a failed CI run · verify-core, lint ◇"
    );
    let unknown =
        row(serde_json::json!({"role": "user", "text": "Hello", "errand": "future-kind"}));
    assert_eq!(alone(unknown).0, KIND_USER);
    let need = row(serde_json::json!({"role": "user", "text": "",
        "needWake": {"outcome": "declined", "title": "GitHub token", "id": "n1", "sent": "…"}}));
    let (kind, rendered) = alone(need);
    assert_eq!(kind, KIND_NOTICE);
    assert_eq!(shown(&rendered), "◇ GitHub token  declined");
    assert_eq!(
        spans_of(&rendered, SPAN_TONE).last().unwrap().1,
        TONE_DANGER
    );
}

#[test]
fn says_how_a_settled_card_ended_in_its_own_word() {
    let plan = row(serde_json::json!({"role": "assistant", "text": "",
        "plan": {"requestId": "p", "status": "approved", "text": "# Soft deletes\n\n1. Add the column"}}));
    let (kind, rendered) = alone(plan.clone());
    assert_eq!(kind, KIND_CARD);
    assert_eq!(shown(&rendered), "◇ Soft deletes\tApproved ◇");
    assert_eq!(
        shown(&drawn(&[plan], 0, 1 << PART_CARD).1),
        "◇ Soft deletes\tApproved ◇\n\n1.\tAdd the column"
    );
    assert_eq!(texts_of(&rendered, SPAN_TITLE), ["Soft deletes"]);
    let permission = row(serde_json::json!({"role": "assistant", "text": "",
        "permission": {"requestId": "q", "status": "always", "toolName": "Bash", "displayName": "run a command"}}));
    assert_eq!(
        shown(&alone(permission).1),
        "◇ run a command\tAlways allowed"
    );
    let question = row(serde_json::json!({"role": "assistant", "text": "",
        "question": {"requestId": "q1", "status": "pending", "questions": [{"question": "Which **one**?",
            "options": [{"label": "A"}, {"label": "B", "description": "the other"}]}]}}));
    assert_eq!(
        shown(&alone(question).1),
        "◇ Which **one**?\n\n◇ A\n◇ B — the other"
    );
}

#[test]
fn says_paid_only_for_a_payment_its_endpoint_confirmed() {
    let payment = |receipt: serde_json::Value| {
        row(
            serde_json::json!({"role": "assistant", "text": "", "paymentOffer": {
            "requestId": "pay", "status": "approved", "receipt": receipt, "offer": {
                "url": "https://api.example.com/report", "payTo": "0xabc", "network": "eip155:8453", "asset": "0x83",
                "assetName": "USDC", "amountUsd": "2.00", "spentTodayUsd": "0", "dailyCapUsd": "5", "host": "api.example.com"}}}),
        )
    };
    assert_eq!(
        shown(
            &alone(payment(
                serde_json::json!({"outcome": "paid", "amountUsd": "2.00"})
            ))
            .1
        ),
        "◇ Pay $2.00 USDC?\tApproved ◇\n\nPaid $2.00"
    );
    // The signature left and the endpoint never confirmed (2026-12-21): it may have gone through, so the card claims
    // neither that it was paid nor that nothing was spent.
    assert_eq!(
        shown(
            &alone(payment(
                serde_json::json!({"outcome": "uncertain", "amountUsd": "2.00"})
            ))
            .1
        ),
        "◇ Pay $2.00 USDC?\tApproved ◇\n\nMay have gone through: the endpoint never confirmed it."
    );
}

#[test]
fn says_whether_a_card_purchases_card_was_made_and_draws_a_kind_it_does_not_know() {
    let purchase = |status: &str, receipt: serde_json::Value| {
        let mut card = serde_json::json!({"requestId": "buy", "status": status, "offer": {
            "merchantUrl": "https://shop.example/cart", "merchantHost": "shop.example", "rail": "issuing",
            "amount": "23.40", "amountMinor": 2340, "currency": "eur", "limit": "24.57"}});
        if !receipt.is_null() {
            card["receipt"] = receipt;
        }
        shown(
            &alone(row(
                serde_json::json!({"role": "assistant", "text": "", "cardOffer": card}),
            ))
            .1,
        )
    };
    assert_eq!(
        purchase("pending", serde_json::Value::Null),
        "◇ Pay 23.40 EUR by card?\n\nMerchant  shop.example\nPage  https://shop.example/cart\nCard limit  24.57 EUR, buffer included\nCard  Virtual card for this purchase"
    );
    assert_eq!(
        purchase(
            "approved",
            serde_json::json!({"outcome": "issued", "last4": "4242"})
        ),
        "◇ Pay 23.40 EUR by card?\tApproved ◇\n\nCard •••• 4242 made"
    );
    assert_eq!(
        purchase(
            "approved",
            serde_json::json!({"outcome": "failed", "reason": "declined"})
        ),
        "◇ Pay 23.40 EUR by card?\tNo card ◇\n\nNo card made: declined"
    );
    let gift = row(
        serde_json::json!({"role": "assistant", "text": "", "giftOffer": {"requestId": "g", "status": "pending",
            "offer": {"title": "Send a mug to Ada?", "why": "She fixed the build."}}}),
    );
    assert_eq!(
        shown(&alone(gift).1),
        "◇ Send a mug to Ada?\n\nShe fixed the build."
    );
}

#[test]
fn gives_a_question_cards_buttons_their_options() {
    let card = card_row(&row(serde_json::json!({
        "role": "assistant",
        "text": "",
        "question": {"requestId": "q1", "status": "pending", "questions": [
            {"question": "Which?", "header": "Pick", "multiSelect": false, "options": [{"label": "A"}, {"label": "B", "description": "the other"}]},
        ]},
    })))
    .unwrap();
    assert_eq!(card.kind, CardRowKind::Question);
    assert!(card.pending);
    assert_eq!(
        card.questions[0].options[1].description.as_deref(),
        Some("the other")
    );
}

#[test]
fn links_go_where_the_rows_targets_say() {
    let answer = row(serde_json::json!({"role": "assistant",
        "text": "See [the docs](https://example.com/docs) or https://example.com/a."}));
    let rendered = alone(answer).1;
    assert_eq!(
        texts_of(&rendered, SPAN_LINK),
        ["the docs", "https://example.com/a"]
    );
    assert_eq!(
        rendered.targets,
        ["https://example.com/docs", "https://example.com/a"]
    );
    assert_eq!(
        presses(&rendered),
        [
            ("the docs".into(), ACT_TARGET, 0),
            ("https://example.com/a".into(), ACT_TARGET, 1)
        ]
    );
    assert_eq!(target(&rendered, 1), Some("https://example.com/a"));
}

#[test]
fn ends_an_answer_on_its_job_review_and_documents() {
    let answer = row(serde_json::json!({
        "role": "assistant", "text": "Wrote it.",
        "tools": [tool(serde_json::json!({"name": "Write", "category": "edit", "target": "report.pdf",
            "locations": [{"path": "out/report.pdf"}]}))],
        "backgroundJob": {"id": "j", "label": "dev server", "command": "pnpm dev", "startedAt": 1_760_870_700_000_i64},
        "review": {"id": "r", "source": "claude", "findings": [{"file": "src/a.ts", "line": 4, "summary": "Off by one", "priority": 1}]},
    }));
    let text = shown(&alone(answer.clone()).1);
    assert!(
        text.contains("◇ Code review\t1 finding\n◇ P1 Off by one\na.ts:4"),
        "{text}"
    );
    assert!(text.starts_with("◇ 2 steps\t"));
    assert!(
        shown(&drawn(&[answer], 0, 1 << PART_STEPS).1)
            .contains("◇ dev server\t10:45\n◇ Write  report.pdf\n")
    );
    assert!(text.ends_with("◇ report.pdf  PDF"), "{text}");
}

#[test]
fn draws_a_page_by_its_title() {
    let page = row(
        serde_json::json!({"role": "assistant", "text": "", "page": {"id": "pg1", "title": "Dashboard"}}),
    );
    let (kind, rendered) = alone(page.clone());
    assert_eq!(kind, KIND_PAGE);
    assert_eq!(rendered.text, "Dashboard");
    assert_eq!(page_id(&page).as_deref(), Some("pg1"));
}

#[test]
fn a_cards_or_pages_steps_stand_above_its_frame() {
    let permission = |call| {
        row(serde_json::json!({
            "role":"assistant", "text":"", "tools":[tool(serde_json::json!({}))],
            "permission":{"requestId":"q", "status":"allowed", "toolName":"Read", "call":call}
        }))
    };
    let page = row(serde_json::json!({
        "role":"assistant", "text":"", "tools":[tool(serde_json::json!({}))],
        "page":{"id":"p", "title":"Dashboard"}
    }));
    for (row, expected) in [(permission("other"), KIND_CARD), (page, KIND_PAGE)] {
        let (kind, rendered) = alone(row);
        assert_eq!(kind, expected);
        assert_eq!(texts_of(&rendered, SPAN_LEAD), ["◇ 1 step\t◇"]);
        assert!(shown(&rendered).starts_with("◇ 1 step\t◇\n"));
    }

    // A permission for this very call is already recorded by the step.
    let (kind, rendered) = alone(permission("t"));
    assert_eq!(kind, KIND_ASSISTANT);
    assert_eq!(shown(&rendered), "◇ 1 step\t◇");
    assert!(texts_of(&rendered, SPAN_LEAD).is_empty());
}

/// A row as the golden file holds it: the day it opens, its text with each glyph named, then where its presses go.
fn golden(kind: i32, rendered: &Rendered) -> String {
    let icons: Vec<(usize, i32)> = rendered
        .spans
        .chunks(4)
        .filter(|quad| quad[2] == SPAN_ICON)
        .map(|quad| (quad[0] as usize, quad[3] & 0xFF))
        .collect();
    let mut text = String::new();
    let mut unit = 0;
    for c in rendered.text.chars() {
        if c == '\u{FFFC}' {
            let name = icons
                .iter()
                .find(|(at, _)| *at == unit)
                .and_then(|(_, id)| glyph::name(*id))
                .unwrap_or("?");
            text.push_str(&format!("[{name}]"));
        } else {
            text.push(c);
        }
        unit += c.len_utf16();
    }
    let kind = [
        "user",
        "assistant",
        "notice",
        "card",
        "page",
        "box",
        "hidden",
    ][kind as usize];
    let day = rendered.spans.chunks(4).find(|quad| quad[2] == SPAN_DAY);
    let day = day.map_or(String::new(), |quad| format!("day {}\n", quad[3]));
    let mut said = format!("{kind}\n{day}{text}\n");
    if !rendered.targets.is_empty() {
        said.push_str(&format!("→ {}\n", rendered.targets.join(" · ")));
    }
    said
}

/// The specimen transcript (`fixtures/specimen.json`, which the bench's PreviewConversation draws too) drawn row by row,
/// shut and with every part opened, against `fixtures/specimen.golden`. `GOLDEN=write cargo test` writes it anew.
#[test]
fn draws_the_specimen_as_its_golden_file_says() {
    let rows: Vec<TranscriptRow> =
        serde_json::from_str(include_str!("../../../fixtures/specimen.json")).unwrap();
    let rows: Vec<TranscriptRow> = rows.into_iter().map(crate::conversation::as_read).collect();
    let mut drawing = String::new();
    for index in 0..rows.len() {
        let (kind, shut) = drawn(&rows, index, 0);
        let (opened_kind, opened) = drawn(&rows, index, u128::MAX);
        drawing.push_str(&format!("── {index} · {}", golden(kind, &shut)));
        if opened != shut {
            drawing.push_str(&format!(
                "── {index} opened · {}",
                golden(opened_kind, &opened)
            ));
        }
    }
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/specimen.golden");
    if std::env::var("GOLDEN").as_deref() == Ok("write") {
        std::fs::write(path, &drawing).unwrap();
    }
    let golden = std::fs::read_to_string(path).unwrap_or_default();
    assert!(
        golden == drawing,
        "the specimen draws differently from {path}; GOLDEN=write cargo test writes it"
    );
}

#[test]
fn a_failure_the_work_got_over_is_said_without_alarm() {
    let failed = row(
        serde_json::json!({"role": "assistant", "text": "", "tools": [
            tool(serde_json::json!({"name":"Bash", "category":"execute", "status":"failed", "target":"pnpm test"}))
        ]}),
    );
    let stopped = alone(failed.clone()).1;
    assert!(shown(&stopped).starts_with("◇ 1 step · 1 failed"));
    assert!(spans_of(&stopped, SPAN_TONE).contains(&("1 failed".into(), TONE_DANGER)));
    let retry = row(
        serde_json::json!({"role": "assistant", "text": "", "tools": [
            tool(serde_json::json!({"id":"b", "name":"Bash", "category":"execute", "target":"pnpm test"}))
        ]}),
    );
    let continued = drawn(&[failed, retry], 0, 0).1;
    assert!(spans_of(&continued, SPAN_TONE).contains(&("1 failed".into(), TONE_SUBTLE)));
}

#[test]
fn a_turn_names_each_document_once_at_its_last_words() {
    let wrote = |text| {
        row(
            serde_json::json!({"role":"assistant", "text":text, "tools":[
                tool(serde_json::json!({"name":"Write", "category":"edit", "target":"out/report.pdf", "locations":[{"path":"out/report.pdf"}]}))
            ]}),
        )
    };
    let rows = [
        row(serde_json::json!({"role":"user","text":"go"})),
        wrote("A draft."),
        wrote("The rest."),
    ];
    assert!(!shown(&drawn(&rows, 1, 0).1).contains("report.pdf"));
    assert_eq!(
        shown(&drawn(&rows, 2, 0).1).matches("report.pdf").count(),
        1
    );
}

#[test]
fn opening_the_documents_shows_the_remaining_files_and_only_the_pages_delivered() {
    let answer = row(serde_json::json!({
        "role":"assistant", "text":"Open results.html.", "tools":[
            tool(serde_json::json!({"category":"edit", "locations":[
                {"path":"a.pdf"}, {"path":"b.pdf"}, {"path":"c.pdf"}, {"path":"d.pdf"},
                {"path":"src/index.html"}, {"path":"out/results.html"}
            ]}))
        ]
    }));
    let rows = [answer];
    let shut = drawn(&rows, 0, 0).1;
    // The last written, as the web's `headliners`.
    assert_eq!(
        shut.targets,
        ["file:c.pdf", "file:d.pdf", "file:out/results.html"]
    );
    assert!(
        presses(&shut)
            .iter()
            .any(|(label, action, part)| label.starts_with("+2")
                && *action == ACT_FOLD
                && *part == PART_DOCUMENTS as i32)
    );
    let open = drawn(&rows, 0, 1 << PART_DOCUMENTS).1;
    assert_eq!(
        open.targets,
        [
            "file:a.pdf",
            "file:b.pdf",
            "file:c.pdf",
            "file:d.pdf",
            "file:out/results.html"
        ]
    );
}

#[test]
fn a_waiting_sandbox_names_the_job_and_how_long_it_ran() {
    let said = row(
        serde_json::json!({"role":"user", "speaker":{"kind":"sandbox","source":"jobs"},
        "text":"[sandbox: background job j1 (\"Tests\") still running after 12m; it wakes you when it ends]"}),
    );
    assert_eq!(shown(&alone(said).1), "◇ From the sandbox · Tests · 12m ◇");
}

#[test]
fn a_settled_question_shows_what_was_chosen() {
    let asked = row(serde_json::json!({"role":"assistant","text":"","question":{
        "requestId":"q", "status":"answered", "answers":{"Which one?":["B"]},
        "questions":[{"question":"Which one?","options":[{"label":"A"},{"label":"B"}]}]
    }}));
    assert_eq!(
        shown(&alone(asked.clone()).1),
        "◇ Which one?\tAnswered ◇\n\n◇ B"
    );
    assert!(shown(&drawn(&[asked], 0, 1 << PART_CARD).1).contains("◇ A\n◇ B"));
}

#[test]
fn a_commands_line_starts_at_what_it_runs() {
    use steps::command_line;
    assert_eq!(command_line("cd /work/app && pnpm test"), "pnpm test");
    assert_eq!(command_line("cd /work/app; git log -3\nls"), "git log -3");
    assert_eq!(command_line("cd /work/app\ngit status"), "git status");
    assert_eq!(command_line("  ls -la\npwd"), "ls -la");
    assert_eq!(command_line("cd /work/app"), "cd /work/app");
    assert_eq!(command_line("cd \"my app\" && ls"), "cd \"my app\" && ls");
}

fn job_row(id: &str) -> TranscriptRow {
    row(
        serde_json::json!({"role":"notice","text":"Background job \"Tests\" started","run":"r1",
        "backgroundJob":{"id":id,"label":"Tests","command":"pnpm test","startedAt":1_760_956_500_000_i64}}),
    )
}

fn news_row(id: &str, elapsed: &str, said: &str) -> TranscriptRow {
    crate::wire::job_news::read(row(
        serde_json::json!({"role":"user","speaker":{"kind":"sandbox","source":"jobs"},"run":"r1","sentAt":1_760_956_800_000_i64,
        "text":format!("[sandbox: background job {id} (\"Tests\") still running after {elapsed}; automatic progress]\n{said}")}),
    ))
}

fn work_row(id: &str, text: &str) -> TranscriptRow {
    row(
        serde_json::json!({"role":"assistant","text":text,"run":"r1","tools":[tool(serde_json::json!({"id":id,"target":"a.ts"}))]}),
    )
}

/// Row `index` with its steps open and `keys` pressed, its agent's jobs as `jobs`.
fn with_jobs(
    rows: &[TranscriptRow],
    index: usize,
    parts: u128,
    keys: &[u64],
    jobs: serde_json::Value,
) -> Rendered {
    let jobs: Vec<crate::wire::agents::AgentJob> = serde_json::from_value(jobs).unwrap();
    let context = layout::context(rows, index, parts, keys, None, &jobs);
    render(&rows[index], &context).1
}

fn ended(more: serde_json::Value) -> serde_json::Value {
    let mut job = serde_json::json!({"id":"j","label":"Tests","session":"s","startedAt":1_760_956_500_000_i64,
        "endedAt":1_760_956_692_000_i64});
    for (key, value) in more.as_object().unwrap() {
        job[key] = value.clone();
    }
    serde_json::json!([job])
}

// (2026-12-31) Each word of a job's progress stood as a prompt "From the sandbox" and cut its turn in pieces.
#[test]
fn tells_a_job_on_the_row_that_started_it() {
    let rows = [
        row(serde_json::json!({"role":"user","text":"go","run":"r1"})),
        work_row("a", ""),
        job_row("j"),
        news_row("j", "3m", "1 passed\n2 passed"),
        work_row("b", ""),
        news_row("j", "6m", "… 40 earlier new lines in /tmp/x.log\n3 passed"),
        work_row("c", "Done."),
    ];
    // One stretch over the news, which stands nowhere of its own.
    for hidden in [2, 3, 4, 5] {
        assert_eq!(drawn(&rows, hidden, 0).0, KIND_HIDDEN, "{hidden}");
    }
    assert!(shown(&drawn(&rows, 1, 0).1).starts_with("◇ 4 steps\t"));
    let steps = 1 << PART_STEPS;
    let job = stretch::key_in(&rows, 1, 1).unwrap();
    let open = with_jobs(
        &rows,
        1,
        steps,
        &[job],
        ended(serde_json::json!({"exitCode": 1})),
    );
    let said = shown(&open);
    assert!(
        said.contains(
            "\n◇ Tests\texit 1 · 3m 12s ◇\nFailed (exit 1) after 3m 12s\n$ pnpm test\n◇ After 3m\t2 lines\n◇ After 6m\t41 lines\n… 40 earlier lines\n3 passed\n◇ Read"
        ),
        "{said}"
    );
    // A press on the older news opens it, and the call after it keeps a place of its own.
    let older = stretch::key_in(&rows, 1, 2).unwrap();
    let open = with_jobs(&rows, 1, steps, &[job, older], ended(serde_json::json!({})));
    assert!(shown(&open).contains("◇ After 3m\t2 lines\n1 passed\n2 passed\n◇ After 6m"));
    assert_eq!(
        stretch::key_in(&rows, 1, 4),
        stretch::key_in(&[work_row("b", "")], 0, 0)
    );
}

#[test]
fn says_how_a_job_is_going_without_opening_the_steps() {
    let rows = [work_row("a", ""), job_row("j"), work_row("b", "Done.")];
    let line = |jobs| shown(&with_jobs(&rows, 0, 0, &[], jobs));
    let running = |more: serde_json::Value| {
        let mut jobs = ended(more);
        jobs[0].as_object_mut().unwrap().remove("endedAt");
        jobs
    };
    assert!(
        line(running(serde_json::json!({}))).ends_with("\n◇ Tests\t10:35"),
        "{}",
        line(running(serde_json::json!({})))
    );
    assert!(
        line(running(serde_json::json!({"stoppedBy":"person"}))).ends_with("\n◇ Tests\tStopping…")
    );
    let left = running(serde_json::json!({"handed":true,"ports":[5173]}));
    assert!(line(left).ends_with("\n◇ Tests\t:5173 · 10:35"));
    // One that failed is among the failures the line counts; one that is over is a step.
    let failed = line(ended(serde_json::json!({"exitCode": 2})));
    assert!(
        failed.contains("1 failed") && !failed.contains('\n'),
        "{failed}"
    );
    assert!(!line(ended(serde_json::json!({"exitCode": 0}))).contains("failed"));
}

#[test]
fn news_of_a_job_whose_start_is_not_held_stands_for_it() {
    let rows = [
        news_row("j", "3m", "1 passed"),
        work_row("a", ""),
        news_row(
            "j",
            "6m",
            "(no new output)\n(waiting for input: npm is blocked reading its terminal)",
        ),
        work_row("b", "Done."),
    ];
    assert_eq!(shown(&drawn(&rows, 0, 0).1), "◇ Tests\t10:37 ◇");
    assert_eq!(drawn(&rows, 2, 0).0, KIND_HIDDEN);
    let key = stretch::key_in(&rows, 0, 0).unwrap();
    let open = shown(&with_jobs(&rows, 0, 0, &[key], serde_json::json!([])));
    assert_eq!(
        open,
        "◇ Tests\t10:37 ◇\n◇ After 3m\t1 line\n1 passed\nWaiting for input: npm is reading its terminal"
    );
}
