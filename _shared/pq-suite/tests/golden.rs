//! Holds this crate to `_shared/sandbox-contract/golden/crypto-suites.json`, the bytes the TypeScript suites make: the
//! recorded hsig-root/1 signature verified, and nothing changed about it.

use pq_suite::hsig_root;
use serde::Deserialize;

#[derive(Deserialize)]
struct SigVector {
    suite: String,
    name: String,
    domain: String,
    public: String,
    message: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    hsig_root: Vec<SigVector>,
}

fn golden() -> Golden {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../sandbox-contract/golden/crypto-suites.json"
    );
    let golden: Golden =
        serde_json::from_str(&std::fs::read_to_string(path).expect("golden/crypto-suites.json"))
            .expect("the golden file's shape");
    assert!(
        !golden.hsig_root.is_empty(),
        "the golden file has no hsigRoot vector"
    );
    golden
}

fn bytes(text: &str) -> Vec<u8> {
    hex::decode(text).expect("hex")
}

fn longer(whole: &[u8]) -> Vec<u8> {
    [whole, &[0]].concat()
}

/// `whole` with an Ed25519 half anyone can write, 1 then zeros: as a key the identity, as a signature R the identity and
/// S zero. Together they verify over every message for a reader that takes keys of small order.
fn written(whole: &[u8], half: usize) -> Vec<u8> {
    let mut out = whole.to_vec();
    out[..half].fill(0);
    out[0] = 1;
    out
}

#[test]
fn hsig_root_verifies_the_recorded_signature_and_nothing_changed() {
    for vector in golden().hsig_root {
        assert_eq!(vector.suite, hsig_root::SUITE);
        let (message, signature, public) = (
            bytes(&vector.message),
            bytes(&vector.signature),
            bytes(&vector.public),
        );
        assert_eq!(signature.len(), hsig_root::SIG_BYTES, "{}", vector.name);
        assert_eq!(public.len(), hsig_root::PUBLIC_BYTES, "{}", vector.name);
        assert!(
            hsig_root::verify(&vector.domain, &message, &signature, &public),
            "{}",
            vector.name
        );
        assert!(!hsig_root::verify(
            &format!("{}-other", vector.domain),
            &message,
            &signature,
            &public
        ));
        let mut other = message.clone();
        other.push(b'!');
        assert!(!hsig_root::verify(
            &vector.domain,
            &other,
            &signature,
            &public
        ));
        let mut changed = signature.clone();
        changed[hsig_root::ED25519_SIG_BYTES + 100] ^= 1;
        assert!(
            !hsig_root::verify(&vector.domain, &message, &changed, &public),
            "{}: the SLH-DSA half",
            vector.name
        );
        assert!(
            !hsig_root::verify(
                &vector.domain,
                &message,
                &written(&signature, 64),
                &written(&public, 32)
            ),
            "{}: a key of small order",
            vector.name
        );
        // One signature has one spelling: nothing may trail it, or the key.
        assert!(!hsig_root::verify(
            &vector.domain,
            &message,
            &longer(&signature),
            &public
        ));
        assert!(!hsig_root::verify(
            &vector.domain,
            &message,
            &signature,
            &longer(&public)
        ));
        assert!(!hsig_root::verify(&vector.domain, &message, &[], &public));
        assert!(!hsig_root::verify(
            &vector.domain,
            &message,
            &signature,
            &[]
        ));
        let mut changed = signature;
        changed[10] ^= 1;
        assert!(
            !hsig_root::verify(&vector.domain, &message, &changed, &public),
            "{}: the Ed25519 half",
            vector.name
        );
    }
}
