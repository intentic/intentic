//! What the bottom bar's tiles and the "Needs you" list count, each rule pinned on samples where it reads true and
//! where it reads false.

use crate::contract::{Samples, assert_daemon_route};
use intentic_mobile::wire::counts::{
    self, AccessRequests, AgentsAttention, Backup, BackupState, DeviceRuns, DiskLevel,
    DiskPressure, Environment, Extensions, Hosts, Panels, RunState, RunTargets, S2sTaskState,
    S2sTasks, S2sThreads, SettingsRead, SyncStatus,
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

    // The "Needs you" list.
    let disks = samples.checked::<DiskPressure>("DiskPressureSchema");
    let low = named(&disks, "low, after reaping");
    let reaping = named(&disks, "reaping by itself");
    assert_eq!(
        (&low.level, &reaping.level),
        (&DiskLevel::Low, &DiskLevel::Reaping)
    );
    assert!(low.pressing() && !reaping.pressing());
    let hosts = samples.checked::<Hosts>("HostsListSchema");
    assert_eq!(named(&hosts, "two computers, one away").away(), 1);
    assert_eq!(named(&hosts, "all here").away(), 0);
    // Live: the computers whose native side answers, or any side of one seen only through a distro.
    assert_eq!(named(&hosts, "two computers, one away").live(), 1);
    assert_eq!(named(&hosts, "all here").live(), 1);
    assert_eq!(
        named(&hosts, "a native side asleep, its distro awake").live(),
        1
    );
    let sync = samples.checked::<SyncStatus>("SyncStatusSchema");
    assert!(named(&sync, "a watcher stopped on one machine").stopped());
    let unenrolled = named(&sync, "not enrolled");
    assert!(unenrolled.machines.is_none() && !unenrolled.stopped());
    let backups = samples.checked::<Backup>("BackupStatusSchema");
    let secret = named(&backups, "one repository stopped by a secret");
    let states: Vec<&BackupState> = secret.repos.iter().map(|repo| &repo.state).collect();
    assert_eq!(
        states,
        [
            &BackupState::BackedUp,
            &BackupState::Problem,
            &BackupState::Waiting
        ]
    );
    assert_eq!(secret.problems(), 1);
    assert_eq!(named(&backups, "all backed up").problems(), 0);
    let environments = samples.checked::<Environment>("EnvironmentSchema");
    let both = named(&environments, "a rebuild waiting and a proposal to review");
    assert!(both.rebuild_needed() && both.proposed());
    let built = named(&environments, "built from what was approved");
    assert!(!built.rebuild_needed() && !built.proposed());
    let first = named(&environments, "a first proposal, nothing approved yet");
    assert!(!first.rebuild_needed() && first.proposed());
    // Approved but never built: no applied hash reads as a rebuild waiting.
    let never_built = Environment {
        applied_hash: None,
        ..built.clone()
    };
    assert!(never_built.rebuild_needed());
    let extensions = samples.checked::<Extensions>("ExtensionsListSchema");
    assert_eq!(
        named(&extensions, "one installed, one waiting for approval").waiting(),
        1
    );
    assert_eq!(named(&extensions, "nothing waiting").waiting(), 0);
    let requests = samples.checked::<AccessRequests>("AccessRequestsSchema");
    assert_eq!(named(&requests, "two people asking").count(), 2);
    let attention = samples.checked::<AgentsAttention>("AgentsAttentionSchema");
    assert_eq!(
        *named(&attention, "three need you, two working"),
        AgentsAttention {
            needs_you: 3,
            working: 2
        }
    );

    // The settings hold a hundred required fields, of which the view keeps the GPU pause and the night hours: each
    // sample is checked whole, read as the view, and the view written over it with its own fields taken out gives the
    // sample back.
    let settings = samples.checked::<Value>("SandboxSettingsSchema");
    for (label, paused, asleep) in [
        ("GPU work paused after a reset", true, None),
        ("GPU free to use", false, Some(1_765_700_000_000)),
    ] {
        let whole = named(&settings, label);
        let view: SettingsRead = serde_json::from_value(whole.clone()).unwrap();
        assert_eq!(view.gpu_paused(), paused, "{label}");
        let hours = view.night_hours.as_ref().unwrap();
        assert_eq!(
            (hours.from.as_str(), hours.asleep_since),
            ("23:00", asleep),
            "{label}"
        );
        let mut written = whole.clone();
        written["gpu"].as_object_mut().unwrap().remove("pausedFor");
        written["nightHours"]
            .as_object_mut()
            .unwrap()
            .remove("asleepSince");
        overlay(&mut written, &serde_json::to_value(&view).unwrap());
        assert_eq!(
            &written, whole,
            "{label}: the view does not write back what it read"
        );
    }

    samples.finish();

    for route in [
        counts::THREADS,
        counts::TASKS,
        counts::PANELS,
        counts::RUN_TARGETS,
        counts::RUNS_ACTIVE,
        counts::DISK,
        counts::HOSTS,
        counts::SYNC,
        counts::BACKUP,
        counts::ENVIRONMENT,
        counts::EXTENSIONS,
        counts::ACCESS_REQUESTS,
        counts::ATTENTION_MINE,
        counts::SETTINGS,
        counts::SETTINGS_SET,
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
