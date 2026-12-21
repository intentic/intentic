//! A payment card's yes (2026-12-21). The wallet's signer on the platform pays above the owner's "pay without asking"
//! ceiling, or to a host off its allow list, only against an approval the owner made on the platform, bound to exactly
//! the payment the card showed (`wallet.approve`, over the session cookie). So a yes on a card whose daemon names the
//! paid host asks the platform first and carries the approval's id to the daemon. A card from a daemon before that names
//! no host, and its yes goes as it always did.
//!
//! A wallet that asks for a passkey takes one pinned on the web, scoped to the editor's host, which the phone's passkeys
//! (Credential Manager, the app's own origin) are not. So the phone sends no yes the platform would refuse: the card
//! stays waiting, and the person is told to approve it on the web. A payment such a wallet makes unasked needs no
//! approval, and its yes goes as before.

use super::Client;
use crate::bridge::Outcome;
use crate::session::SessionError;
use crate::wire::platform::{WalletApprove, WalletStatus, WalletSubject};
use crate::wire::transcript::TranscriptRow;
use serde::Deserialize;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long a read of the wallet answers another card's yes: long enough for a run of cards, short enough that a switch
/// just flipped on the web is seen (the web's `STATUS_FRESH_MS`).
const STATUS_FRESH: Duration = Duration::from_secs(30);
/// How many payment cards read from daemons are remembered for their yes.
const SEEN: usize = 32;

/// The code a passkey wallet's yes fails with here, for the app to say in its own words.
pub(crate) const APPROVE_ON_THE_WEB: &str = "WALLET_APPROVE_ON_WEB";

/// A payment card's terms as the daemon worked them out (`PaymentOfferSchema`): what an approval binds to.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Terms {
    network: String,
    pay_to: String,
    amount_usd: String,
    /// Absent from a daemon before approvals.
    #[serde(default)]
    host: Option<String>,
}

#[derive(Default)]
pub(super) struct Wallet {
    /// Waiting payment cards read from a daemon rather than an open conversation (asks.rs), oldest first: their
    /// sandbox, request id and terms.
    seen: Vec<(String, String, Terms)>,
    /// The owner's wallet by network, with when it was read.
    status: HashMap<String, (Instant, WalletStatus)>,
}

/// How a yes on a payment goes.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Yes {
    /// As it always did: a card from a daemon before approvals, or a payment the signer makes unasked.
    Plain,
    /// With the owner's approval of exactly this payment.
    Approved(String),
    /// Not from here: the wallet asks for a passkey.
    OnTheWeb,
}

/// What a passkey wallet's yes says on the phone. The card is left waiting.
pub(super) fn on_the_web() -> Outcome {
    Outcome::Failed {
        message: "This wallet approves payments with a passkey, which this phone can't use. Approve this payment on \
                  the web."
            .into(),
        code: Some(APPROVE_ON_THE_WEB.into()),
    }
}

/// The request id and terms of the payment card in `row`.
fn terms_of(row: &TranscriptRow) -> Option<(&str, Terms)> {
    let card = row.payment_offer.as_ref()?;
    let terms = serde_json::from_value(card.payload.get("offer")?.clone()).ok()?;
    Some((card.request_id.as_str(), terms))
}

/// The CAIP-2 name of a network a card may spell as x402 v1 does (`base`), as the wallet and an approval name it.
fn caip2(network: &str) -> &str {
    match network {
        "base" => "eip155:8453",
        "base-sepolia" => "eip155:84532",
        other => other,
    }
}

/// Whether the signer pays this with no approval: no more than its "pay without asking" ceiling, to a host it does not
/// refuse, on its allow list where it keeps one. Anything that does not read needs an approval.
fn unasked(status: &WalletStatus, amount: &str, host: &str) -> bool {
    let named = |hosts: &[String]| hosts.iter().any(|listed| same_host(listed, host));
    match (micros(amount), micros(&status.unasked_max_usd)) {
        (Some(amount), Some(ceiling)) => {
            amount <= ceiling
                && !named(&status.deny_hosts)
                && (status.allow_hosts.is_empty() || named(&status.allow_hosts))
        }
        _ => false,
    }
}

