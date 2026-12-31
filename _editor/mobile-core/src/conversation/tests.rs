use super::*;
use crate::bridge::{TurnNow, TurnPhase};
use crate::wire::attach::AttachFrame;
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
        description: None,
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
        at: None,
    });
    assert_eq!(change, [Change::Changed { at: 2, count: 1 }]);
    assert_eq!(conversation.rows[2].text, "Working on it");
    // A page of older rows in front shifts the run, and later patches still land on the right row.
    let change = conversation.older(page(vec![row(Role::User, "older", None)], 39, false));
    // The row that was first is drawn anew: it may no longer open its day.
    assert_eq!(
        change,
        [
            Change::Inserted { at: 0, count: 1 },
            Change::Changed { at: 1, count: 1 }
        ]
    );
    conversation.apply(TranscriptPatch::Text {
        index: 1,
        text: ".".into(),
        at: None,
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
        at: None,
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
        at: None,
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
        at: None,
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
        at: None,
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
            .contains(" 2 steps\t")
    );
    assert_eq!(
        conversation.fold(0, row::PART_STEPS),
        Some(Change::Changed { at: 0, count: 1 })
    );
    // A call's press names it by its place and holds it by its id, so another call arriving leaves it as it was.
    conversation.fold(0, row::PART_TOOLS + 1);
    conversation.apply(TranscriptPatch::Text {
        index: 0,
        text: "Done".into(),
        at: None,
    });
    let text = conversation.rendered(0).unwrap().1.text.clone();
    assert!(
        text.contains("\nAlways show steps\n"),
        "the band stays open: {text}"
    );
    assert_eq!(conversation.rendered[0].keys.len(), 1);
    conversation.apply(TranscriptPatch::Tool {
        index: 0,
        tool: Box::new(tool("t0", ToolStatus::Completed)),
        parent: None,
    });
    let key = steps::key("t1", false);
    assert_eq!(conversation.rendered[0].keys, [key]);
    // Pressed again, it folds.
    conversation.fold(0, row::PART_TOOLS + 1);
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
    let mut landed = row(Role::Notice, "Applied in your workspace.", Some("r"));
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
    assert_eq!(conversation.ended(), [Change::Changed { at: 0, count: 3 }]);
    let receipt = conversation.rendered(2).unwrap().1.text.clone();
    assert!(
        receipt.contains("Done") && receipt.contains("Applied"),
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
fn another_sandboxs_words_open_a_turn_and_leave_the_previous_prompt_pinned() {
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
    assert_eq!(conversation.turn_start(3), Some(0));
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

fn texts(conversation: &Conversation) -> Vec<&str> {
    conversation
        .rows
        .iter()
        .map(|row| row.text.as_str())
        .collect()
}

/// A row this phone sent as message `id`.
fn sent_row(id: &str, text: &str) -> TranscriptRow {
    let mut mine = row(Role::User, text, None);
    mine.message_id = Some(id.into());
    mine
}

/// The daemon's copy of `mine`, in `run`.
fn taken_by(run: &str, mut mine: TranscriptRow) -> TranscriptRow {
    mine.run = Some(run.into());
    mine
}

// Each call names the one before as its parent: a chain no page of rows could hold, which patches can make.
#[test]
fn calls_nest_only_so_deep_and_the_rest_stand_beside_them() {
    let call = |id: String, status, parent| TranscriptPatch::Tool {
        index: 0,
        tool: Box::new(tool(&id, status)),
        parent,
    };
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::Assistant, "", Some("r"))]);
    conversation.apply(call("t0".into(), ToolStatus::Completed, None));
    for index in 1..2000 {
        let parent = Some(format!("t{}", index - 1));
        conversation.apply(call(format!("t{index}"), ToolStatus::Completed, parent));
    }
    let mut depth = 0;
    let mut below = conversation.rows[0].tools.as_deref().unwrap();
    assert!(below.len() > 1, "the rest stand beside");
    while let Some(first) = below.first() {
        depth += 1;
        below = first.children.as_deref().unwrap_or_default();
    }
    assert_eq!(depth, NEST_LIMIT);
    assert_eq!(
        conversation.apply(call("t1999".into(), ToolStatus::Failed, None)),
        [Change::Changed { at: 0, count: 1 }]
    );
    assert!(!conversation.rendered(0).unwrap().1.text.is_empty());
}

// A row redrawn at every word that streams into it holds one place, whatever it was before.
#[test]
fn a_row_that_streams_in_leaves_the_other_rows_drawn() {
    let mut conversation = Conversation::default();
    conversation.attached(
        "r".into(),
        vec![
            row(Role::User, "go", Some("r")),
            row(Role::Assistant, "", Some("r")),
        ],
    );
    // Its first words can change the rows that draw the work before it.
    conversation.apply(TranscriptPatch::Text {
        index: 1,
        text: "a ".into(),
        at: None,
    });
    let first = conversation.rendered(0).unwrap();
    for _ in 0..KEPT + 40 {
        conversation.apply(TranscriptPatch::Text {
            index: 1,
            text: "a ".into(),
            at: None,
        });
        conversation.rendered(1);
    }
    assert!(Arc::ptr_eq(&first, &conversation.rendered(0).unwrap()));
    assert_eq!(conversation.kept.len(), 2);
}

