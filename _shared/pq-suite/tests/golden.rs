//! Holds this crate to `_shared/sandbox-contract/golden/crypto-suites.json`, the bytes the TypeScript suites make: the
//! same key from the same secrets, the recorded box opened, the recorded hsig/1 signature verified, and with the `root`
//! feature the recorded hsig-root/1 one.

use pq_suite::{hkem, hsig};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HkemVector {
    name: String,
    info: String,
    recipient_seed: String,
    recipient_public: String,
    recipient_mlkem_secret: String,
    context: String,
    enc: String,
    ss_mlkem: String,
    ss_x25519: String,
    key: String,
    nonce: String,
    plaintext: String,
    ciphertext: String,
}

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
    hkem: Vec<HkemVector>,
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
    assert!(!golden.hkem.is_empty() && !golden.hsig.is_empty());
    golden
}

fn bytes(text: &str) -> Vec<u8> {
    hex::decode(text).expect("hex")
}

#[test]
fn hkem_derives_the_recorded_key_and_opens_the_recorded_box() {
    for vector in golden().hkem {
        let public = hkem::PublicKey::from_bytes(&bytes(&vector.recipient_public)).unwrap();
        let enc = hkem::Encapsulation::from_bytes(&bytes(&vector.enc)).unwrap();
        let context = bytes(&vector.context);
        let combined = hkem::combine(
            &bytes(&vector.ss_mlkem).try_into().unwrap(),
            &bytes(&vector.ss_x25519).try_into().unwrap(),
            &enc,
            &public,
            &context,
            &vector.info,
        );
        assert_eq!(
            hex::encode(combined),
            vector.key,
            "{}: the combiner",
            vector.name
        );

        let seed = bytes(&vector.recipient_seed);
        let keys =
            hkem::KeyPair::from_parts(&seed[..32], &bytes(&vector.recipient_mlkem_secret), public)
                .unwrap();
        assert_eq!(
            hex::encode(keys.decapsulate(&enc, &context, &vector.info).unwrap()),
            vector.key,
            "{}: decapsulation",
            vector.name
        );

        let sealed = hkem::Sealed {
            enc,
            nonce: bytes(&vector.nonce).try_into().unwrap(),
            ciphertext: bytes(&vector.ciphertext),
        };
        assert_eq!(
            hex::encode(keys.open(&sealed, &context, &vector.info).unwrap()),
            vector.plaintext,
            "{}: the box",
            vector.name
        );
    }
}

#[test]
fn a_box_sealed_here_opens_with_the_recorded_keys() {
    let vector = golden().hkem.into_iter().next().unwrap();
    let public = hkem::PublicKey::from_bytes(&bytes(&vector.recipient_public)).unwrap();
    let seed = bytes(&vector.recipient_seed);
    let keys = hkem::KeyPair::from_parts(
        &seed[..32],
        &bytes(&vector.recipient_mlkem_secret),
        public.clone(),
    )
    .unwrap();
    let sealed = hkem::seal(&public, b"from rust", b"ctx", "intentic-golden/v1").unwrap();
    assert_eq!(
        keys.open(&sealed, b"ctx", "intentic-golden/v1").unwrap(),
        b"from rust"
    );
}

#[test]
fn a_stored_pair_whose_parts_do_not_match_or_are_cut_is_refused() {
    let vector = golden().hkem.into_iter().next().unwrap();
    let seed = bytes(&vector.recipient_seed);
    let kem = bytes(&vector.recipient_mlkem_secret);
    let public = bytes(&vector.recipient_public);
    let is_malformed = |x25519: &[u8], mlkem1024: &[u8], public: &[u8]| {
        let to = hkem::PublicKey::from_bytes(public).unwrap();
        let made = hkem::KeyPair::from_parts(x25519, mlkem1024, to);
        matches!(made, Err(pq_suite::Error::Malformed(_)))
    };
    assert!(!is_malformed(&seed[..32], &kem, &public));
    // Each half of the public key, one byte off.
    for at in [0, 32, hkem::PUBLIC_BYTES - 1] {
        let mut other = public.clone();
        other[at] ^= 1;
        assert!(is_malformed(&seed[..32], &kem, &other), "byte {at}");
    }
    assert!(is_malformed(&seed[..31], &kem, &public));
    assert!(is_malformed(&seed[..33], &kem, &public));
    assert!(is_malformed(&seed[..32], &kem[..1600], &public));
    assert!(is_malformed(&seed[..32], &longer(&kem), &public));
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
        let mut changed = signature;
        changed[10] ^= 1;
        assert!(
            !hsig_root::verify(&vector.domain, &message, &changed, &public),
            "{}: the Ed25519 half",
            vector.name
        );
    }
}
