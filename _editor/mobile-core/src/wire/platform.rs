//! The platform API's oRPC procedures the app calls (`_shared/api-contract`), served under `/rpc` on the API origin and
//! authenticated by the Better Auth session cookie (`auth.rs`). Their JSON Schema is `api.schema.json`, written by
//! `scripts/api-schemas.mjs` since the api-contract keeps no lock of its own.
//!
//! Every `sandbox_id` sent here is the platform's row id, [`SandboxSummary::id`], not the 12-hex id a daemon's
//! `/health` reports and its session tokens are bound to: the platform maps one to the other.

use super::endpoint::{Endpoint, query};
use super::session::MemberTier;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The signed-in account, or JSON `null` without a session: the cheap way to ask whether the cookie still holds.
pub const ME: Endpoint = Endpoint::get("/rpc/me");
/// A message its reader reports to the platform's operators: [`MessageReport`] in, [`Done`] out
/// (2026-12-23). The one call that carries a conversation's words here, and only on the reader's press.
pub const MESSAGE_REPORT: Endpoint = Endpoint::post("/rpc/me/message-report");
/// Which ways in this platform offers, asked before anyone has signed in: [`SignInOptions`].
pub const SIGN_IN_OPTIONS: Endpoint = Endpoint::get("/rpc/me/sign-in-options");
/// The account's own sandboxes and the ones shared with it: [`SandboxList`].
pub const SANDBOX_LIST: Endpoint = Endpoint::get("/rpc/sandbox/list");
/// The platform's signed word that the account controls its address, for one sandbox: [`SandboxId`] in,
/// [`MintedProof`] out. Spent at once as `/system/session`'s bearer; dead within minutes.
pub const IDENTITY_ASSERTION: Endpoint = Endpoint::post("/rpc/sandbox/identity-assertion");
/// A hosted sandbox's owner's way in without Google: [`SandboxId`] in, [`MintedOwnerTicket`] out, spent the same way.
pub const OWNER_TICKET: Endpoint = Endpoint::post("/rpc/sandbox/owner-ticket");
/// Wakes a sandbox asleep on a hosted machine or on its owner's computer: [`SandboxId`] in, [`Woken`] out.
pub const WAKE: Endpoint = Endpoint::post("/rpc/sandbox/wake");
/// The desktop sign-in's first half, from a browser that is signed in: [`HandoffStart`] in, [`Handoff`] out.
pub const DESKTOP_HANDOFF: Endpoint = Endpoint::post("/rpc/desktop/handoff");
/// Its second half, sessionless, from the app the browser handed back to: [`HandoffRedeem`] in, [`Redeemed`] out.
pub const DESKTOP_REDEEM: Endpoint = Endpoint::post("/rpc/desktop/redeem");
/// Which database the platform reads, sessionless and outside `/rpc` (an ingress route, `PlatformIdentitySchema`):
/// [`PlatformIdentity`]. A kept sandbox list remembers it, so a list from another database never deletes its rows.
pub const IDENTITY: Endpoint = Endpoint::get("/api/identity");
/// Registers this install with the push relay: [`PushDevice`] in, [`PushGrant`] out.
pub const PUSH_REGISTER: Endpoint = Endpoint::post("/rpc/push/register");
pub const PUSH_UNREGISTER: Endpoint = Endpoint::post("/rpc/push/unregister");
/// What a notification of the platform's own said, with [`silence_query`]: [`SilenceNotice`] (2026-12-31). Its tag begins
/// with [`SILENCE_TAG`]: a sandbox that cannot be reached, which can say nothing itself, or its return. 404 for a tag no
/// message of this account's was sent under.
pub const SILENCE_NOTICE: Endpoint = Endpoint::get("/rpc/sandbox/silence-notice");
pub const SILENCE_TAG: &str = "silence-";
/// The account's deleted sandboxes that its recovery window still holds: [`TrashList`] (redesign area 3, the account
/// sheet's "Recently deleted").
pub const SANDBOX_TRASH: Endpoint = Endpoint::get("/rpc/sandbox/trash");
/// The account's own preferences, which every browser, computer and phone of theirs shares: [`Preferences`].
pub const PREFERENCES: Endpoint = Endpoint::get("/rpc/me/preferences");
/// Sets the ones named and leaves every other: [`Preferences`] in and out.
pub const SET_PREFERENCES: Endpoint = Endpoint::post("/rpc/me/preferences");
/// The owner's wallet on one network as its signer stands: [`WalletNetwork`] in, [`WalletStatus`] out (2026-12-21).
pub const WALLET_STATUS: Endpoint = Endpoint::post("/rpc/wallet/status");
/// The owner's yes on one payment a card showed, which the signer asks for above the wallet's "pay without asking"
/// ceiling: [`WalletApprove`] in, [`WalletApproval`] out. Good for ten minutes and one signature.
pub const WALLET_APPROVE: Endpoint = Endpoint::post("/rpc/wallet/approve");