// A daemon counts from its own rows: an index past them, however large, names none.
#[test]
fn a_patch_past_the_rows_changes_nothing() {
    let mut conversation = Conversation::default();
    conversation.older(page(vec![row(Role::User, "older", None)], 0, false));
    conversation.attached("r".into(), vec![row(Role::User, "go", Some("r"))]);
    conversation.sent(sent_row("m1", "mine"));
    for index in [1, 2, u64::MAX - 1, u64::MAX] {
        let text = || "x".to_owned();
        for patch in [
            TranscriptPatch::Text {
                index,
                text: text(),
                at: None,
            },
            TranscriptPatch::Drop { index },
            TranscriptPatch::Thinking {
                index,
                text: text(),
            },
            TranscriptPatch::Replace {
                index,
                row: Box::new(row(Role::User, "x", Some("r"))),
            },
            TranscriptPatch::Tool {
                index,
                tool: Box::new(tool("t", ToolStatus::Completed)),
                parent: None,
            },
        ] {
            assert_eq!(conversation.apply(patch), []);
        }
    }
    assert_eq!(texts(&conversation), ["older", "go", "mine"]);
    // With no run there is nothing to patch.
    conversation.reset(page(vec![], 0, false));
    assert_eq!(
        conversation.apply(TranscriptPatch::Append {
            row: Box::new(row(Role::User, "x", Some("r"))),
        }),
        []
    );
}

#[test]
fn a_sent_row_no_head_or_page_holds_stays_below_what_they_bring() {
    let of_run = |role, text| row(role, text, Some("r"));
    let web = || taken_by("r2", sent_row("other", "from the web"));
    let mut conversation = Conversation::default();
    conversation.reset(page(
        vec![of_run(Role::User, "go"), of_run(Role::Assistant, "Done")],
        0,
        false,
    ));
    conversation.sent(sent_row("m1", "and this"));
    // The same run again, another one, the page read again, and the page read as the first: none of them holds it.
    conversation.attached(
        "r".into(),
        vec![
            of_run(Role::User, "go"),
            of_run(Role::Assistant, "Done so far"),
        ],
    );
    assert_eq!(texts(&conversation), ["go", "Done so far", "and this"]);
    conversation.attached("r2".into(), vec![web()]);
    assert_eq!(
        texts(&conversation),
        ["go", "Done so far", "from the web", "and this"]
    );
    let changes = conversation.renewed(page(
        vec![
            of_run(Role::User, "go"),
            of_run(Role::Assistant, "Done so far"),
            web(),
            row(Role::Assistant, "Yes", Some("r2")),
        ],
        0,
        false,
    ));
    assert_eq!(changes.last(), Some(&Change::Inserted { at: 3, count: 1 }));
    assert_eq!(
        texts(&conversation),
        ["go", "Done so far", "from the web", "Yes", "and this"]
    );
    assert_eq!(
        conversation.reset(page(vec![of_run(Role::User, "go")], 0, false)),
        Change::Reset
    );
    assert_eq!(texts(&conversation), ["go", "and this"]);
    // Then the daemon's copy comes in a page.
    conversation.reset(page(
        vec![
            of_run(Role::User, "go"),
            taken_by("r3", sent_row("m1", "and this")),
        ],
        0,
        false,
    ));
    assert_eq!(texts(&conversation), ["go", "and this"]);
    assert_eq!(conversation.rows[1].run.as_deref(), Some("r3"));
    assert!(!conversation.awaits("m1"));
}

#[test]
fn messages_that_waited_together_come_as_one_row_with_the_first_ones_id() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::User, "go", Some("r"))]);
    let mut files = sent_row("m3", "");
    files.attachments = Some(vec!["a.png".into()]);
    for mine in [
        sent_row("m1", "yes"),
        sent_row("m2", "yes"),
        files,
        sent_row("m4", "ye"),
    ] {
        conversation.sent(mine);
    }
    let mut joined = taken_by("r2", sent_row("m1", "yes\n\nyes"));
    joined.attachments = Some(vec!["b.png".into(), "a.png".into()]);
    conversation.attached("r2".into(), vec![joined.clone()]);
    // The last is no paragraph of it: it was sent later.
    assert_eq!(texts(&conversation), ["go", "yes\n\nyes", "ye"]);
    // The same head again takes no message sent since that reads like one of its paragraphs.
    conversation.sent(sent_row("m5", "yes"));
    conversation.attached("r2".into(), vec![joined]);
    assert_eq!(texts(&conversation), ["go", "yes\n\nyes", "ye", "yes"]);
}

/// A message sent now stood below one booked for later, and jumped above it as its turn began.
#[test]
fn messages_that_wait_stand_in_the_order_they_go() {
    let mut conversation = Conversation::default();
    conversation.attached(
        "r".into(),
        vec![
            row(Role::User, "go", Some("r")),
            row(Role::Assistant, "Done", Some("r")),
        ],
    );
    for (id, text, goes, at) in [
        ("m1", "after her work lands", u64::MAX, 2),
        ("m2", "at ten", 10, 2),
        ("m3", "at nine", 9, 2),
        ("m4", "at ten too", 10, 4),
        ("m5", "now", 0, 2),
        ("m6", "and now", 0, 3),
    ] {
        assert_eq!(
            conversation.sent_to_go(sent_row(id, text), goes),
            Change::Inserted { at, count: 1 },
            "{text}"
        );
    }
    let waiting = [
        "go",
        "Done",
        "now",
        "and now",
        "at nine",
        "at ten",
        "at ten too",
        "after her work lands",
    ];
    assert_eq!(texts(&conversation), waiting);
    // Its turn begins, and no row moves past another.
    conversation.attached("r2".into(), vec![taken_by("r2", sent_row("m5", "now"))]);
    assert_eq!(texts(&conversation), waiting);
}

