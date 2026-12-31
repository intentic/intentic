//! Holds this crate to `_shared/sandbox-contract/golden/crypto-suites.json`, the bytes the TypeScript suites make: the
//! recorded hsig/1 signature verified, and with the `root` feature the recorded hsig-root/1 one.

use pq_suite::hsig;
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
    hsig: Vec<SigVector>,
    #[cfg_attr(not(feature = "root"), allow(dead_code))]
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
    assert!(!golden.hsig.is_empty());
    golden
}

fn bytes(text: &str) -> Vec<u8> {
    hex::decode(text).expect("hex")
}

/// An ML-DSA-87 key's X.509 header. The library reads a key with it in front too, which would give one key two spellings.
const X509_MLDSA87: [u8; 22] = [
    0x30, 0x82, 0x0a, 0x32, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03,
    0x13, 0x03, 0x82, 0x0a, 0x21, 0x00,
];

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
fn hsig_verifies_the_recorded_signature_and_nothing_changed() {
    for vector in golden().hsig {
        assert_eq!(vector.suite, hsig::SUITE);
        let (message, signature, public) = (
            bytes(&vector.message),
            bytes(&vector.signature),
            bytes(&vector.public),
        );
        assert!(
            hsig::verify(&vector.domain, &message, &signature, &public),
            "{}",
            vector.name
        );
        assert!(!hsig::verify(
            &format!("{}-other", vector.domain),
            &message,
            &signature,
            &public
        ));
        let mut changed = signature.clone();
        changed[hsig::ED25519_SIG_BYTES + 100] ^= 1;
        assert!(
            !hsig::verify(&vector.domain, &message, &changed, &public),
            "{}: the ML-DSA half",
            vector.name
        );
        assert!(
            !hsig::verify(
                &vector.domain,
                &message,
                &written(&signature, 64),
                &written(&public, 32)
            ),
            "{}: a key of small order",
            vector.name
        );
        // One signature has one spelling: nothing may trail it, or the key.
        assert!(!hsig::verify(
            &vector.domain,
            &message,
            &longer(&signature),
            &public
        ));
        assert!(!hsig::verify(
            &vector.domain,
            &message,
            &signature,
            &longer(&public)
        ));
        let (ed25519, mldsa87) = public.split_at(hsig::ED25519_PUBLIC_BYTES);
        assert!(!hsig::verify(
            &vector.domain,
            &message,
            &signature,
            &[ed25519, &X509_MLDSA87, mldsa87].concat()
        ));
        assert!(!hsig::verify(&vector.domain, &message, &[], &public));
        assert!(!hsig::verify(&vector.domain, &message, &signature, &[]));
        let mut changed = signature;
        changed[10] ^= 1;
        assert!(
            !hsig::verify(&vector.domain, &message, &changed, &public),
            "{}: the Ed25519 half",
            vector.name
        );
    }
}

#[cfg(feature = "root")]
#[test]
fn hsig_root_verifies_the_recorded_signature_and_nothing_changed() {
    use pq_suite::hsig_root;
    let vectors = golden().hsig_root;
    assert!(
        !vectors.is_empty(),
        "the golden file has no hsigRoot vector"
    );
    for vector in vectors {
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
        changed[hsig::ED25519_SIG_BYTES + 100] ^= 1;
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
