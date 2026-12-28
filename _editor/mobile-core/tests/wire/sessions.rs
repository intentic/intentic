//! Area 4 (conversation chrome) on the daemon: the session sheet's changes, the strips' reads, going back to a message.

use crate::contract::{Samples, assert_daemon_route, lock};
use intentic_mobile::wire::act::{
    AgentAutoApprove, AgentIds, AgentLand, AgentReact, AgentRename, AgentsArchived, AgentsMoved,
    AutoApproved, ForkFiles, LandResult, Reply, SendMessage,
};
use intentic_mobile::wire::agents::{AgentPress, AgentSummary, AutoApprove, EndingReason};
use intentic_mobile::wire::session_acts::{
    self, AgentAutoLand, AgentId, AgentNotify, AgentProceed, AgentSetAsideLeftOpen, AgentStopJob,
    GuardrailsView, LeftOpenPick, RewindResult, RewindTurn, SecretAnswer, SecretKept,
    SettingsRules, TellWhenDone,
};

#[test]
fn session_changes_and_reads() {
    let mut samples = Samples::load("sessions.json");
    let summaries = samples.checked::<AgentSummary>("AgentSummarySchema");
    let held = &summaries[1].1;
    assert_eq!(held.auto_land, Some(false));
    assert_eq!(held.auto_approve, Some(AutoApprove::Own));
    assert!(matches!(
        &held.press,
        Some(AgentPress::Continue { ending }) if ending.reason == EndingReason::Limit
    ));
    let wall = &summaries[0].1;
    assert_eq!(wall.failure_repeats, Some(3));
    assert_eq!(wall.press, Some(AgentPress::None));
    let lands = samples.checked::<AgentAutoLand>("AgentAutoLandSchema");
    // Clearing is sent as null: the schema requires the key.
    assert!(lands.iter().any(|(_, land)| land.auto_land.is_none()));
    samples.checked::<AgentProceed>("AgentProceedSchema");
    samples.checked::<AgentNotify>("AgentNotifySchema");
    samples.checked::<TellWhenDone>("TellWhenDoneSchema");
    samples.checked::<AgentId>("AgentIdSchema");
    samples.checked::<AgentStopJob>("AgentStopJobSchema");
    let aside = samples.checked::<AgentSetAsideLeftOpen>("AgentSetAsideLeftOpenSchema");
    assert_eq!(aside[0].1.answers["q1"].pick, Some(LeftOpenPick::Yes));
    let given = samples.checked::<SecretAnswer>("SecretAnswerInputSchema");
    assert_eq!(given[0].1.asked, "Give the database password.");
    let kept = samples.checked::<SecretKept>("SecretAnswerSchema");
    assert_eq!(kept[0].1.reference(), "{{secret:DATABASE_PASSWORD}}");
    samples.checked::<RewindTurn>("RewindTurnSchema");
    samples.checked::<RewindResult>("RewindResultSchema");
    let guardrails = samples.checked::<GuardrailsView>("GuardrailsViewSchema");
    let proceeds: Vec<bool> = guardrails
        .iter()
        .map(|(_, view)| view.proceeds_by_default())
        .collect();
    assert_eq!(proceeds, [true, false]);
    let runs = samples.checked::<SendMessage>("AgentRunSchema");
    assert!(runs.iter().any(|(_, run)| {
        run.fork_of
            .as_ref()
            .is_some_and(|fork| fork.files == ForkFiles::Then)
    }));
    assert!(runs.iter().any(|(_, run)| run.continues.is_some()));
    let replies = samples.checked::<Reply>("AgentReplySchema");
    assert!(
        replies
            .iter()
            .all(|(_, reply)| matches!(reply, Reply::Permission { .. }))
    );
    // The settings hold a hundred fields; the land rule's view is checked against the rules' own schema.
    let rule_schema = &lock()["SandboxSettingsSchema"]["properties"]["rules"]["items"];
    let validator = jsonschema::draft202012::new(rule_schema).expect("the rule schema compiles");
    let read: Vec<(String, SettingsRules)> = samples.decoded::<SettingsRules>("SettingsRules");
    for (label, settings) in &read {
        for rule in serde_json::to_value(settings).unwrap()["rules"]
            .as_array()
            .unwrap()
        {
            let mut rule = rule.clone();
            // The view drops the id and label it does not read; the schema requires them.
            rule["id"] = "rule".into();
            rule["label"] = "Rule".into();
            assert!(validator.is_valid(&rule), "{label}: {rule}");
        }
    }
    let lands: Vec<bool> = read
        .iter()
        .map(|(_, settings)| settings.lands_by_default())
        .collect();
    assert_eq!(lands, [false, true, true]);
    let hands_off: Vec<bool> = read
        .iter()
        .map(|(_, settings)| settings.hands_off())
        .collect();
    assert_eq!(hands_off, [false, false, true]);
    area_one_acts(&mut samples);
    samples.finish();
    for route in [
        session_acts::AUTO_LAND,
        session_acts::PROCEED,
        session_acts::NOTIFY,
        session_acts::TELL_WHEN_DONE,
        session_acts::DISCARD,
        session_acts::STOP_JOB,
        session_acts::REWIND,
        session_acts::SETTINGS,
        session_acts::GUARDRAILS,
        session_acts::CARD,
        session_acts::SET_ASIDE_LEFT_OPEN,
        session_acts::KEEP_SECRET,
    ] {
        assert_daemon_route(route);
    }
}

/// Area 1's acts as the session sheet sends them, read through area 1's views (`wire/act.rs`).
fn area_one_acts(samples: &mut Samples) {
    let ids = samples.checked::<AgentIds>("AgentIdsSchema");
    assert!(ids.iter().any(|(_, input)| input.ids.len() == 2));
    samples.checked::<AgentRename>("AgentRenameSchema");
    samples.checked::<AgentLand>("AgentLandSchema");
    samples.checked::<AgentReact>("AgentReactSchema");
    samples.checked::<AgentAutoApprove>("AgentAutoApproveSchema");
    let archived = samples.checked::<AgentsArchived>("AgentsArchivedSchema");
    let refused = &archived
        .iter()
        .find(|(label, _)| label == "one refused")
        .unwrap()
        .1;
    assert!(refused.moved.is_empty() && refused.failed[0].reason.contains("locked"));
    for (_, restored) in samples.checked::<AgentsMoved>("AgentsMovedSchema") {
        assert_eq!(restored.moved.len(), 1);
    }
    let landed = samples.checked::<LandResult>("LandResultSchema");
    let blocked = &landed
        .iter()
        .find(|(label, _)| label.starts_with("refused"))
        .unwrap()
        .1;
    assert!(!blocked.landed);
    assert_eq!(
        blocked.conflicts.as_ref().unwrap()[0].paths[0].path,
        "src/app.ts"
    );
    let approved = samples.decoded::<AutoApproved>("AutoApproved");
    assert_eq!(approved[0].1.agents[0].auto_approve, Some(AutoApprove::Own));
}