/// The daemon joins them as they were sent, whatever order they stand in here.
#[test]
fn a_booked_message_that_came_due_goes_in_one_turn_with_the_one_sent_since() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::User, "go", Some("r"))]);
    conversation.sent_to_go(sent_row("m1", "at nine"), 9);
    conversation.sent(sent_row("m2", "now"));
    assert_eq!(texts(&conversation), ["go", "now", "at nine"]);
    conversation.attached(
        "r2".into(),
        vec![taken_by("r2", sent_row("m1", "at nine\n\nnow"))],
    );
    assert_eq!(texts(&conversation), ["go", "at nine\n\nnow"]);
}

#[test]
fn a_message_in_the_queue_is_no_row_of_the_conversations_until_a_run_takes_it() {
    let go = || row(Role::User, "go", Some("r"));
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![go()]);
    conversation.sent(sent_row("m1", "never mind"));
    conversation.sent(sent_row("m2", "on its way"));
    // Neither is in the queue yet: the daemon has not said what it did with them.
    assert_eq!(conversation.queue_holds(&[], true), []);
    assert_eq!(
        conversation.queue_holds(&["m1", "m2"], true),
        [
            Change::Removed { at: 1, count: 1 },
            Change::Removed { at: 1, count: 1 }
        ]
    );
    assert_eq!(conversation.queue_holds(&["m1", "m2"], true), []);
    assert_eq!(texts(&conversation), ["go"]);
    // The turn over, somebody takes the first back, and a run the second.
    assert_eq!(conversation.queue_holds(&["m2"], false), []);
    assert!(!conversation.awaits("m1"));
    assert_eq!(
        conversation.queue_holds(&[], true),
        [Change::Inserted { at: 1, count: 1 }]
    );
    assert_eq!(texts(&conversation), ["go", "on its way"]);
    // Its row goes with the next head, whatever that calls it.
    conversation.attached(
        "r2".into(),
        vec![taken_by("r2", sent_row("other", "on its way"))],
    );
    assert_eq!(texts(&conversation), ["go", "on its way"]);
    assert!(!conversation.awaits("m2"));
}

#[test]
fn a_message_the_daemon_could_not_take_is_a_row_again_as_it_goes() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::User, "go", Some("r"))]);
    conversation.sent(sent_row("m1", "one"));
    conversation.waits_to_go(sent_row("m2", "kept from before"), 0);
    assert_eq!(
        conversation.waits("m1"),
        Some(Change::Removed { at: 1, count: 1 })
    );
    assert_eq!(conversation.waits("m2"), None);
    assert_eq!(texts(&conversation), ["go"]);
    assert_eq!(
        conversation.went("m1"),
        Some(Change::Inserted { at: 1, count: 1 })
    );
    // The daemon said it queued this one before it answered that it took it.
    conversation.queue_holds(&["m2"], true);
    assert_eq!(conversation.went("m2"), None);
    assert_eq!(texts(&conversation), ["go", "one"]);
    // Words that wait together come as one row, whether they are shown here or not.
    conversation.attached(
        "r2".into(),
        vec![taken_by("r2", sent_row("m1", "one\n\nkept from before"))],
    );
    assert!(!conversation.awaits("m2"));
    assert_eq!(texts(&conversation), ["go", "one\n\nkept from before"]);
}

#[test]
fn a_refused_messages_row_goes_alone_and_the_runs_rows_keep_their_places() {
    let mut conversation = Conversation::default();
    conversation.attached(
        "r".into(),
        vec![
            row(Role::User, "go", Some("r")),
            row(Role::Assistant, "a", Some("r")),
        ],
    );
    conversation.sent(sent_row("m1", "one"));
    conversation.sent(sent_row("m2", "two"));
    assert_eq!(
        conversation.unsent("m1"),
        Some(Change::Removed { at: 2, count: 1 })
    );
    assert_eq!(conversation.unsent("m1"), None);
    conversation.apply(TranscriptPatch::Text {
        index: 1,
        text: "b".into(),
        at: None,
    });
    assert_eq!(texts(&conversation), ["go", "ab", "two"]);
}

