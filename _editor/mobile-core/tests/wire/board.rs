//! Phase 1 on the daemon: signing in, the `/events` stream, and the board's roster.

use crate::contract::{Samples, assert_daemon_route};
use intentic_mobile::wire::agents::{self, AgentStatus, AgentSummary, AgentsList};
use intentic_mobile::wire::events::{self, SystemEvent};
use intentic_mobile::wire::lanes::Lane;
use intentic_mobile::wire::session::{
    self, DaemonSession, PasskeyRequired, Refusal, RefusalReason,
};

#[test]
fn session() {
    let mut samples = Samples::load("session.json");
    let sessions = samples.checked::<DaemonSession>("DaemonSessionSchema");
    assert_eq!(sessions[0].1.email, "ada@example.com");
    let step_ups = samples.checked::<PasskeyRequired>("PasskeyRequiredSchema");
    assert_eq!(step_ups.len(), 2);
    let refusals = samples.decoded::<Refusal>("Refusal");
    let reasons: Vec<Option<RefusalReason>> = refusals
        .iter()
        .map(|(_, refusal)| refusal.reason.clone())
        .collect();
    assert!(reasons.contains(&Some(RefusalReason::PlatformKeyUnknown)));
    assert!(reasons.contains(&Some(RefusalReason::EmailSignInOff)));
    samples.finish();
    assert_daemon_route(session::SESSION);
}

#[test]
fn events() {
    let mut samples = Samples::load("events.json");
    for (label, event) in samples.checked::<SystemEvent>("SystemEventSchema") {
        // A frame of a kind this build reads must land in its own variant: `Other` would mean a shape it cannot read.
        let ignored = label.contains("ignores");
        assert_eq!(
            matches!(event, SystemEvent::Other(_)),
            ignored,
            "{label}: {event:?}"
        );
        if let SystemEvent::Hello(hello) = &event {
            assert!(!hello.workspace_id.is_empty());
        }
    }
    for (label, event) in samples.decoded::<SystemEvent>("SystemEvent") {
        assert!(matches!(event, SystemEvent::Other(_)), "{label}");
    }
    samples.finish();
    assert_daemon_route(events::EVENTS);
    assert_eq!(
        events::events_query(Some("c_8b1e")),
        "?clientId=c_8b1e&capacity=true"
    );
}

#[test]
fn board() {
    let mut samples = Samples::load("agents.json");
    let cards = samples.checked::<AgentSummary>("AgentSummarySchema");
    let card = |label: &str| {
        &cards
            .iter()
            .find(|(name, _)| name.starts_with(label))
            .unwrap()
            .1
    };
    let lane = |label: &str| card(label).lane();
    assert_eq!(lane("running"), Lane::Active);
    assert_eq!(lane("waiting on a permission"), Lane::Attention);
    assert_eq!(lane("a spent allowance booked"), Lane::Active);
    assert_eq!(lane("a child that stopped"), Lane::Active);
    assert_eq!(lane("watching a CI run"), Lane::Attention);
    assert_eq!(lane("landed"), Lane::Finished);
    assert_eq!(lane("a land your own edits block"), Lane::Attention);
    let left = card("work its last turn left undone");
    assert_eq!(left.lane(), Lane::Attention);
    let rides = left.board.as_ref().unwrap().rides.as_ref().unwrap();
    assert_eq!(
        (rides.under.as_str(), rides.asks),
        ("cnv_rename", Lane::Attention)
    );
    let open = left.left_open.as_ref().unwrap();
    assert_eq!(open.run, "run_left");
    assert_eq!(open.items[0].asks, Some(agents::LeftOpenAsks::YesNo));
    assert_eq!(open.items[1].kind, Some(agents::LeftOpenKind::Rollout));
    assert!(open.items[1].secret.is_none() && open.items[2].secret.is_some());
    let asked = open.items[3].card.as_ref().unwrap();
    assert_eq!(
        (asked.conversation_id.as_str(), asked.need.as_deref()),
        ("cnv_rename", Some("need-0001"))
    );
    let running = card("running");
    assert!(!running.unread() && running.status == AgentStatus::Running);
    assert!(!card("a spent allowance").unread() && card("a child that stopped").unread());
    let picked = card("picked onto").picked.as_ref().unwrap();
    assert_eq!(picked.provider, "claude");
    assert_eq!(
        (picked.account.as_deref(), picked.effort.as_deref()),
        (Some("claude-team"), None)
    );
    let marked = card("a marked child");
    assert_eq!(marked.auto_approve, Some(agents::AutoApprove::Inherited));
    assert_eq!(marked.checklist.as_ref().unwrap().doing, Some(1.0));
    assert!(marked.unfinished.as_ref().unwrap().at.is_some() && marked.failure_own == Some(true));
    let lists = samples.checked::<AgentsList>("AgentsListSchema");
    assert_eq!(lists[0].1.held.len(), 1);
    samples.finish();
    for route in [
        agents::AGENTS,
        agents::AGENT,
        agents::SEEN,
        agents::SEEN_ALL,
    ] {
        assert_daemon_route(route);
    }
}