/// An account (`UserSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    pub image: Option<String>,
    /// `google`, `email`, or both; absent from a platform older than email sign-in, where every account is Google's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sign_in_methods: Option<Vec<String>>,
}

/// What the account keeps of its person's choices, by name (`AccountPreferencesSchema`): the editor's own strings.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Preferences {
    pub values: BTreeMap<String, String>,
}

impl Preferences {
    /// One of them, to set.
    pub fn of(name: &str, value: String) -> Preferences {
        Preferences {
            values: BTreeMap::from([(name.to_owned(), value)]),
        }
    }
}

/// The longest text a report takes (`MESSAGE_REPORT_TEXT_MAX`), counted as the platform counts it, in UTF-16 units.
pub const MESSAGE_REPORT_TEXT_MAX: usize = 8000;

/// A reported message (`MessageReportSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessageReport {
    pub reason: MessageReportReason,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageReportReason {
    Offensive,
    Sexual,
    Dangerous,
    Other,
}

impl MessageReport {
    /// `text` cut to what the platform takes, never inside a character.
    pub fn new(reason: MessageReportReason, text: &str) -> Self {
        let mut units = 0;
        let kept = text
            .trim()
            .chars()
            .take_while(|character| {
                units += character.len_utf16();
                units <= MESSAGE_REPORT_TEXT_MAX
            })
            .collect();
        Self { reason, text: kept }
    }
}

/// Which database the platform reads: random per database, with when it was given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlatformIdentity {
    pub identity: String,
    /// ISO instant this database was given its identity.
    pub since: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignInOptions {
    pub google: bool,
    pub email: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SandboxList {
    pub sandboxes: Vec<SandboxSummary>,
}

/// `sandbox.trash`'s answer (redesign area 3).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrashList {
    pub sandboxes: Vec<TrashedSandbox>,
}

/// A sandbox the account deleted, while the delete can be taken back (`TrashedSandboxSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedSandbox {
    /// The trash row's own id, not the deleted sandbox's.
    pub id: String,
    pub name: String,
    pub image: Option<String>,
    pub deleted_at: String,
    /// When the data behind it goes for good: an ISO 8601 instant.
    pub purge_after: String,
    pub hosted: bool,
}

impl TrashedSandbox {
    /// Its recovery window is still open at `now` (epoch milliseconds): the web's `daysLeft(purgeAfter) > 0`. An
    /// instant this cannot read counts as open, as the platform listed it.
    pub fn recoverable(&self, now: f64) -> bool {
        iso_millis(&self.purge_after).is_none_or(|purge| purge > now)
    }
}

#[cfg(test)]
mod tests {
    use super::iso_millis;

    #[test]
    fn an_iso_instant_reads_as_epoch_milliseconds_in_any_zone() {
        assert_eq!(iso_millis("1970-01-01T00:00:00.000Z"), Some(0.0));
        assert_eq!(
            iso_millis("2026-12-15T09:12:44.250Z"),
            Some(1_797_325_964_250.0)
        );
        assert_eq!(
            iso_millis("2026-12-15T10:12:44.250+01:00"),
            iso_millis("2026-12-15T09:12:44.250Z")
        );
        assert_eq!(
            iso_millis("2024-02-29T23:59:59Z"),
            Some(1_709_251_199_000.0)
        );
        assert_eq!(iso_millis("yesterday"), None);
    }
}

