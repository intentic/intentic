//! Phases 2 and 3 on the daemon: reading a conversation (its rows, the attach stream, history pages) and acting in it.

use crate::contract::{Samples, assert_daemon_route, lock};
use intentic_mobile::wire::act::{
    self, Accepted, MessageReceipt, Reply, SendMessage, StopResult, StopTurn,
};
use intentic_mobile::wire::attach::{
    self, AgentTranscript, AttachFrame, AttachTurn, ToolChildren, TranscriptPatch, TurnFact,
};
use intentic_mobile::wire::cards::{CardKind, CardStatus};
use intentic_mobile::wire::push::{self, PushChannel, PushChannelId, PushConfig, SentNotification};
use intentic_mobile::wire::transcript::{Role, Speaker, ToolContent, TranscriptRow};

#[test]
fn rows() {
    let mut samples = Samples::load("transcript.json");
    let rows = samples.checked::<TranscriptRow>("TranscriptRowSchema");
    let row = |label: &str| {
        &rows
            .iter()
            .find(|(name, _)| name.starts_with(label))
            .unwrap()
            .1
    };
    let cards: Vec<(CardKind, CardStatus)> = rows
        .iter()
        .filter_map(|(_, row)| row.card().map(|(kind, card)| (kind, card.status.clone())))
        .collect();
    // One sample per card kind, and a payment its endpoint did not confirm (`uncertain`, 2026-12-21).
    assert_eq!(cards.len(), 10, "{cards:?}");
    assert!(cards.contains(&(CardKind::Permission, CardStatus::Always)));
    let plan = row("a plan").card().unwrap().1;
    assert!(plan.status.is_pending() && plan.text("text").unwrap().starts_with("1."));
    let prose = row("the agent's prose");
    let tools = prose.tools.as_deref().unwrap();
    assert!(matches!(
        tools[1].content.as_deref().unwrap()[0],
        ToolContent::Diff { .. }
    ));
    assert_eq!(tools[3].children.as_ref().unwrap().len(), 1);
    assert_eq!(row("a person's").role, Role::User);
    assert!(matches!(
        row("a child").speaker,
        Some(Speaker::Agent { .. })
    ));
    let words = row("a child").agent_words.as_ref().unwrap();
    assert_eq!(words.machine.as_deref(), Some("omen"));
    let news = row("a subagent's news").child_news.as_ref().unwrap();
    assert_eq!(
        (news.kind.as_str(), news.runner.as_deref()),
        ("movedHere", Some("omen"))
    );
    samples.finish();
}

#[test]
fn attach_stream() {
    let mut samples = Samples::load("attach.json");
    samples.checked::<AttachTurn>("AttachTurnSchema");
    for (label, frame) in samples.checked::<AttachFrame>("AttachFrameSchema") {
        let typed = match &frame {
            AttachFrame::Fact { fact, .. } => !matches!(**fact, TurnFact::Other(_)),
            AttachFrame::Patch { patch, .. } => !matches!(patch, TranscriptPatch::Other(_)),
            AttachFrame::Other(_) => false,
            AttachFrame::Attached { .. } | AttachFrame::End => true,
        };
        assert_eq!(typed, !label.contains("ignores"), "{label}: {frame:?}");
    }
    samples.checked::<TranscriptPatch>("TranscriptPatchSchema");
    let pages = samples.checked::<AgentTranscript>("AgentTranscriptSchema");
    assert!(pages[0].1.more && pages[0].1.from == 12);
    samples.checked::<ToolChildren>("AgentToolChildrenSchema");
    for (label, frame) in samples.decoded::<AttachFrame>("AttachFrame") {
        assert!(matches!(frame, AttachFrame::Other(_)), "{label}");
    }
    for (label, patch) in samples.decoded::<TranscriptPatch>("TranscriptPatch") {
        assert!(matches!(patch, TranscriptPatch::Other(_)), "{label}");
    }
    samples.finish();
    for route in [attach::ATTACH, attach::TRANSCRIPT, attach::TOOL_CHILDREN] {
        assert_daemon_route(route);
    }
    assert_eq!(
        attach::transcript_query(Some(12), Some(10)),
        "?before=12&turns=10"
    );
}