/// The check that keeps the types honest refuses a renamed field and a missing required one.
#[test]
fn the_check_bites() {
    use crate::contract::is_valid;
    let session = serde_json::json!({ "token": "t", "expiresAt": 1, "email": "ada@example.com" });
    assert!(is_valid("DaemonSessionSchema", &session));
    let renamed = serde_json::json!({ "token": "t", "expires_at": 1, "email": "ada@example.com" });
    assert!(!is_valid("DaemonSessionSchema", &renamed));
    let short = serde_json::json!({ "token": "t", "expiresAt": 1 });
    assert!(!is_valid("DaemonSessionSchema", &short));
}

/// The same for a field deep inside a recursive schema (a tool card in the attach head, reached through `$ref`).
#[test]
fn the_check_reaches_nested_rows() {
    use crate::contract::is_valid;
    let head = |tool: serde_json::Value| {
        serde_json::json!({
            "kind": "attached", "run": "r", "startedAt": 1, "seq": 1,
            "rows": [{ "role": "assistant", "text": "", "tools": [tool] }]
        })
    };
    let tool =
        serde_json::json!({ "id": "t", "name": "Read", "category": "read", "status": "completed" });
    assert!(is_valid("AttachFrameSchema", &head(tool.clone())));
    let mut renamed = tool;
    renamed["exit_code"] = serde_json::json!(1);
    assert!(!is_valid("AttachFrameSchema", &head(renamed)));
}

/// Area 1 (board & navigation): acting on agents by id, as a card's menu and a conversation's both do.
#[test]
fn acting_on_agents() {
    use intentic_mobile::wire::act::{
        self, AgentAutoApprove, AgentIds, AgentLand, AgentReact, AgentRename, AgentSearchResult,
        AgentStopFamily, AgentStopWatching, AgentsArchived, AgentsMoved, AgentsRemoved,
        AutoApproved, FamilyStopped, LandResult, StopAnswer,
    };
    let mut samples = Samples::load("board-acts.json");
    samples.checked::<AgentIds>("AgentIdsSchema");
    let archived = samples.checked::<AgentsArchived>("AgentsArchivedSchema");
    assert!(
        archived
            .iter()
            .any(|(_, answer)| answer.moved.is_empty() && !answer.failed.is_empty())
    );
    samples.checked::<AgentsRemoved>("AgentsRemovedSchema");
    let restored = samples.checked::<AgentsMoved>("AgentsMovedSchema");
    assert_eq!(restored[0].1.moved.len(), 1);
    samples.checked::<AgentRename>("AgentRenameSchema");
    samples.checked::<AgentLand>("AgentLandSchema");
    let lands = samples.checked::<LandResult>("LandResultSchema");
    let refused = lands.iter().find(|(_, land)| !land.landed).unwrap();
    assert_eq!(
        refused.1.conflicts.as_ref().unwrap()[0].paths[0].path,
        "src/app.ts"
    );
    samples.checked::<AgentReact>("AgentReactSchema");
    samples.checked::<AgentAutoApprove>("AgentAutoApproveSchema");
    let marked = samples.decoded::<AutoApproved>("AutoApproved");
    assert_eq!(
        marked[0].1.agents[0].auto_approve,
        Some(agents::AutoApprove::Own)
    );
    samples.checked::<AgentStopFamily>("AgentStopFamilySchema");
    samples.checked::<FamilyStopped>("AgentFamilyStoppedSchema");
    samples.checked::<AgentStopWatching>("AgentStopWatchingSchema");
    let stops = samples.checked::<StopAnswer>("AgentStopAnswerSchema");
    assert!(
        stops
            .iter()
            .any(|(_, stop)| !stop.stopped && stop.stop_reason.is_some())
    );
    let found = samples.checked::<AgentSearchResult>("AgentSearchResultSchema");
    assert_eq!(
        found[0].1.matches[0].snippet.as_ref().unwrap().speaker,
        "user"
    );
    samples.finish();
    for route in [
        act::ARCHIVE,
        act::UNARCHIVE,
        act::PURGE,
        act::RENAME,
        act::NEW_TOPIC,
        act::LAND,
        act::REACT,
        act::AUTO_APPROVE,
        act::STOP_FAMILY,
        act::STOP_WATCHING,
        act::SEARCH,
        act::ARCHIVED,
    ] {
        assert_daemon_route(route);
    }
    assert_eq!(
        act::search_query("ui ", true),
        "?query=ui%20&caseSensitive=true"
    );
}
