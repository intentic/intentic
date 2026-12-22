use super::*;
use crate::wire::transcript::{Role, ToolKind, ToolStatus};

fn row(role: Role, text: &str, run: Option<&str>) -> TranscriptRow {
    serde_json::from_value(serde_json::json!({
        "role": role.as_str(), "text": text, "run": run,
    }))
    .unwrap()
}

fn tool(id: &str, status: ToolStatus) -> Tool {
    Tool {
        id: id.into(),
        name: "Read".into(),
        category: ToolKind::Read,
        status,
        target: Some("api/src/users.ts".into()),
        locations: None,
        content: None,
        children: None,
        nested: None,
        thinking: None,
        subagent: None,
        input: None,
        server: None,
        started_at: None,
        ended_at: None,
        exit_code: None,
    }
}

fn page(rows: Vec<TranscriptRow>, from: u64, more: bool) -> AgentTranscript {
    serde_json::from_value(serde_json::json!({ "messages": rows, "from": from, "more": more }))
        .unwrap()
}

#[test]
fn a_head_takes_the_place_of_its_own_run_and_patches_count_from_it() {
    let mut conversation = Conversation::default();
    conversation.reset(page(
        vec![
            row(Role::User, "old", Some("r1")),
            row(Role::User, "go", Some("r2")),
            row(Role::Assistant, "Wor", Some("r2")),
        ],
        40,
        true,
    ));
    let changes = conversation.attached(
        "r2".into(),
        vec![
            row(Role::User, "go", Some("r2")),
            row(Role::Assistant, "Working", Some("r2")),
        ],
    );
    assert_eq!(changes, [Change::Changed { at: 1, count: 2 }]);
    // Index 1 of the run is row 2 of the conversation.
    let change = conversation.apply(TranscriptPatch::Text {
        index: 1,
        text: " on it".into(),
    });
    assert_eq!(change, [Change::Changed { at: 2, count: 1 }]);
    assert_eq!(conversation.rows[2].text, "Working on it");
    // A page of older rows in front shifts the run, and later patches still land on the right row.
    let change = conversation.older(page(vec![row(Role::User, "older", None)], 39, false));
    assert_eq!(change, Change::Inserted { at: 0, count: 1 });
    conversation.apply(TranscriptPatch::Text {
        index: 1,
        text: ".".into(),
    });
    assert_eq!(conversation.rows[3].text, "Working on it.");
    assert_eq!(conversation.from(), 39);
    assert!(!conversation.more());
}

#[test]
fn a_tool_patch_updates_in_place_keeps_children_and_nests_a_delegations_calls() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::Assistant, "", Some("r"))]);
    conversation.apply(TranscriptPatch::Tool {
        index: 0,
        tool: Box::new(tool("t1", ToolStatus::InProgress)),
        parent: None,
    });
    conversation.apply(TranscriptPatch::Tool {
        index: 0,
        tool: Box::new(tool("t2", ToolStatus::InProgress)),
        parent: Some("t1".into()),
    });
    conversation.apply(TranscriptPatch::ToolThinking {
        index: 0,
        id: "t2".into(),
        text: "hmm".into(),
    });
    conversation.apply(TranscriptPatch::Tool {
        index: 0,
        tool: Box::new(tool("t1", ToolStatus::Completed)),
        parent: None,
    });
    let tools = conversation.rows[0].tools.as_ref().unwrap();
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].status, ToolStatus::Completed);
    let children = tools[0].children.as_ref().unwrap();
    assert_eq!(children[0].id, "t2");
    assert_eq!(children[0].thinking.as_deref(), Some("hmm"));
}

#[test]
fn renders_once_per_change() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::Assistant, "**a**", Some("r"))]);
    let first = conversation.rendered(0).unwrap();
    assert!(Arc::ptr_eq(&first, &conversation.rendered(0).unwrap()));
    conversation.apply(TranscriptPatch::Text {
        index: 0,
        text: "b".into(),
    });
    assert_eq!(conversation.rendered(0).unwrap().1.text, "ab");
    assert_eq!(
        conversation.apply(TranscriptPatch::Drop { index: 0 }),
        [Change::Removed { at: 0, count: 1 }]
    );
    assert!(conversation.rendered(0).is_none());
}

#[test]
fn a_sent_row_shows_at_once_and_gives_way_to_the_daemons_copy() {
    let mut conversation = Conversation::default();
    let mut mine = row(Role::User, "hi", None);
    mine.message_id = Some("m1".into());
    assert_eq!(
        conversation.sent(mine.clone()),
        Change::Inserted { at: 0, count: 1 }
    );
    let mut theirs = mine;
    theirs.run = Some("r".into());
    let changes = conversation.attached("r".into(), vec![theirs]);
    assert_eq!(
        changes,
        [
            Change::Removed { at: 0, count: 1 },
            Change::Inserted { at: 0, count: 1 }
        ]
    );
    assert_eq!(conversation.len(), 1);
    assert_eq!(conversation.rows[0].run.as_deref(), Some("r"));
}

