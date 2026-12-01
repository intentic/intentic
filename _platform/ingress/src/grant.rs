//! The reachability grant a tunnel presents on its upgrade: `ig1.<payload>.<signature>`, an Ed25519 signature by the
//! platform over the JSON `{sub, iat}`, both base64url; or (2026-12-01) `ig2.<payload>.<signature>`, the same payload
//! signed with hsig/1 (Ed25519 and ML-DSA-87, both required) under the domain `ingress-grant`, verified by
//! `_shared/pq-suite`. The edge holds the public halves only, so it can verify a grant and never mint one. `ig2` is
//! taken only with the hybrid key configured (`INGRESS_PUBLIC_KEY_PQ`), which `/health` then says (`grants`,
//! `grantKeyPq`) so the platform mints one only to an edge that verifies it; `ig1` is taken for good, since a
//! self-hosted container keeps its grant for its whole life. Mirrors the contract's ingress-contract.ts and is held to its
//! fixture.

use aws_lc_rs::digest::{SHA256, digest};
// allow(crypto-primitives): ig1, the classical grant: a self-hosted container keeps its grant for life, so the edge takes it for good; ig2 goes through pq_suite::hsig
use aws_lc_rs::signature::{ED25519, UnparsedPublicKey};
use base64::Engine;
use base64::alphabet::URL_SAFE;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use rustls::pki_types::SubjectPublicKeyInfoDer;
use rustls::pki_types::pem::PemObject;

const PREFIX: &str = "ig1";
const PREFIX_PQ: &str = "ig2";
/// The domain an `ig2` is signed under (the contract's `HYBRID_TOKEN_DOMAINS.ig2`).
const DOMAIN_PQ: &str = "ingress-grant";

// An Ed25519 SubjectPublicKeyInfo is this fixed DER header and then the 32-byte key.
const ED25519_SPKI_HEADER: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

// Padded or not, as Node's decoder reads it.
const BASE64URL: GeneralPurpose = GeneralPurpose::new(
    &URL_SAFE,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

#[derive(Debug, Clone, PartialEq)]
pub struct Grant {
    pub sandbox_id: String,
    /// Seconds since the epoch.
    pub issued_at: f64,
}

pub struct GrantKey {
    classical: UnparsedPublicKey<[u8; 32]>,
    /// The platform's hsig/1 public key, Ed25519's 32 bytes then ML-DSA-87's; `None` takes no `ig2`.
    hybrid: Option<Vec<u8>>,
}

impl GrantKey {
    /// The platform's public key, SPKI PEM; `None` when it is not one Ed25519 key. An env value may carry its newlines
    /// escaped.
    pub fn from_pem(pem: &str) -> Option<Self> {
        let der =
            SubjectPublicKeyInfoDer::from_pem_slice(pem.replace("\\n", "\n").as_bytes()).ok()?;
        let key: [u8; 32] = der
            .as_ref()
            .strip_prefix(&ED25519_SPKI_HEADER)?
            .try_into()
            .ok()?;
        Some(Self {
            classical: UnparsedPublicKey::new(&ED25519, key),
            hybrid: None,
        })
    }

    /// The same key, taking `ig2` too with the platform's hsig/1 public key in base64url (`INGRESS_PUBLIC_KEY_PQ`);
    /// handed back unchanged as the error when that is not one hsig/1 public key.
    pub fn with_hybrid(self, text: &str) -> Result<Self, Self> {
        match BASE64URL.decode(text.trim()) {
            Ok(bytes) if bytes.len() == pq_suite::hsig::PUBLIC_BYTES => Ok(Self {
                hybrid: Some(bytes),
                ..self
            }),
            _ => Err(self),
        }
    }

    /// Which grant versions this key takes, as `/health` names them.
    pub fn versions(&self) -> Vec<&'static str> {
        if self.hybrid.is_some() {
            vec![PREFIX, PREFIX_PQ]
        } else {
            vec![PREFIX]
        }
    }

    /// The SHA-256 of the hybrid key's bytes in hex, which the platform compares with its own before minting an `ig2`.
    pub fn hybrid_fingerprint(&self) -> Option<String> {
        self.hybrid.as_ref().map(|key| {
            digest(&SHA256, key)
                .as_ref()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect()
        })
    }

    /// The claim of a grant this key signed; `None` for anything else, however malformed.
    pub fn verify(&self, token: &str) -> Option<Grant> {
        let mut parts = token.split('.');
        let (Some(prefix), Some(payload), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return None;
        };
        let payload = BASE64URL.decode(payload).ok()?;
        let signature = BASE64URL.decode(signature).ok()?;
        let signed = match prefix {
            PREFIX => self.classical.verify(&payload, &signature).is_ok(),
            PREFIX_PQ => self
                .hybrid
                .as_ref()
                .is_some_and(|key| pq_suite::hsig::verify(DOMAIN_PQ, &payload, &signature, key)),
            _ => false,
        };
        if !signed {
            return None;
        }
        let claim: serde_json::Value = serde_json::from_slice(&payload).ok()?;
        let sandbox_id = claim.get("sub")?.as_str()?;
        let issued_at = claim.get("iat")?.as_f64()?;
        is_sandbox_id(sandbox_id).then(|| Grant {
            sandbox_id: sandbox_id.to_owned(),
            issued_at,
        })
    }
}