#[test]
fn the_newest_page_read_again_changes_only_what_differs_and_the_older_rows_stay() {
    let one = || taken_by("r1", sent_row("a", "one"));
    let answer = |text| row(Role::Assistant, text, Some("r1"));
    let mut conversation = Conversation::default();
    conversation.reset(page(vec![one(), answer("1")], 4, true));
    conversation.older(page(
        vec![
            taken_by("r0", sent_row("z", "zero")),
            row(Role::Assistant, "0", Some("r0")),
        ],
        2,
        true,
    ));
    assert_eq!(
        conversation.renewed(page(vec![one(), answer("1")], 4, true)),
        []
    );
    assert_eq!(
        conversation.renewed(page(
            vec![
                one(),
                answer("1 and more"),
                taken_by("r2", sent_row("b", "two"))
            ],
            4,
            true
        )),
        [
            Change::Changed { at: 3, count: 1 },
            Change::Inserted { at: 4, count: 1 }
        ]
    );
    assert_eq!(conversation.from(), 2);
    // The record was cut: what is not in it goes.
    assert_eq!(
        conversation.renewed(page(vec![one()], 4, true)),
        [Change::Removed { at: 3, count: 2 }]
    );
    // A page that does not meet what is held takes its place.
    assert_eq!(
        conversation.renewed(page(
            vec![taken_by("r9", sent_row("y", "far on"))],
            40,
            true
        )),
        [Change::Reset]
    );
    assert_eq!(conversation.from(), 40);
}

#[test]
fn an_answer_reads_the_same_while_it_streams_in_and_once_it_has_ended() {
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::Assistant, "", Some("r"))]);
    for word in [
        "Done.\n\n",
        "- one\n- two\n\n",
        "Then **this**.\n\n",
        "```ts\nconst a = 1;\n",
        "```\n\nAnd ",
        "last",
    ] {
        conversation.apply(TranscriptPatch::Text {
            index: 0,
            text: word.into(),
            at: None,
        });
        conversation.rendered(0);
    }
    assert!(conversation.rendered[0].settled.is_some());
    let streamed = conversation.rendered(0);
    conversation.ended();
    assert_eq!(streamed, conversation.rendered(0));
    assert!(conversation.rendered[0].settled.is_none());
}

#[test]
fn an_answer_that_ends_with_where_its_links_go_has_them_all() {
    let words = "See [the docs][d].\n\nThen more.\n\nAnd";
    let last = " on.\n\n[d]: https://docs.dev\n";
    let mut conversation = Conversation::default();
    conversation.attached("r".into(), vec![row(Role::Assistant, words, Some("r"))]);
    conversation.rendered(0);
    // Its last words and its end come before it is drawn again, as they do for a row off the screen.
    conversation.apply(TranscriptPatch::Text {
        index: 0,
        text: last.into(),
        at: None,
    });
    conversation.ended();
    let mut whole = Conversation::default();
    whole.reset(page(
        vec![row(Role::Assistant, &format!("{words}{last}"), Some("r"))],
        0,
        false,
    ));
    let drawn = conversation.rendered(0).unwrap();
    assert_eq!(drawn.1.targets, ["https://docs.dev"]);
    assert_eq!(drawn, whole.rendered(0).unwrap());
}

fn worked(id: &str, category: &str, target: &str, text: &str) -> TranscriptRow {
    serde_json::from_value(serde_json::json!({
        "role": "assistant", "text": text, "run": "r", "tools": [{
            "id": id, "name": "Bash", "category": category, "status": "completed", "target": target
        }]
    }))
    .unwrap()
}

fn job_started(id: &str) -> TranscriptRow {
    serde_json::from_value(serde_json::json!({
        "role": "notice", "text": "Started in the background: Tests", "run": "r",
        "backgroundJob": {"id": id, "label": "Tests", "command": "pnpm test", "startedAt": 1_760_870_700_000_i64}
    })).unwrap()
}

fn shown(c: &mut Conversation, index: usize) -> String {
    c.rendered(index).unwrap().1.text.replace('\u{FFFC}', "◇")
}

#[test]
fn work_over_many_rows_is_one_line_with_the_jobs_and_calls_before_the_answer() {
    let mut c = Conversation::default();
    let mut compacted = row(Role::Notice, "Context compacted to free up space.", None);
    compacted.notice_code = Some(serde_json::json!({"code":"compacted"}));
    c.local(vec![
        row(Role::User, "go", Some("r")),
        worked("a", "read", "a.ts", ""),
        job_started("j"),
        compacted,
        worked("b", "execute", "pnpm test", ""),
        worked("c", "edit", "a.ts", "Done."),
    ]);
    assert_eq!(shown(&mut c, 1), "◇ 4 steps\t◇ 1  ◇ 2  ◇ 1");
    for at in [2, 3, 4] {
        assert_eq!(c.rendered(at).unwrap().0, row::KIND_HIDDEN);
    }
    assert!(shown(&mut c, 5).starts_with("Done.\n"));
    c.fold(1, row::PART_STEPS);
    assert!(
        shown(&mut c, 1).contains("\n◇ Bash  a.ts\n◇ Tests\t10:45\n◇ pnpm test\n◇ Bash  a.ts\n")
    );
}

#[test]
fn words_and_prompts_part_the_work_around_them() {
    let mut c = Conversation::default();
    c.local(vec![
        worked("a", "read", "a.ts", ""),
        worked("b", "read", "b.ts", "First."),
        worked("c", "read", "c.ts", ""),
        row(Role::User, "and now?", Some("r")),
        worked("d", "read", "d.ts", ""),
    ]);
    assert_eq!(shown(&mut c, 0), "◇ 2 steps\t◇");
    assert_eq!(shown(&mut c, 1), "First.");
    assert_eq!(shown(&mut c, 2), "◇ 1 step\t◇");
    assert_eq!(shown(&mut c, 4), "◇ 1 step\t◇");
}