#[test]
fn a_row_sent_during_a_run_stays_below_the_runs_rows_and_out_of_its_patches() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::User, "go", Some("r"))]);
    let mut mine = row(Role::User, "also this", None);
    mine.message_id = Some("m1".into());
    assert_eq!(
        conversation.sent(mine.clone()),
        Change::Inserted { at: 1, count: 1 }
    );
    // The run's next row goes in ahead of the sent one, and its words reach that row, not the sent one.
    let changes = conversation.apply(TranscriptPatch::Append {
        row: Box::new(row(Role::Assistant, "", Some("r"))),
    });
    assert_eq!(changes[0], Change::Inserted { at: 1, count: 1 });
    conversation.apply(TranscriptPatch::Text {
        index: 1,
        text: "Working".into(),
    });
    let texts = |conversation: &Conversation| -> Vec<String> {
        conversation
            .rows
            .iter()
            .map(|row| row.text.clone())
            .collect()
    };
    assert_eq!(texts(&conversation), ["go", "Working", "also this"]);
    // The daemon's copy takes the sent row's place at the run's end, and patches still count from the run's first row.
    let mut theirs = mine;
    theirs.run = Some("r".into());
    conversation.apply(TranscriptPatch::Append {
        row: Box::new(theirs),
    });
    assert_eq!(texts(&conversation), ["go", "Working", "also this"]);
    conversation.apply(TranscriptPatch::Append {
        row: Box::new(row(Role::Assistant, "", Some("r"))),
    });
    conversation.apply(TranscriptPatch::Text {
        index: 3,
        text: "On it".into(),
    });
    assert_eq!(
        texts(&conversation),
        ["go", "Working", "also this", "On it"]
    );
}

#[test]
fn a_row_read_outside_the_lock_is_kept_only_while_its_row_is_unchanged() {
    let rows = std::sync::Mutex::new(Conversation::default());
    rows.lock()
        .unwrap()
        .attached("r".into(), vec![row(Role::Assistant, "a", Some("r"))]);
    let first = read(&rows, 0).unwrap();
    assert!(
        Arc::ptr_eq(&first, &read(&rows, 0).unwrap()),
        "kept after the first read"
    );
    rows.lock().unwrap().apply(TranscriptPatch::Text {
        index: 0,
        text: "b".into(),
    });
    assert_eq!(read(&rows, 0).unwrap().1.text, "ab");
    assert!(read(&rows, 1).is_none());
}

#[test]
fn keeps_only_the_rows_read_last_drawn() {
    let mut conversation = Conversation::default();
    let rows: Vec<_> = (0..KEPT + 40)
        .map(|index| row(Role::Assistant, &format!("row {index}"), Some("r")))
        .collect();
    conversation.attached("r".into(), rows);
    for index in 0..KEPT + 40 {
        conversation.rendered(index);
    }
    let drawn = conversation
        .rendered
        .iter()
        .filter(|slot| slot.drawn.is_some())
        .count();
    assert_eq!(drawn, KEPT);
    assert!(
        conversation.rendered[0].drawn.is_none(),
        "the first read went first"
    );
    assert!(conversation.rendered[KEPT + 39].drawn.is_some());
}

#[test]
fn a_press_opens_a_part_that_stays_open_as_its_row_streams_on() {
    let mut conversation = Conversation::default();
    let mut answer = row(Role::Assistant, "", Some("r"));
    answer.thinking = Some("Looking".into());
    answer.tools = Some(vec![tool("t1", ToolStatus::Completed)]);
    conversation.attached("r".into(), vec![answer]);
    assert!(
        conversation
            .rendered(0)
            .unwrap()
            .1
            .text
            .contains("Show thinking and 1 step")
    );
    assert_eq!(
        conversation.fold(0, row::PART_STEPS),
        Some(Change::Changed { at: 0, count: 1 })
    );
    // A call's press names it by its place and holds it by its id, so another call arriving leaves it as it was.
    conversation.fold(0, row::PART_TOOLS);
    conversation.apply(TranscriptPatch::Text {
        index: 0,
        text: "Done".into(),
    });
    let text = conversation.rendered(0).unwrap().1.text.clone();
    assert!(text.contains("1 step\n"), "the band stays open: {text}");
    assert_eq!(conversation.rendered[0].keys.len(), 1);
    conversation.apply(TranscriptPatch::Tool {
        index: 0,
        tool: Box::new(tool("t0", ToolStatus::Completed)),
        parent: None,
    });
    let key = steps::key("t1", false);
    assert_eq!(conversation.rendered[0].keys, [key]);
    // Pressed again, it folds.
    conversation.fold(0, row::PART_TOOLS);
    assert!(conversation.rendered[0].keys.is_empty());
}