/// Twelve lowercase hex digits, the only shape a sandbox id takes.
pub fn is_sandbox_id(text: &str) -> bool {
    text.len() == 12
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Claim {
        sandbox_id: String,
        issued_at: f64,
    }

    #[derive(Deserialize)]
    struct Case {
        token: String,
        claim: Option<Claim>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        public_key: String,
        grants: Vec<Case>,
        public_key_pq: String,
        grants_pq: Vec<Case>,
    }

    fn fixture() -> Fixture {
        serde_json::from_str(include_str!(
            "../../../_shared/sandbox-contract/src/protocol/ingress-contract.fixture.json"
        ))
        .unwrap()
    }

    fn expected(claim: Option<Claim>) -> Option<Grant> {
        claim.map(|claim| Grant {
            sandbox_id: claim.sandbox_id,
            issued_at: claim.issued_at,
        })
    }

    #[test]
    fn every_grant_in_the_shared_fixture_verifies_as_the_contract_verifies_it() {
        let fixture = fixture();
        let key = GrantKey::from_pem(&fixture.public_key).unwrap();
        assert!(fixture.grants.len() > 20);
        for Case { token, claim } in fixture.grants {
            assert_eq!(key.verify(&token), expected(claim), "grant {token:?}");
        }
    }

    // The hybrid cases, with both keys held: both kinds of answer, and every ig1 case still answered as before.
    #[test]
    fn every_hybrid_grant_in_the_shared_fixture_verifies_as_the_contract_verifies_it() {
        let fixture = fixture();
        let key = GrantKey::from_pem(&fixture.public_key)
            .unwrap()
            .with_hybrid(&fixture.public_key_pq)
            .ok()
            .unwrap();
        assert!(fixture.grants_pq.iter().any(|case| case.claim.is_some()));
        assert!(fixture.grants_pq.iter().any(|case| case.claim.is_none()));
        for Case { token, claim } in fixture.grants.into_iter().chain(fixture.grants_pq) {
            assert_eq!(key.verify(&token), expected(claim), "grant {token:?}");
        }
    }

    // An edge without the hybrid key refuses every ig2, the valid ones included, and says it takes ig1 alone.
    #[test]
    fn an_edge_without_the_hybrid_key_takes_no_ig2_and_says_so() {
        let fixture = fixture();
        let classical = GrantKey::from_pem(&fixture.public_key).unwrap();
        assert_eq!(
            (classical.versions(), classical.hybrid_fingerprint()),
            (vec!["ig1"], None)
        );
        for Case { token, .. } in fixture.grants_pq {
            assert_eq!(classical.verify(&token), None, "grant {token:?}");
        }
        let hybrid = GrantKey::from_pem(&fixture.public_key)
            .unwrap()
            .with_hybrid(&fixture.public_key_pq)
            .ok()
            .unwrap();
        assert_eq!(hybrid.versions(), vec!["ig1", "ig2"]);
        assert_eq!(hybrid.hybrid_fingerprint().map(|hex| hex.len()), Some(64));
    }

    #[test]
    fn a_hybrid_key_that_is_not_one_hsig_public_key_is_refused() {
        let fixture = fixture();
        let key = || GrantKey::from_pem(&fixture.public_key).unwrap();
        assert!(key().with_hybrid("").is_err());
        assert!(key().with_hybrid("%%%").is_err());
        assert!(key().with_hybrid(&fixture.public_key_pq[4..]).is_err());
        // Handed back as it was: still the classical key.
        let back = key().with_hybrid("%%%").err().unwrap();
        assert_eq!(back.versions(), vec!["ig1"]);
    }

    #[test]
    fn a_key_that_is_not_one_ed25519_spki_is_refused() {
        assert!(GrantKey::from_pem("").is_none());
        assert!(
            GrantKey::from_pem("-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n")
                .is_none()
        );
        // A P-256 key's SPKI: well-formed PEM naming another algorithm.
        let p256 = "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUVyTWx+ba0rORouIzlxorOCevyMl\nlHcEsW3R00YaI7S6+7FIgmh/8zuBIX0NJn0oHMGs9ccIcwyXZsPl3rSU4g==\n-----END PUBLIC KEY-----\n";
        assert!(SubjectPublicKeyInfoDer::from_pem_slice(p256.as_bytes()).is_ok());
        assert!(GrantKey::from_pem(p256).is_none());
    }

    #[test]
    fn an_env_value_with_escaped_newlines_is_the_same_key() {
        let fixture = fixture();
        let escaped = fixture.public_key.replace('\n', "\\n");
        let key = GrantKey::from_pem(&escaped).unwrap();
        assert!(key.verify(&fixture.grants[0].token).is_some());
    }
}
