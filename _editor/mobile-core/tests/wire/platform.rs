//! Phase 1 on the platform: the session cookie's sign-ins, the sandbox list, and what it mints for a daemon.

use crate::contract::{Samples, assert_platform_route};
use intentic_mobile::wire::auth::{
    self, AuthError, EmailCodeRequest, EmailCodeSignIn, GoogleSignIn, OneTimeToken, SignedIn,
    Success, Verified,
};
use intentic_mobile::wire::platform::{self, *};

#[test]
fn platform_calls() {
    let mut samples = Samples::load("platform.json");
    let users = samples.checked::<Option<User>>("me.get:output");
    assert!(users.iter().any(|(_, user)| user.is_none()));
    samples.checked::<SignInOptions>("me.signInOptions:output");
    let lists = samples.checked::<SandboxList>("sandbox.list:output");
    let hosted = &lists[0].1.sandboxes[1];
    assert_eq!(
        hosted
            .hosted
            .as_ref()
            .and_then(|machine| machine.state.as_deref()),
        Some("asleep")
    );
    samples.checked::<SandboxId>("sandbox.identityAssertion:input");
    samples.checked::<MintedProof>("sandbox.identityAssertion:output");
    samples.checked::<SandboxId>("sandbox.ownerTicket:input");
    samples.checked::<MintedOwnerTicket>("sandbox.ownerTicket:output");
    samples.checked::<SandboxId>("sandbox.wake:input");
    samples.checked::<Woken>("sandbox.wake:output");
    // Redesign area 3 (shell): the account sheet's "Recently deleted" counts what can still come back.
    let trashed = samples.checked::<TrashList>("sandbox.trash:output");
    let now = iso_millis("2026-12-15T12:00:00.000Z").unwrap();
    let recoverable: Vec<usize> = trashed
        .iter()
        .map(|(_, list)| {
            list.sandboxes
                .iter()
                .filter(|deleted| deleted.recoverable(now))
                .count()
        })
        .collect();
    assert_eq!(recoverable.iter().sum::<usize>(), 1);
    samples.checked::<HandoffStart>("desktop.handoff:input");
    samples.checked::<Handoff>("desktop.handoff:output");
    samples.checked::<HandoffRedeem>("desktop.redeem:input");
    samples.checked::<Redeemed>("desktop.redeem:output");
    samples.checked::<PushDevice>("push.register:input");
    samples.checked::<PushGrant>("push.register:output");
    samples.checked::<PushDeviceId>("push.unregister:input");
    samples.checked::<SilenceNotice>("sandbox.silenceNotice:output");
    assert_eq!(silence_query("silence-tell_1"), "?tag=silence-tell_1");
    samples.checked::<Done>("push.unregister:output");
    // A payment card's yes (2026-12-21): the owner's wallet, and their approval of exactly one payment.
    samples.checked::<WalletNetwork>("wallet.status:input");
    let wallets = samples.checked::<WalletStatus>("wallet.status:output");
    assert!(wallets.iter().any(|(_, wallet)| wallet.require_passkey));
    let asked = samples.checked::<WalletApprove>("wallet.approve:input");
    assert!(
        matches!(&asked[0].1.subject, WalletSubject::Payment { host, .. } if host == "api.example.com")
    );
    samples.checked::<WalletApproval>("wallet.approve:output");
    // A reported message (2026-12-23), cut to what the platform takes, between characters.
    let reports = samples.checked::<MessageReport>("me.reportMessage:input");
    assert_eq!(reports[0].1.reason, MessageReportReason::Dangerous);
    samples.checked::<Done>("me.reportMessage:output");
    let long = MessageReport::new(
        MessageReportReason::Other,
        &format!(" a{}", "🦀".repeat(MESSAGE_REPORT_TEXT_MAX)),
    );
    assert_eq!(
        long.text.encode_utf16().count(),
        MESSAGE_REPORT_TEXT_MAX - 1
    );
    // What a sign-in opens is the account's own preference: the sandbox this person used last.
    let kept = samples.checked::<Preferences>("me.preferences:output");
    assert_eq!(
        kept[0]
            .1
            .values
            .get("ui-recent-sandboxes")
            .map(String::as_str),
        Some("sbx_2.sbx_1")
    );
    samples.checked::<Preferences>("me.setPreferences:input");
    samples.checked::<Preferences>("me.setPreferences:output");
    let refusals = samples.decoded::<RpcError>("RpcError");
    // The refusal that signs the app out names its case, which a page in front of the api never does.
    assert!(refusals.iter().any(|(_, refusal)| refusal.status == 401
        && intentic_mobile::net::refusal_names(
            &serde_json::to_string(refusal).unwrap(),
            &["code"]
        )));
    // `/api/identity` is an ingress route, outside the procedures api.schema.json holds.
    let identities = samples.decoded::<PlatformIdentity>("PlatformIdentity");
    assert_eq!(
        identities[0].1.identity,
        "3f9c2a7e-5b1d-4e8a-9c0f-6d2b8a1e4f70"
    );
    samples.finish();
    for (name, route) in [
        ("me.get", platform::ME),
        ("me.signInOptions", platform::SIGN_IN_OPTIONS),
        ("me.reportMessage", platform::MESSAGE_REPORT),
        ("me.preferences", platform::PREFERENCES),
        ("me.setPreferences", platform::SET_PREFERENCES),
        ("sandbox.list", platform::SANDBOX_LIST),
        ("sandbox.identityAssertion", platform::IDENTITY_ASSERTION),
        ("sandbox.ownerTicket", platform::OWNER_TICKET),
        ("sandbox.wake", platform::WAKE),
        ("sandbox.trash", platform::SANDBOX_TRASH),
        ("desktop.handoff", platform::DESKTOP_HANDOFF),
        ("desktop.redeem", platform::DESKTOP_REDEEM),
        ("push.register", platform::PUSH_REGISTER),
        ("push.unregister", platform::PUSH_UNREGISTER),
        ("sandbox.silenceNotice", platform::SILENCE_NOTICE),
        ("wallet.status", platform::WALLET_STATUS),
        ("wallet.approve", platform::WALLET_APPROVE),
    ] {
        assert_platform_route(name, route);
    }
}

#[test]
fn better_auth() {
    let mut samples = Samples::load("auth.json");
    samples.checked::<EmailCodeRequest>("auth.sendEmailCode:input");
    samples.checked::<EmailCodeSignIn>("auth.signInEmailCode:input");
    samples.checked::<GoogleSignIn>("auth.googleSignIn:input");
    samples.checked::<OneTimeToken>("auth.verifyOneTimeToken:input");
    let signed_in = samples.decoded::<SignedIn>("SignedIn");
    assert!(signed_in[0].1.user.email_verified);
    samples.decoded::<Verified>("Verified");
    samples.decoded::<Success>("Success");
    samples.decoded::<AuthError>("AuthError");
    samples.finish();
    for (name, route) in [
        ("auth.sendEmailCode", auth::SEND_EMAIL_CODE),
        ("auth.signInEmailCode", auth::SIGN_IN_EMAIL_CODE),
        ("auth.googleSignIn", auth::GOOGLE_SIGN_IN),
        ("auth.verifyOneTimeToken", auth::VERIFY_ONE_TIME_TOKEN),
        ("auth.signOut", auth::SIGN_OUT),
    ] {
        assert_platform_route(name, route);
    }
}