#[test]
fn work_under_way_says_what_it_does_now() {
    let mut c = Conversation::default();
    c.attached(
        "r".into(),
        vec![
            row(Role::User, "go", Some("r")),
            worked("a", "read", "a.ts", ""),
        ],
    );
    let changes = c.apply(TranscriptPatch::Append {
        row: Box::new(worked("b", "execute", "pnpm test", "")),
    });
    assert!(changes.contains(&Change::Inserted { at: 2, count: 1 }));
    assert!(changes.contains(&Change::Changed { at: 1, count: 1 }));
    assert!(shown(&mut c, 1).ends_with("\npnpm test"));
    let changes = c.apply(TranscriptPatch::Thinking {
        index: 2,
        text: "Now the export".into(),
    });
    assert!(changes.contains(&Change::Changed { at: 1, count: 1 }));
    assert!(shown(&mut c, 1).contains(" 3 steps\t"));
    c.ended();
    assert!(!shown(&mut c, 1).contains("pnpm test"));
}

#[test]
fn a_band_above_the_run_changes_as_it_attaches_and_ends() {
    let mut c = Conversation::default();
    let mut first = worked("a", "read", "a.ts", "");
    first.run = None;
    c.reset(page(vec![first], 0, false));
    assert_eq!(shown(&mut c, 0), "◇ 1 step\t◇");
    let second = worked("b", "execute", "pnpm test", "");
    let head = Change::Changed { at: 0, count: 1 };
    assert_eq!(
        c.attached("r".into(), vec![second]),
        [Change::Inserted { at: 1, count: 1 }, head]
    );
    assert!(shown(&mut c, 0).ends_with("\npnpm test"));
    let member = Change::Changed { at: 1, count: 1 };
    assert_eq!(c.ended(), [member, head]);
    assert_eq!(shown(&mut c, 0), "◇ 2 steps\t◇ 1  ◇ 1");

    // A newer page can change a call in the same band without holding its first row.
    let changed = worked("b", "read", "b.ts", "");
    assert_eq!(c.renewed(page(vec![changed], 1, true)), [member, head]);
    assert_eq!(shown(&mut c, 0), "◇ 2 steps\t◇");
}

#[test]
fn a_press_on_a_step_of_a_later_row_opens_it_in_the_first() {
    let mut c = Conversation::default();
    c.local(vec![
        worked("a", "execute", "ls", ""),
        job_started("j"),
        worked("b", "execute", "pwd", ""),
    ]);
    c.fold(0, row::PART_STEPS);
    for n in [1, 2] {
        assert_eq!(
            c.fold(0, row::PART_TOOLS + n),
            Some(Change::Changed { at: 0, count: 1 })
        );
    }
    assert_eq!(
        c.rendered[0].keys,
        [steps::key("j", true), steps::key("b", false)]
    );
    let text = shown(&mut c, 0);
    assert!(
        text.contains("\n$ pnpm test\n") && text.contains("\n$ pwd\n") && !text.contains("$ ls")
    );
}

#[test]
fn a_page_above_takes_in_the_work_that_goes_on_from_it() {
    let mut c = Conversation::default();
    c.reset(page(
        vec![
            worked("c", "read", "c.ts", ""),
            worked("d", "read", "d.ts", "Done."),
        ],
        2,
        true,
    ));
    c.fold(0, row::PART_STEPS);
    let changes = c.older(page(
        vec![
            row(Role::User, "go", Some("r")),
            worked("a", "read", "a.ts", ""),
        ],
        0,
        false,
    ));
    assert_eq!(
        changes,
        [
            Change::Inserted { at: 0, count: 2 },
            Change::Changed { at: 2, count: 1 },
            Change::Changed { at: 3, count: 1 },
        ]
    );
    assert!(c.context(1).is_open(row::PART_STEPS));
    assert!(!c.context(2).is_open(row::PART_STEPS));
    assert!(shown(&mut c, 1).contains(" 3 steps\t"));
    assert_eq!(shown(&mut c, 2), "");
    assert_eq!(shown(&mut c, 3), "Done.");
    let mut first = Conversation::default();
    assert_eq!(
        first.older(page(vec![row(Role::User, "go", Some("r"))], 0, false)),
        [Change::Inserted { at: 0, count: 1 }]
    );
}

/// A row that goes is no longer counted by the one that drew its steps, dropped by the run or missing from the page read
/// again.
#[test]
fn work_taken_back_leaves_the_count_of_what_stays() {
    let rows = || {
        vec![
            row(Role::User, "go", Some("r")),
            worked("a", "read", "a.ts", ""),
            worked("b", "read", "b.ts", ""),
        ]
    };
    let mut c = Conversation::default();
    c.attached("r".to_owned(), rows());
    assert!(shown(&mut c, 1).contains(" 2 steps\t"));
    let changes = c.apply(TranscriptPatch::Drop { index: 2 });
    assert!(changes.contains(&Change::Changed { at: 1, count: 1 }));
    assert!(shown(&mut c, 1).contains(" 1 step"));
    let mut read = Conversation::default();
    read.reset(page(rows(), 0, false));
    assert!(shown(&mut read, 1).contains(" 2 steps\t"));
    let mut fewer = rows();
    fewer.pop();
    assert_eq!(
        read.renewed(page(fewer, 0, false)),
        [
            Change::Removed { at: 2, count: 1 },
            Change::Changed { at: 1, count: 1 },
        ]
    );
    assert!(shown(&mut read, 1).contains(" 1 step"));
}