/// An ISO 8601 instant as the platform writes one (`2026-12-15T09:12:44.000Z`, or with an offset) in epoch
/// milliseconds; `None` for anything else.
pub fn iso_millis(text: &str) -> Option<f64> {
    let (date, time) = text.split_once('T')?;
    let mut day = date.splitn(3, '-').map(str::parse::<i64>);
    let (year, month, mday) = (day.next()?.ok()?, day.next()?.ok()?, day.next()?.ok()?);
    // The zone: Z, or +hh:mm / -hh:mm after the clock.
    let (clock, offset) = if let Some(clock) = time.strip_suffix('Z') {
        (clock, 0)
    } else {
        let at = time.rfind(['+', '-'])?;
        let (clock, zone) = time.split_at(at);
        let sign = if zone.starts_with('-') { -1 } else { 1 };
        let (hours, minutes) = zone[1..].split_once(':')?;
        (
            clock,
            sign * (hours.parse::<i64>().ok()? * 60 + minutes.parse::<i64>().ok()?),
        )
    };
    let mut parts = clock.splitn(3, ':');
    let hour = parts.next()?.parse::<i64>().ok()?;
    let minute = parts.next()?.parse::<i64>().ok()?;
    let second = parts.next()?.parse::<f64>().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&mday) {
        return None;
    }
    // Days from the civil date (Howard Hinnant's days_from_civil).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + mday - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let minutes = days * 1440 + hour * 60 + minute - offset;
    Some(minutes as f64 * 60_000.0 + second * 1000.0)
}

/// One sandbox as the platform knows it (`SandboxSummarySchema`). The fields the setup wizard and the hub read (the
/// setup and boot reports, a refused check-in, a removal) are kept whole: they are required, possibly null, so they
/// are written back as they came.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSummary {
    /// The platform's row id: what every platform call names a sandbox by.
    pub id: String,
    pub name: String,
    /// The owner's logo, a data URL.
    pub image: Option<String>,
    /// The daemon's public base, `https://sandbox-<id>.sbx.intentic.dev`; null until it has announced one.
    pub daemon_url: Option<String>,
    /// ISO instant of its last check-in.
    pub last_seen_at: Option<String>,
    /// The connect token, on the owner's row only: the `x-intentic-connect` header of the owner's first sign-in.
    pub token: Option<String>,
    /// The account's tier here; the daemon enforces the same tier on its own, so this only shapes what is offered.
    /// Named `role` on the wire until 2026-11-18: a platform from before sends only that, and today's sends both for one
    /// release, so each is read on its own (an alias would refuse the two together) and [`SandboxSummary::tier`] takes
    /// whichever came.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<MemberTier>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<MemberTier>,
    /// The owner asserted the address (`sandbox.attach`) rather than the daemon announcing it.
    pub provided_address: bool,
    /// The loopback listener's certified name, for reaching a sandbox on this same machine.
    pub local_hostname: Option<String>,
    /// The hosted lane's machine, null off-platform. An asleep one wakes on [`WAKE`].
    pub hosted: Option<SandboxHosted>,
    /// The version its daemon named in its last check-in, known even while it is down.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub daemon_version: Option<String>,
    /// What the edge in front of `daemon_url` serves beyond HTTPS over TCP (`quic`, `h3`, `webtransport`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_transports: Option<Vec<String>>,
    #[serde(default)]
    pub setup_code_claimed_at: serde_json::Value,
    #[serde(default)]
    pub setup_report: serde_json::Value,
    #[serde(default)]
    pub boot_report: serde_json::Value,
    #[serde(default)]
    pub announce_refusal: serde_json::Value,
    #[serde(default)]
    pub removed_at: serde_json::Value,
    #[serde(default)]
    pub removed_by: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxHosted {
    /// awake, asleep, starting, down, unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    pub region: String,
    pub warm: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_roll_back: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxId {
    pub sandbox_id: String,
}

/// An identity assertion: a bearer `/system/session` takes once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MintedProof {
    pub assertion: String,
    /// ISO instant it stops verifying.
    pub expires_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MintedOwnerTicket {
    pub ticket: String,
    pub expires_at: String,
}

/// The platform's plain acknowledgement (`{ ok: boolean }`, unlike the daemon's `{ ok: true }`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Done {
    pub ok: bool,
}

/// What a wake answers. `asleep` is whether the sandbox slept as the ask arrived: a link that only broke, or a daemon
/// too busy to answer, is asked for as well. None from a platform that does not say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Woken {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asleep: Option<bool>,
}

/// The browser's half: a PKCE `challenge` (43 to 64 characters) and, for a Google account, the ID token the app will
/// spend on daemons.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffStart {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_token: Option<String>,
    pub challenge: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Handoff {
    pub handoff: String,
}

/// The app's half: the handoff the `intentic://` link carried, and the PKCE verifier (43 to 128 characters).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandoffRedeem {
    pub handoff: String,
    pub verifier: String,
}