/// Host names compared as the approval's digest spells them: case aside, and without a trailing dot.
fn same_host(one: &str, other: &str) -> bool {
    one.trim_end_matches('.')
        .eq_ignore_ascii_case(other.trim_end_matches('.'))
}

/// A USD amount as the contract writes one (`1.50`, at most six places) in millionths; `None` for anything else.
fn micros(usd: &str) -> Option<u64> {
    let (whole, fraction) = match usd.split_once('.') {
        Some((whole, fraction)) if !fraction.is_empty() && fraction.len() <= 6 => (whole, fraction),
        Some(_) => return None,
        None => (usd, ""),
    };
    if whole.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let fraction: u64 = format!("{fraction:0<6}").parse().ok()?;
    whole
        .parse::<u64>()
        .ok()?
        .checked_mul(1_000_000)?
        .checked_add(fraction)
}

impl Client {
    /// Remembers the waiting payment cards among `rows`, read from `sandbox`'s daemon, for the yes that may follow.
    pub(super) fn saw_payments(&self, sandbox: &str, rows: &[TranscriptRow]) {
        let found: Vec<(&str, Terms)> = rows
            .iter()
            .filter(|row| {
                row.payment_offer
                    .as_ref()
                    .is_some_and(|card| card.status.is_pending())
            })
            .filter_map(terms_of)
            .collect();
        if found.is_empty() {
            return;
        }
        let Ok(mut wallet) = self.wallet.lock() else {
            return;
        };
        for (request, terms) in found {
            wallet.seen.retain(|(_, seen, _)| seen != request);
            wallet
                .seen
                .push((sandbox.to_owned(), request.to_owned(), terms));
        }
        let over = wallet.seen.len().saturating_sub(SEEN);
        wallet.seen.drain(..over);
    }

    /// The terms of payment card `request` in `sandbox`: from an open conversation's rows, else as its daemon was last
    /// read. Every way the app answers one reads it first (the conversation, its dock, the board's answer sheet).
    async fn terms(&self, sandbox: &str, request: &str) -> Option<Terms> {
        if self.state.lock().await.open.as_deref() == Some(sandbox) {
            let open: Vec<_> = self
                .conversations
                .lock()
                .ok()?
                .values()
                .map(|open| open.rows.clone())
                .collect();
            let held = open.iter().find_map(|rows| {
                let held = rows.lock().ok()?;
                (0..held.len())
                    .filter_map(|index| held.row(index))
                    .filter_map(terms_of)
                    .find(|(id, _)| *id == request)
                    .map(|(_, terms)| terms)
            });
            if held.is_some() {
                return held;
            }
        }
        let wallet = self.wallet.lock().ok()?;
        wallet
            .seen
            .iter()
            .find(|(of, seen, _)| of == sandbox && seen == request)
            .map(|(_, _, terms)| terms.clone())
    }

    /// How a yes on payment card `request` in `sandbox` (the platform's row id) goes: plain for a card that names no
    /// host, else with the owner's approval from the platform, or not from here when the wallet asks for a passkey. A
    /// platform that refuses, or does not answer, is an error, and nothing goes to the daemon.
    pub(super) async fn payment_yes(
        &self,
        sandbox: &str,
        request: &str,
    ) -> Result<Yes, SessionError> {
        let Some(terms) = self.terms(sandbox, request).await else {
            return Ok(Yes::Plain);
        };
        let Some(host) = terms.host.clone() else {
            return Ok(Yes::Plain);
        };
        let (cookie, _) = self.kept_sandbox(sandbox).await?;
        let network = caip2(&terms.network);
        let status = self.wallet_status(&cookie, network).await?;
        if status.require_passkey {
            return Ok(if unasked(&status, &terms.amount_usd, &host) {
                Yes::Plain
            } else {
                Yes::OnTheWeb
            });
        }
        let approve = WalletApprove {
            sandbox_id: sandbox.to_owned(),
            item: request.to_owned(),
            subject: WalletSubject::Payment {
                network: network.to_owned(),
                pay_to: terms.pay_to,
                amount_usd: terms.amount_usd,
                host,
            },
        };
        match self.platform().approve(&cookie, &approve).await {
            Ok(approval) => Ok(Yes::Approved(approval.approval_id)),
            Err(error) => {
                // Read the wallet again for the next yes: what refused may be a switch flipped since.
                if let Ok(mut wallet) = self.wallet.lock() {
                    wallet.status.remove(network);
                }
                Err(error)
            }
        }
    }