#[test]
fn a_page_above_that_takes_the_steps_in_leaves_a_card_open() {
    let mut c = Conversation::default();
    c.reset(page(vec![worked("c", "read", "c.ts", "")], 1, true));
    c.fold(0, row::PART_STEPS);
    c.fold(0, row::PART_CARD);
    c.older(page(vec![worked("a", "read", "a.ts", "")], 0, false));
    assert!(c.context(0).is_open(row::PART_STEPS) && !c.context(0).is_open(row::PART_CARD));
    assert!(!c.context(1).is_open(row::PART_STEPS) && c.context(1).is_open(row::PART_CARD));
}

#[test]
fn a_go_ahead_leaves_the_prompt_before_it_pinned() {
    let mut c = Conversation::default();
    c.local(vec![
        row(Role::User, "Add soft deletes", Some("r")),
        row(Role::Assistant, "One.", Some("r")),
        row(Role::User, "Continue.", Some("r")),
        row(Role::Assistant, "Two.", Some("r")),
        row(Role::User, "Now the export", Some("r")),
    ]);
    assert_eq!(c.turn_start(3), Some(0));
    assert_eq!(c.turn_start(4), Some(4));
}

#[test]
fn a_jobs_row_is_drawn_again_as_its_news_comes_and_as_the_board_says_it_ended() {
    let job: TranscriptRow =
        serde_json::from_value(serde_json::json!({"role":"notice","text":"","run":"r",
        "backgroundJob":{"id":"j","label":"Tests","command":"pnpm test","startedAt":0}}))
        .unwrap();
    let news: TranscriptRow = serde_json::from_value(serde_json::json!({"role":"user","run":"r","sentAt":180_000,
        "speaker":{"kind":"sandbox","source":"jobs"},
        "text":"[sandbox: background job j (\"Tests\") still running after 3m; automatic progress]\n1 passed"}))
    .unwrap();
    let mut conversation = Conversation::default();
    conversation.attached(
        "r".into(),
        vec![
            row(Role::User, "go", Some("r")),
            job,
            row(Role::Assistant, "On it.", Some("r")),
        ],
    );
    let changes = conversation.apply(TranscriptPatch::Append {
        row: Box::new(news),
    });
    assert!(
        changes.contains(&Change::Changed { at: 1, count: 1 }),
        "{changes:?}"
    );
    assert_eq!(conversation.rendered(3).unwrap().0, row::KIND_HIDDEN);
    let jobs = |ended: serde_json::Value| -> Vec<AgentJob> {
        serde_json::from_value(serde_json::json!([
            {"id":"j","label":"Tests","session":"s","startedAt":0,"endedAt":ended,"exitCode":1},
            {"id":"other","label":"Else","session":"s","startedAt":0},
        ]))
        .unwrap()
    };
    let moved = [Change::Changed { at: 1, count: 1 }];
    assert_eq!(conversation.jobs_are(&jobs(serde_json::json!(null))), moved);
    assert_eq!(conversation.jobs_are(&jobs(serde_json::json!(null))), []);
    assert_eq!(
        conversation.jobs_are(&jobs(serde_json::json!(9_000))),
        moved
    );
    assert!(
        conversation
            .rendered(1)
            .unwrap()
            .1
            .text
            .contains("1 failed")
    );
}

#[test]
fn news_on_the_first_row_held_goes_to_its_jobs_row_as_the_page_above_comes() {
    let job: TranscriptRow =
        serde_json::from_value(serde_json::json!({"role":"notice","text":"","run":"r",
        "backgroundJob":{"id":"j","label":"Tests","command":"pnpm test","startedAt":0}}))
        .unwrap();
    let news: TranscriptRow = serde_json::from_value(serde_json::json!({"role":"user","run":"r","sentAt":180_000,
        "speaker":{"kind":"sandbox","source":"jobs"},
        "text":"[sandbox: background job j (\"Tests\") still running after 3m; automatic progress]\n1 passed"}))
    .unwrap();
    let mut conversation = Conversation::default();
    conversation.reset(page(
        vec![row(Role::Assistant, "On it.", None), news],
        2,
        true,
    ));
    assert_eq!(conversation.rendered(1).unwrap().0, row::KIND_ASSISTANT);
    conversation.older(page(vec![row(Role::User, "go", None), job], 0, false));
    assert_eq!(conversation.rendered(3).unwrap().0, row::KIND_HIDDEN);
}

/// A prompt as the daemon records it: `person` wrote it.
fn written(person: &str, name: Option<&str>, text: &str) -> TranscriptRow {
    serde_json::from_value(serde_json::json!({
        "role": "user", "text": text, "sentAt": 1_798_500_905_000_i64,
        "speaker": match name {
            Some(name) => serde_json::json!({"kind": "person", "email": person, "name": name}),
            None => serde_json::json!({"kind": "person", "email": person}),
        },
    }))
    .unwrap()
}

