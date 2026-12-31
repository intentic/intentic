//! What the bottom bar's tiles count, each rule pinned on samples where it reads true and where it reads false, and the
//! "Needs you" list as the daemon judges it.

use crate::contract::{Samples, assert_daemon_route};
use intentic_mobile::wire::alerts::{ALERTS, AlertState, Alerts};
use intentic_mobile::wire::counts::{
    self, AgentsAttention, AudienceRead, CiDiskKind, DeviceRuns, Hosts, NeedsYou, NeedsYouWhat,
    Panels, Removing, RunState, RunTargets, S2sTaskState, S2sTasks, S2sThreads, SettingsRead,
};
use intentic_mobile::wire::git::GitChanges;
use serde_json::Value;

/// The sample of that name, whatever order the file's map keeps.
fn named<'a, T>(samples: &'a [(String, T)], label: &str) -> &'a T {
    samples
        .iter()
        .find(|(name, _)| name == label)
        .map(|(_, sample)| sample)
        .unwrap_or_else(|| panic!("no sample named {label}"))
}

/// Writes `part`'s fields over `base`, object by object.
fn overlay(base: &mut Value, part: &Value) {
    match (base, part) {
        (Value::Object(base), Value::Object(part)) => {
            for (key, value) in part {
                overlay(base.entry(key.clone()).or_insert(Value::Null), value);
            }
        }
        (base, part) => *base = part.clone(),
    }
}

#[test]
fn tiles_and_needs_you() {
    let mut samples = Samples::load("counts.json");

    // Messages: unread threads, contact requests, and contacts' tasks held for an Allow.
    let threads = samples.checked::<S2sThreads>("S2sThreadsListSchema");
    let tasks = samples.checked::<S2sTasks>("S2sContactTasksSchema");
    let waiting = named(&threads, "two unread threads and a contact request");
    let read = named(&threads, "everything read");
    let some_held = named(&tasks, "one held, one running, one finished");
    let none_held = named(&tasks, "nothing held");
    let states: Vec<&S2sTaskState> = some_held.tasks.iter().map(|task| &task.state).collect();
    assert_eq!(
        states,
        [
            &S2sTaskState::Held,
            &S2sTaskState::Running,
            &S2sTaskState::Finished
        ]
    );
    assert_eq!(none_held.tasks[0].state, S2sTaskState::Declined);
    assert_eq!((waiting.unread_threads(), waiting.requests()), (2, 1));
    assert_eq!(waiting.waiting(Some(some_held)), 4);
    assert_eq!(waiting.waiting(None), 3);
    assert_eq!(waiting.waiting(Some(none_held)), 3);
    assert_eq!(read.waiting(None), 0);
    assert_eq!(read.waiting(Some(some_held)), 1);
    let unlisted: S2sThreads =
        serde_json::from_value(serde_json::json!({ "threads": [] })).unwrap();
    assert_eq!(unlisted.requests(), 0);

    // Run: whether a repository's program runs here, and which computers to ask about theirs.
    let panels = samples.checked::<Panels>("PanelsListSchema");
    let running = named(&panels, "a dev server running");
    let stopped = named(&panels, "installed, nothing running");
    let none = named(&panels, "no panels");
    assert!(running.running() && !running.is_empty());
    assert!(!stopped.running() && !stopped.is_empty());
    assert!(!none.running() && none.is_empty());
    let targets = samples.checked::<RunTargets>("RunTargetsListSchema");
    assert_eq!(
        named(&targets, "three computers, one to ask").devices_to_ask(),
        ["studio"]
    );
    assert!(named(&targets, "no computers").devices_to_ask().is_empty());
    let runs = samples.checked::<DeviceRuns>("DeviceRunsSchema");
    let program = named(&runs, "a program running");
    assert_eq!(program.runs[0].state, RunState::Running);
    assert_eq!(program.runs[1].state, RunState::Ended);
    assert!(program.up());
    assert!(!named(&runs, "only ended runs").up());
    let unsure = named(&runs, "a computer that cannot say");
    assert_eq!(unsure.runs[0].state, RunState::Unknown);
    assert!(unsure.up());

    // The "Needs you" list: every row with the parts its sentence names, and a kind from a newer sandbox read past.
    let needs = samples.checked::<NeedsYou>("NeedsYouSchema");
    let rows = &named(&needs, "every row there is").rows;
    assert!(rows.iter().all(|row| row.what != NeedsYouWhat::Other));
    let NeedsYouWhat::Disk { pressure } = &rows[0].what else {
        panic!("not the disk: {:?}", rows[0]);
    };
    assert_eq!(pressure.free_percent(), 7);
    let left: Vec<Option<&Removing>> = rows
        .iter()
        .filter_map(|row| match &row.what {
            NeedsYouWhat::Away { left, .. } => Some(left.as_ref().map(|left| &left.removing)),
            _ => None,
        })
        .collect();
    assert_eq!(left, [None, Some(&Removing::Agent), Some(&Removing::Link)]);
    assert!(rows.iter().any(|row| matches!(
        &row.what,
        NeedsYouWhat::CiDisk { trouble, .. } if trouble.kind == CiDiskKind::Stopped
    )));
    assert!(named(&needs, "nothing").rows.is_empty());
    let newer: NeedsYou = serde_json::from_value(serde_json::json!({
        "rows": [{ "kind": "printerOnFire", "owed": true, "printer": "lp0" }, { "kind": "gpu", "owed": true }]
    }))
    .unwrap();
    assert_eq!(newer.rows[0].what, NeedsYouWhat::Other);
    assert_eq!(newer.rows[1].what, NeedsYouWhat::Gpu);

    let hosts = samples.checked::<Hosts>("HostsListSchema");
    // Live: the computers whose native side answers, or any side of one seen only through a distro.
    assert_eq!(named(&hosts, "two computers, one away").live(), 1);
    assert_eq!(named(&hosts, "all here").live(), 1);
    assert_eq!(
        named(&hosts, "a native side asleep, its distro awake").live(),
        1
    );
    let attention = samples.checked::<AgentsAttention>("AgentsAttentionSchema");
    assert_eq!(
        *named(&attention, "three need you, two working"),
        AgentsAttention {
            needs_you: 3,
            working: 2
        }
    );

    // The settings hold a hundred required fields, of which the view keeps what agents do while the owner is
    // away: each sample is checked whole, read as the view, and the view written over it with its own fields taken out gives the
    // sample back.
    let settings = samples.checked::<Value>("ServedSettingsSchema");
    for (label, left) in [
        ("the owner at the editor", None),
        ("the owner on their way out", Some(1_765_700_000_000)),
    ] {
        let whole = named(&settings, label);
        let view: SettingsRead = serde_json::from_value(whole.clone()).unwrap();
        let away = view.when_away.as_ref().unwrap();
        assert_eq!((away.after_minutes, away.left_at), (30, left), "{label}");
        let mut written = whole.clone();
        written["whenAway"]
            .as_object_mut()
            .unwrap()
            .remove("leftAt");
        overlay(&mut written, &serde_json::to_value(&view).unwrap());
        assert_eq!(
            &written, whole,
            "{label}: the view does not write back what it read"
        );
    }

    let said = samples.checked::<AudienceRead>("MemberAudienceSchema");
    assert!(named(&said, "run hands-off, in plain words").hands_off());
    assert!(!named(&said, "run hands-on, in git's words").hands_off());
    // Git's own where it does not say.
    assert!(!named(&said, "a sandbox from before the mode, where nobody chose").hands_off());

    // The alerts: who wrote the words one is about, and what came of it.
    let alerts = samples.checked::<Alerts>("AlertsListSchema");
    let raised = &named(&alerts, "one of each").alerts;
    assert!(
        raised
            .iter()
            .all(|alert| !matches!(alert.state, AlertState::Other(_)))
    );
    assert_eq!(
        raised[1].outcome.as_ref().map(|outcome| outcome.ok),
        Some(false)
    );

    samples.finish();

    for route in [
        ALERTS,
        counts::AUDIENCE,
        counts::THREADS,
        counts::TASKS,
        counts::PANELS,
        counts::RUN_TARGETS,
        counts::RUNS_ACTIVE,
        counts::NEEDS_YOU,
        counts::HOSTS,
        counts::ATTENTION_MINE,
        counts::SETTINGS,
        counts::SETTINGS_PATCH,
    ] {
        assert_daemon_route(route);
    }
    assert_eq!(counts::runs_query("studio pc"), "?device=studio%20pc");
}