    /// The owner's wallet on `network`, from a read of the last half minute or the platform.
    async fn wallet_status(
        &self,
        cookie: &str,
        network: &str,
    ) -> Result<WalletStatus, SessionError> {
        let fresh = self.wallet.lock().ok().and_then(|wallet| {
            wallet
                .status
                .get(network)
                .filter(|(at, _)| at.elapsed() < STATUS_FRESH)
                .map(|(_, status)| status.clone())
        });
        if let Some(status) = fresh {
            return Ok(status);
        }
        let status = self.platform().wallet_status(cookie, network).await?;
        if let Ok(mut wallet) = self.wallet.lock() {
            wallet
                .status
                .insert(network.to_owned(), (Instant::now(), status.clone()));
        }
        Ok(status)
    }

    /// Everything kept about wallets goes (a sign-out).
    pub(super) fn forget_wallet(&self) {
        if let Ok(mut wallet) = self.wallet.lock() {
            *wallet = Wallet::default();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wallet(unasked: &str, allow: &[&str], deny: &[&str]) -> WalletStatus {
        WalletStatus {
            network: "eip155:8453".into(),
            address: "0xabc".into(),
            per_payment_max_usd: "5.00".into(),
            daily_cap_usd: "20.00".into(),
            unasked_max_usd: unasked.into(),
            allow_hosts: allow.iter().map(|host| (*host).to_owned()).collect(),
            deny_hosts: deny.iter().map(|host| (*host).to_owned()).collect(),
            require_passkey: true,
            spent_today_usd: "0".into(),
            balance_usd: None,
            approvers: Vec::new(),
        }
    }

    #[test]
    fn reads_usd_amounts_in_millionths() {
        assert_eq!(micros("1.50"), Some(1_500_000));
        assert_eq!(micros("1.5"), micros("1.500000"));
        assert_eq!(micros("0.000001"), Some(1));
        assert_eq!(micros("12"), Some(12_000_000));
        for unread in ["", ".5", "1.", "1.2345678", "-1", "1e3", "one"] {
            assert_eq!(micros(unread), None, "{unread}");
        }
    }

    #[test]
    fn a_passkey_wallet_pays_unasked_only_under_its_ceiling_to_a_host_it_takes() {
        let any_host = wallet("1.00", &[], &["ads.example.net"]);
        assert!(unasked(&any_host, "1", "api.example.com"));
        assert!(!unasked(&any_host, "1.000001", "api.example.com"));
        assert!(!unasked(&any_host, "0.10", "Ads.Example.net."));
        let listed = wallet("1.00", &["api.example.com"], &[]);
        assert!(unasked(&listed, "0.10", "API.example.com"));
        assert!(!unasked(&listed, "0.10", "other.example.com"));
        // A ceiling or a price that does not read is never under it.
        assert!(!unasked(
            &wallet("lots", &[], &[]),
            "0.10",
            "api.example.com"
        ));
        assert!(!unasked(&any_host, "free", "api.example.com"));
    }

    #[test]
    fn reads_a_cards_terms_and_its_v1_network() {
        let row: TranscriptRow = serde_json::from_value(serde_json::json!({
            "role": "assistant", "text": "",
            "paymentOffer": {"requestId": "pay_1", "status": "pending", "offer": {
                "url": "https://api.example.com/report", "payTo": "0xAbC", "network": "base", "asset": "0x83",
                "assetName": "USDC", "amountUsd": "0.25", "spentTodayUsd": "0", "dailyCapUsd": "5", "host": "api.example.com"}}
        }))
        .unwrap();
        let (request, terms) = terms_of(&row).unwrap();
        assert_eq!(request, "pay_1");
        assert_eq!(terms.host.as_deref(), Some("api.example.com"));
        assert_eq!(caip2(&terms.network), "eip155:8453");
        assert_eq!(caip2("eip155:84532"), "eip155:84532");
    }
}