#[test]
fn prompts_say_whose_they_are_once_a_second_person_writes() {
    let mut c = Conversation::default();
    c.reset(page(
        vec![
            written("ada@example.com", Some("Ada"), "Fix the header"),
            row(Role::Assistant, "Done.", None),
            written("Ada@example.com", Some("Ada"), "And the footer"),
        ],
        0,
        true,
    ));
    // One person, however the address is written.
    assert!(!shown(&mut c, 0).contains("Ada"));
    let mut both = written("bo@example.com", None, "And the menu");
    both.run = Some("r".into());
    let changes = c.attached("r".into(), vec![both]);
    assert_eq!(
        changes,
        [
            Change::Inserted { at: 3, count: 1 },
            Change::Changed { at: 0, count: 1 },
            Change::Changed { at: 2, count: 1 },
            Change::Changed { at: 3, count: 1 },
        ]
    );
    assert!(shown(&mut c, 0).starts_with("Fix the header\nAda   "));
    assert!(shown(&mut c, 3).starts_with("And the menu\nbo@example.com   "));
    // Taken back, one person is left.
    c.apply(TranscriptPatch::Drop { index: 0 });
    assert!(!shown(&mut c, 0).contains("Ada"));
}

fn frame(json: serde_json::Value) -> AttachFrame {
    serde_json::from_value(json).unwrap()
}

#[test]
fn a_run_says_what_it_is_at_besides_its_rows() {
    let mut c = Conversation::default();
    let heard = |c: &mut Conversation, json| {
        let frame = frame(json);
        c.hears(&frame);
        match frame {
            AttachFrame::Attached { run, rows, .. } => drop(c.attached(run, rows)),
            AttachFrame::Patch { patch, .. } => drop(c.apply(patch)),
            _ => {}
        }
        c.turn_moved(false)
    };
    let phase = |now: Option<Option<TurnNow>>| now.unwrap().unwrap().phase;
    assert_eq!(c.turn_moved(false), None);
    let head = serde_json::json!({"kind":"attached","run":"r","startedAt":1000,"seq":1,"unsent":true,
        "rows":[{"role":"user","text":"Go","run":"r"}]});
    let now = heard(&mut c, head).unwrap().unwrap();
    assert_eq!(
        (now.phase, now.started_at),
        (TurnPhase::Preparing, Some(1000.0))
    );
    // It is thinking once its request left, and refused until anything else comes.
    let sent = serde_json::json!({"kind":"fact","seq":2,"fact":{"kind":"sent"}});
    assert_eq!(phase(heard(&mut c, sent)), TurnPhase::Thinking);
    let retry = serde_json::json!({"kind":"fact","seq":3,
        "fact":{"kind":"provider_retry","attempt":2,"nextAttemptAt":9000,"status":529}});
    let now = heard(&mut c, retry).unwrap().unwrap();
    assert_eq!(
        (now.phase, now.refused, now.attempt, now.retry_at),
        (TurnPhase::Retrying, Some(529), 2, Some(9000.0))
    );
    // Its row says the step itself, then its words are news to nobody.
    let step = serde_json::json!({"kind":"patch","seq":4,"patch":{"op":"append","row":{"role":"assistant","text":"","run":"r",
        "tools":[{"id":"t","name":"Bash","category":"execute","status":"in_progress","target":"pnpm test"}]}}});
    assert_eq!(phase(heard(&mut c, step)), TurnPhase::Working);
    let words = |text| serde_json::json!({"kind":"patch","seq":5,"patch":{"op":"text","index":1,"text":text}});
    assert_eq!(phase(heard(&mut c, words("Done"))), TurnPhase::Thinking);
    assert_eq!(heard(&mut c, words(".")), None);
    // A screen made again is told whatever was said before.
    assert!(c.turn_moved(true).is_some());
    // Its card says whom it waits on, and that a person ended it.
    let card = |status: &str, running: u32| -> AgentSummary {
        serde_json::from_value(serde_json::json!({
            "id": "c1", "status": status, "provider": "claude", "harness": "native", "updatedAt": 1,
            "subagents": {"running": running, "total": 3},
            "attention": {"plan": false, "question": false, "permission": false, "capability": false, "credential": false, "conflict": false},
        }))
        .unwrap()
    };
    c.card_is(&card("running", 2));
    let now = c.turn_moved(false).unwrap().unwrap();
    assert_eq!((now.phase, now.children), (TurnPhase::Children, 2));
    c.card_is(&card("stopping", 2));
    assert_eq!(phase(c.turn_moved(false)), TurnPhase::Stopping);
    c.card_is(&card("awaiting", 0));
    // A card waits on the person, and is the prompt itself.
    let asks = serde_json::json!({"kind":"patch","seq":6,"patch":{"op":"append","row":{"role":"assistant","text":"","run":"r",
        "question":{"requestId":"q","status":"pending","questions":[]}}}});
    assert_eq!(heard(&mut c, asks), Some(None));
    c.ended();
    assert_eq!(c.turn_moved(true), None);
}