#[test]
fn recordable_changes() {
    // git.json is read whole (and finished) by composer.rs's branches test; this reads its changes for the Workspace
    // tile's count.
    let mut samples = Samples::load("git.json");
    let changes = samples.checked::<GitChanges>("GitChangesSchema");
    assert_eq!(
        named(&changes, "two repositories, one with changes").recordable(),
        1
    );
    let cut = named(&changes, "with scratch folders, cut short");
    let root = &cut.repos[0];
    assert_eq!(root.truncated.as_ref().map(|cut| cut.unstaged), Some(50));
    assert_eq!(root.scratch.as_ref().unwrap()[1].path.as_str(), "dist/");
    // root: 1 conflict + 2 staged + 2 unstaged (`.env` and `dist/`'s rows are scratch; `distribution.txt` is not under
    // `dist/`) + 50 cut, less the 38 of `dist/`'s 40 files not listed = 17. site: 3 staged + 5 + 10 cut, less
    // `public/build/`'s 199 unlisted capped at the 10 cut = 8. intentic: 1.
    assert_eq!(cut.recordable(), 26);
    assert_eq!(GitChanges::default().recordable(), 0);
}

#[test]
fn files_each_conversation_landed() {
    let changes: GitChanges = serde_json::from_value(serde_json::json!({"repos": [
        {
            "repo": "root",
            "staged": [{"path": "a.ts", "status": "M"}],
            // `a.ts` again is the one file edited past what was staged.
            "unstaged": [
                {"path": "a.ts", "status": "M"},
                {"path": "new.ts", "from": "old.ts", "status": "R"},
                {"path": "mine.ts", "status": "M"},
            ],
            "origins": {"a.ts": ["c2", "c1"], "old.ts": ["c1"], "new.ts": ["c1"]},
        },
        {"repo": "site", "unstaged": [{"path": "a.ts", "status": "M"}], "origins": {"a.ts": ["c1"]}},
        {"repo": "docs", "unstaged": [{"path": "a.ts", "status": "M"}]},
    ]}))
    .unwrap();
    let landed: Vec<_> = changes.by_agent().into_iter().collect();
    assert_eq!(landed, [("c1".to_owned(), 3), ("c2".to_owned(), 1)]);
}