#[test]
fn a_row_arriving_redraws_the_rows_of_its_turn_that_read_it() {
    let mut conversation = Conversation::default();
    conversation.attached(
        "r".into(),
        vec![
            row(Role::User, "go", Some("r")),
            row(Role::Assistant, "Done.", Some("r")),
        ],
    );
    let mut landed = row(Role::Notice, "Landed in your workspace.", Some("r"));
    landed.notice_code = Some(serde_json::json!({"code": "landed"}));
    let changes = conversation.apply(TranscriptPatch::Append {
        row: Box::new(landed),
    });
    // The notice, and the answer before it, whose turn now ends elsewhere.
    assert_eq!(
        changes,
        [
            Change::Inserted { at: 2, count: 1 },
            Change::Changed { at: 1, count: 1 }
        ]
    );
    assert_eq!(conversation.rendered(1).unwrap().1.text, "Done.");
    // The run ends: its rows are drawn again as settled, the receipt now saying how the turn ended.
    assert_eq!(conversation.ended(), Change::Changed { at: 0, count: 3 });
    let receipt = conversation.rendered(2).unwrap().1.text.clone();
    assert!(
        receipt.contains("Done") && receipt.contains("Landed"),
        "{receipt}"
    );
}

const FOLLOW_UP: &str = "Follow-up from the contact \"lab\" (lab.example.com):\n\nNow the tests.\n\nThe same rules hold.";

// Every way a row comes in reads another sandbox's words as its own, never as the owner's bubble.
#[test]
fn another_sandboxs_words_are_read_as_its_own_however_they_come_in() {
    let from_sandbox = |conversation: &Conversation, index: usize| {
        layout::from_sandbox(conversation.row(index).unwrap())
            && conversation.row(index).unwrap().role == Role::Notice
    };
    let mut conversation = Conversation::default();
    conversation.reset(page(vec![row(Role::User, FOLLOW_UP, None)], 4, true));
    assert!(from_sandbox(&conversation, 0));
    conversation.older(page(vec![row(Role::User, FOLLOW_UP, None)], 3, false));
    assert!(from_sandbox(&conversation, 0));
    conversation.attached("r".into(), vec![row(Role::User, FOLLOW_UP, Some("r"))]);
    assert!(from_sandbox(&conversation, 2));
    conversation.apply(TranscriptPatch::Append {
        row: Box::new(row(Role::User, FOLLOW_UP, Some("r"))),
    });
    assert!(from_sandbox(&conversation, 3));
    conversation.apply(TranscriptPatch::Replace {
        index: 1,
        row: Box::new(row(Role::User, FOLLOW_UP, Some("r"))),
    });
    assert!(from_sandbox(&conversation, 3));
}

#[test]
fn another_sandboxs_words_open_a_turn_and_pin_nothing_over_it() {
    let mut conversation = Conversation::default();
    conversation.reset(page(
        vec![
            row(Role::User, "first", Some("r1")),
            row(Role::Assistant, "one", Some("r1")),
            row(Role::User, FOLLOW_UP, Some("r2")),
            row(Role::Assistant, "two", Some("r2")),
        ],
        0,
        false,
    ));
    assert_eq!(layout::turn_of(&conversation.rows, 1), (0, 2));
    assert_eq!(layout::turn_of(&conversation.rows, 3), (2, 4));
    assert_eq!(conversation.turn_start(1), Some(0));
    assert_eq!(conversation.turn_start(3), None);
}

// Redesign area 4 (conversation): the prompt pinned over the turn being read.
#[test]
fn a_row_names_the_prompt_its_turn_started_with() {
    let mut conversation = Conversation::default();
    conversation.reset(page(
        vec![
            row(Role::Assistant, "an earlier turn's tail", None),
            row(Role::User, "first", Some("r1")),
            row(Role::Assistant, "one", Some("r1")),
            row(Role::Assistant, "two", Some("r1")),
            row(Role::User, "second", Some("r2")),
            row(Role::Assistant, "three", Some("r2")),
        ],
        0,
        true,
    ));
    assert_eq!(conversation.turn_start(0), None);
    assert_eq!(conversation.turn_start(1), Some(1));
    assert_eq!(conversation.turn_start(3), Some(1));
    assert_eq!(conversation.turn_start(5), Some(4));
    assert_eq!(conversation.turn_start(6), None);
}