/// The row that marks a new topic, with what its session was told under `note`.
fn topic_mark(run: Option<&str>, note: Option<&str>) -> TranscriptRow {
    let mut json = serde_json::json!({
        "role": "notice", "text": "New topic", "run": run,
        "noticeCode": { "code": "freshStart", "params": { "why": "topic" } },
    });
    if let Some(title) = note {
        json["notes"] = serde_json::json!([{ "title": title, "text": "Answer in Polish." }]);
    }
    serde_json::from_value(json).unwrap()
}

/// `|` over each row that opens a topic, `-` for one past, `=` for one that is not, `.` for one not drawn.
fn look(c: &mut Conversation) -> String {
    (0..c.len())
        .map(|at| {
            let drawn = c.rendered(at).unwrap();
            let has = |kind| drawn.1.spans.chunks(4).any(|quad| quad[2] == kind);
            let line = if has(crate::render::SPAN_TOPIC) {
                "|"
            } else {
                ""
            };
            let shade = match drawn.0 {
                row::KIND_HIDDEN => ".",
                _ if has(crate::render::SPAN_PAST) => "-",
                _ => "=",
            };
            format!("{line}{shade}")
        })
        .collect()
}

fn look_of(rows: Vec<TranscriptRow>) -> String {
    let mut c = Conversation::default();
    c.reset(page(rows, 0, false));
    look(&mut c)
}

#[test]
fn the_latest_topic_has_a_line_over_it_and_what_stands_above_it_is_past() {
    let mut rows = vec![
        row(Role::User, "Fix the header", Some("a")),
        row(Role::Assistant, "Fixed.", Some("a")),
    ];
    assert_eq!(look_of(rows.clone()), "==");
    rows.extend([
        row(Role::User, "Plan the trip", Some("b")),
        topic_mark(Some("b"), None),
        row(Role::Assistant, "Where to?", Some("b")),
    ]);
    assert_eq!(look_of(rows.clone()), "--|=.=");
    // The line of a topic since left fades with it.
    rows.extend([
        row(Role::User, "The invoice", Some("c")),
        topic_mark(Some("c"), None),
    ]);
    assert_eq!(look_of(rows), "--|-.-|=.");
    // Rows that name no run: the words said just above the mark.
    let unnamed = vec![
        row(Role::User, "Hi", None),
        row(Role::Assistant, "Hello.", None),
        row(Role::User, "Now this", None),
        topic_mark(None, None),
    ];
    assert_eq!(look_of(unnamed), "--|=.");
    // Nothing above to leave: the mark says it where it stands.
    let first = vec![
        row(Role::User, "Plan the trip", Some("b")),
        topic_mark(Some("b"), None),
    ];
    assert_eq!(look_of(first), "==");
}

#[test]
fn a_topic_a_report_opened_starts_a_turn_of_its_own() {
    let report = |run: &str| -> TranscriptRow {
        serde_json::from_value(serde_json::json!({
            "role": "user", "text": "Your subagent finished.", "run": run,
            "agentWords": { "kind": "child", "from": "w", "sent": "It passes." },
        }))
        .unwrap()
    };
    // Its report is drawn in no block of the topic before it.
    let mut rows = vec![
        row(Role::User, "Fix the header", Some("a")),
        report("a"),
        report("b"),
        topic_mark(Some("b"), None),
        row(Role::Assistant, "It passes.", Some("b")),
    ];
    assert_eq!(look_of(rows.clone()), "--|=.=");
    assert_eq!(layout::turn_of(&rows, 1), (0, 2));
    assert_eq!(layout::turn_of(&rows, 4), (2, 5));
    rows.truncate(3);
    assert_eq!(layout::turn_of(&rows, 1), (0, 3));
}

#[test]
fn what_a_topics_session_was_told_stays_under_its_line() {
    let rows = vec![
        row(Role::Assistant, "Fixed.", Some("a")),
        row(Role::User, "Plan the trip", Some("b")),
        topic_mark(Some("b"), Some("Standing preferences")),
    ];
    assert_eq!(look_of(rows.clone()), "-|==");
    let mut c = Conversation::default();
    c.reset(page(rows, 0, false));
    let told = c.rendered(2).unwrap().1.text.clone();
    assert!(told.contains("Standing preferences") && !told.contains("New topic"));
}

#[test]
fn a_topic_that_starts_draws_every_row_again_and_one_paged_in_above_moves_nothing() {
    let mut c = Conversation::default();
    c.reset(page(
        vec![
            row(Role::User, "Fix the header", Some("a")),
            row(Role::Assistant, "Fixed.", Some("a")),
        ],
        2,
        true,
    ));
    c.attached(
        "b".into(),
        vec![row(Role::User, "Plan the trip", Some("b"))],
    );
    assert_eq!(look(&mut c), "===");
    let changes = c.apply(TranscriptPatch::Append {
        row: Box::new(topic_mark(Some("b"), None)),
    });
    assert_eq!(changes.last(), Some(&Change::Changed { at: 0, count: 4 }));
    assert_eq!(look(&mut c), "--|=.");
    let older = page(
        vec![
            row(Role::User, "Hi", Some("z")),
            row(Role::Assistant, "Hello.", Some("z")),
        ],
        0,
        false,
    );
    assert!(
        !c.older(older)
            .contains(&Change::Changed { at: 0, count: 6 })
    );
    assert_eq!(look(&mut c), "----|=.");
}