/// `ott` is a Better Auth one-time token, spent at `auth::VERIFY_ONE_TIME_TOKEN` for the session cookie. `id_token` is
/// absent for an account that signs in by email, which then asks for identity assertions instead.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Redeemed {
    pub ott: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_token: Option<String>,
}

/// A device to relay a sandbox's notifications to. On `android` the row names its app: the Intentic Device app is
/// woken (`{kind: "wake"}`), the editor app told what to fetch (`{kind: "notify", tag, url, sandbox, ...}`), and the
/// words never leave the platform for either. One row per sandbox, so re-registering one rotates only its secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushDevice {
    pub platform: PushPlatform,
    /// The FCM registration token (or APNs device token), 1 to 400 characters.
    pub token: String,
    /// Which Android app the token belongs to; absent means the Device app, as every row before the editor app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<PushApp>,
    /// The platform id of the sandbox this row relays for, handed back in each notify.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    /// True from an app that asks [`SILENCE_NOTICE`] for the words of a tag beginning [`SILENCE_TAG`]; without it the
    /// platform sends this phone no such message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_words: Option<bool>,
}

pub fn silence_query(tag: &str) -> String {
    query(&[("tag", Some(tag.to_owned()))])
}

/// The words of a notification of the platform's own (`SilenceNoticeSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SilenceNotice {
    pub title: String,
    pub body: String,
    /// The in-app path it opens.
    pub url: String,
    /// Shown without a sound: the sandbox is back.
    pub quiet: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushApp {
    Device,
    Editor,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushPlatform {
    Ios,
    Android,
}

/// The relay channel to store on each daemon (`push::RelayChannel`). `secret` is shown once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushGrant {
    pub device_id: String,
    pub secret: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushDeviceId {
    pub device_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalletNetwork {
    /// CAIP-2: `eip155:8453` (Base) or `eip155:84532` (Base Sepolia, test money).
    pub network: String,
}

/// The owner's wallet on one network (`WalletOwnerStatusSchema`). Amounts are USD as decimal strings, up to six places.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletStatus {
    pub network: String,
    pub address: String,
    pub per_payment_max_usd: String,
    pub daily_cap_usd: String,
    /// The largest payment the signer makes with no approval of the owner's.
    pub unasked_max_usd: String,
    /// The hosts it pays unasked; empty, any host.
    pub allow_hosts: Vec<String>,
    /// The hosts it never pays.
    pub deny_hosts: Vec<String>,
    /// An approval must carry a passkey co-signature, which only the web can make (its rpId is the editor's host).
    pub require_passkey: bool,
    pub spent_today_usd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub balance_usd: Option<String>,
    /// The passkeys pinned as approvers, kept whole: the phone reads none of them.
    pub approvers: Vec<serde_json::Value>,
}

/// The owner's yes on `subject`, given in `sandbox_id` (the platform's row id) on the card `item` (its request id). The
/// phone sends no passkey co-signature: a wallet that asks for one is approved on the web.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletApprove {
    pub sandbox_id: String,
    pub item: String,
    pub subject: WalletSubject,
}

/// What an approval binds to (`WalletApprovalSubjectSchema`), of which the phone approves payments only. The platform
/// digests it again from what it is asked to sign, so it is the card's terms verbatim.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WalletSubject {
    #[serde(rename_all = "camelCase")]
    Payment {
        network: String,
        pay_to: String,
        amount_usd: String,
        host: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletApproval {
    /// What the payment's reply carries (`act::Reply::PaymentOffer`).
    pub approval_id: String,
    pub expires_at: String,
    /// `session` or `passkey`: how the owner's yes was proven.
    pub method: String,
}

/// How an oRPC procedure refuses, on the platform and the daemon alike: `code` is the oRPC name (`NOT_FOUND`,
/// `FORBIDDEN`, `CONFLICT`, `PRECONDITION_FAILED`, `UNAUTHORIZED`), `message` the server's sentence for a person.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RpcError {
    #[serde(default)]
    pub defined: bool,
    pub code: String,
    pub status: u16,
    #[serde(default)]
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
}

impl SandboxSummary {
    /// The account's tier here, under either of its names; a row naming neither reads as the least that still sees the
    /// sandbox, a viewer.
    pub fn tier(&self) -> MemberTier {
        self.tier
            .clone()
            .or_else(|| self.role.clone())
            .unwrap_or(MemberTier::Viewer)
    }
}