#[test]
fn acting() {
    let mut samples = Samples::load("act.json");
    samples.checked::<SendMessage>("AgentRunSchema");
    let receipts = samples.checked::<MessageReceipt>("MessageReceiptSchema");
    assert!(
        receipts
            .iter()
            .any(|(_, receipt)| receipt.duplicate.is_some())
    );
    samples.checked::<act::QueueResume>("QueueResumeSchema");
    samples.checked::<act::PickServing>("PickServingSchema");
    samples.checked::<act::ServingPicked>("ServingPickedSchema");
    samples.checked::<act::QueueResumed>("QueueResumedSchema");
    samples.checked::<act::QueueRemove>("QueuedMessageRefSchema");
    samples.checked::<act::QueueTakenBack>("QueueTakenBackSchema");
    samples.checked::<act::QueueSchedule>("QueueScheduleSchema");
    samples.checked::<act::QueueContinue>("QueueContinueSchema");
    samples.checked::<act::NextMessage>("NextMessageStartSchema");
    let replies = samples.checked::<Reply>("AgentReplySchema");
    assert_eq!(replies.len(), 14);
    // The owner's approval on the platform rides the yes; a yes without one is the same reply as before it.
    assert!(replies.iter().any(|(_, reply)| matches!(
        reply,
        Reply::PaymentOffer { approve: true, approval_id: Some(id), .. } if id == "wap_7Kq2mN"
    )));
    assert!(replies.iter().any(|(_, reply)| matches!(
        reply,
        Reply::PaymentOffer {
            approve: false,
            approval_id: None,
            ..
        }
    )));
    samples.checked::<Accepted>("OkSchema");
    let stops = samples.checked::<StopTurn>("StopTurnSchema");
    assert!(
        stops
            .iter()
            .any(|(_, stop)| matches!(stop, StopTurn::Message { .. }))
    );
    assert!(
        stops
            .iter()
            .any(|(_, stop)| matches!(stop, StopTurn::Live { .. }))
    );
    samples.checked::<StopResult>("StopResultSchema");
    // Area 3: Auto's reading of a first message.
    samples.checked::<act::RouteChat>("ChatRouteAskSchema");
    let routes = samples.checked::<act::ChatRoute>("ChatRouteSchema");
    assert!(routes.iter().any(|(_, route)| {
        route
            .model
            .as_ref()
            .is_some_and(|model| model.pick.is_some())
    }));
    samples.finish();
    for route in [
        act::SEND,
        act::QUEUE_RESUME,
        act::QUEUE_REMOVE,
        act::QUEUE_SCHEDULE,
        act::QUEUE_CONTINUE,
        act::PICK,
        act::NEXT_MESSAGE,
        act::REPLY,
        act::STOP,
        act::ROUTE_CHAT,
        intentic_mobile::wire::upload::UPLOAD,
    ] {
        assert_daemon_route(route);
    }
}

/// A card the contract gives a row is one the app draws and answers by its kind; whatever the contract adds next is a card too, kept
/// under its own name, and a field that holds none is left unread.
#[test]
fn every_card_of_a_row_is_one_the_app_knows_or_at_least_a_card() {
    let row = |field: &str, value: serde_json::Value| -> TranscriptRow {
        serde_json::from_value(serde_json::json!({"role": "assistant", "text": "", field: value}))
            .unwrap()
    };
    let asked =
        serde_json::json!({"requestId": "r", "status": "pending", "offer": {"name": "Notion"}});
    let fields = lock()["TranscriptRowSchema"]["properties"]
        .as_object()
        .unwrap();
    let cards = fields.iter().filter(|(_, schema)| {
        ["requestId", "status"]
            .iter()
            .all(|field| schema["properties"].get(field).is_some())
    });
    let mut known = 0;
    for (field, _) in cards {
        known += 1;
        let kind = row(field, asked.clone()).card().map(|(kind, _)| kind);
        assert!(
            kind.is_some_and(|kind| kind != CardKind::Other),
            "{field}: {kind:?}"
        );
    }
    assert!(known >= 10, "{known}");
    let gift = row("giftOffer", asked);
    assert_eq!(
        gift.card()
            .map(|(kind, card)| (kind, card.request_id.as_str())),
        Some((CardKind::Other, "r"))
    );
    assert_eq!(
        serde_json::to_value(&gift).unwrap()["giftOffer"]["offer"]["name"],
        "Notion"
    );
    let plain = row("mood", serde_json::json!({"status": "fine"}));
    assert!(plain.card().is_none());
    assert_eq!(plain, row("mood", serde_json::json!("other")));
}

/// Area 3: what the composer reads beside the send (the pickers' own reads are tested in composer.rs).
#[test]
fn composing() {
    use intentic_mobile::wire::seal::{self, SealHouse, SealMode};
    let mut samples = Samples::load("seal.json");
    let houses = samples.checked::<SealHouse>("SealHouseSchema");
    assert!(
        houses
            .iter()
            .any(|(_, house)| house.mode == SealMode::Chooses)
    );
    samples.finish();
    assert_daemon_route(seal::HOUSE);
}

#[test]
fn notifications() {
    let mut samples = Samples::load("push.json");
    samples.checked::<PushChannel>("PushChannelSchema");
    samples.checked::<PushChannelId>("PushChannelIdSchema");
    samples.checked::<PushConfig>("PushConfigSchema");
    samples.checked::<SentNotification>("PushSentNotificationSchema");
    samples.checked::<serde_json::Value>("PushSentQuerySchema");
    samples.finish();
    for route in [
        push::SUBSCRIBE,
        push::UNSUBSCRIBE,
        push::CONFIG,
        push::NOTIFICATION,
        push::DECLINE_CALL,
    ] {
        assert_daemon_route(route);
    }
}
