//! hsig/1 verification: Ed25519 and ML-DSA-87 over `"intentic-sig/1 <domain>\n" ‖ message`, true only when both halves
//! verify. Keys and signatures travel as one string of bytes each, Ed25519's half first. Signing stays in TypeScript,
//! where every hsig/1 key lives; Rust only checks.

use aws_lc_rs::signature::{ED25519, ML_DSA_87, UnparsedPublicKey};

use crate::Error;

/// The suite's name, as formats that carry it spell it.
pub const SUITE: &str = "hsig/1";
pub const ED25519_PUBLIC_BYTES: usize = 32;
pub const ED25519_SIG_BYTES: usize = 64;
pub const MLDSA87_PUBLIC_BYTES: usize = 2592;
pub const MLDSA87_SIG_BYTES: usize = 4627;
/// A public key on the wire: Ed25519's 32 bytes, then ML-DSA-87's.
pub const PUBLIC_BYTES: usize = ED25519_PUBLIC_BYTES + MLDSA87_PUBLIC_BYTES;
/// A signature on the wire: Ed25519's 64 bytes, then ML-DSA-87's.
pub const SIG_BYTES: usize = ED25519_SIG_BYTES + MLDSA87_SIG_BYTES;
const PREFIX: &str = "intentic-sig/1";
/// The y of every Ed25519 point of small order as it is encoded, the sign bit clear: 0, 1 and -1, then the two of order 8.
/// AWS-LC itself refuses 0 and 1 written as p and p + 1.
const SMALL_ORDER_Y: [&str; 5] = [
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
];

/// What is signed: the prefix, the domain and a newline, then the message.
///
/// # Errors
/// `Malformed` for a domain that is not lowercase words (`[a-z0-9][a-z0-9:/._-]*`, at most 100 bytes), which could
/// otherwise run into the message.
pub fn signed_bytes(domain: &str, message: &[u8]) -> Result<Vec<u8>, Error> {
    let bytes = domain.as_bytes();
    let first_ok = bytes
        .first()
        .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    let rest_ok = bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b":/._-".contains(b));
    if !first_ok || !rest_ok || bytes.len() > 100 {
        return Err(Error::Malformed("signature domain"));
    }
    Ok([format!("{PREFIX} {domain}\n").as_bytes(), message].concat())
}

/// The Ed25519 half of either suite. AWS-LC takes a public key of small order, under which a signature made with no
/// secret at all verifies; RFC 8032's strict readers, TypeScript's among them, refuse the key, and so does this.
pub(crate) fn ed25519_half(public: &[u8], bytes: &[u8], signature: &[u8]) -> bool {
    let Ok(mut y) = <[u8; ED25519_PUBLIC_BYTES]>::try_from(public) else {
        return false;
    };
    y[ED25519_PUBLIC_BYTES - 1] &= 0x7f;
    let y: String = y.iter().map(|byte| format!("{byte:02x}")).collect();
    !SMALL_ORDER_Y.contains(&y.as_str())
        && UnparsedPublicKey::new(&ED25519, public)
            .verify(bytes, signature)
            .is_ok()
}

/// True only when both halves of `signature` verify over `domain` and `message` with `public`; anything malformed is
/// false.
#[must_use]
pub fn verify(domain: &str, message: &[u8], signature: &[u8], public: &[u8]) -> bool {
    if signature.len() != SIG_BYTES || public.len() != PUBLIC_BYTES {
        return false;
    }
    let Ok(bytes) = signed_bytes(domain, message) else {
        return false;
    };
    let (ed_sig, dsa_sig) = signature.split_at(ED25519_SIG_BYTES);
    let (ed_key, dsa_key) = public.split_at(ED25519_PUBLIC_BYTES);
    ed25519_half(ed_key, &bytes, ed_sig)
        && UnparsedPublicKey::new(&ML_DSA_87, dsa_key)
            .verify(&bytes, dsa_sig)
            .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domains_are_lowercase_words() {
        assert_eq!(
            signed_bytes("ticket", b"x").unwrap(),
            b"intentic-sig/1 ticket\nx"
        );
        assert!(signed_bytes("grant\nforged", b"x").is_err());
        assert!(signed_bytes("Grant", b"x").is_err());
        assert!(signed_bytes("", b"x").is_err());
        assert!(signed_bytes("gr ant", b"x").is_err());
        assert!(signed_bytes("-grant", b"x").is_err());
        assert!(signed_bytes("a:b/c.d_e-9", b"x").is_ok());
        assert!(signed_bytes(&"a".repeat(100), b"x").is_ok());
        assert!(signed_bytes(&"a".repeat(101), b"x").is_err());
        assert!(signed_bytes("gr\u{e4}nt", b"x").is_err());
    }

    #[test]
    fn a_key_of_small_order_verifies_nothing() {
        // R the identity and S zero: what anyone can write, and what such a key accepts for one message in eight or more.
        let mut forged = [0u8; ED25519_SIG_BYTES];
        forged[0] = 1;
        // The curve has eight points of small order, and they share five y.
        assert_eq!(SMALL_ORDER_Y.len(), 5);
        for y in SMALL_ORDER_Y {
            let mut taken_by_the_library = 0;
            for sign in [0u8, 0x80] {
                let mut key = hex::decode(y).unwrap();
                key[31] |= sign;
                for n in 0..64u8 {
                    assert!(!ed25519_half(&key, &[n], &forged), "{y} {sign} {n}");
                    let library = UnparsedPublicKey::new(&ED25519, &key).verify(&[n], &forged);
                    taken_by_the_library += u32::from(library.is_ok());
                }
            }
            // The table is what refuses it; were the library to start, this says the row can go.
            assert!(taken_by_the_library > 0, "{y}");
        }
        // 0 and 1 as p and p + 1, which the library is to refuse as RFC 8032 has it.
        for (low, high) in [(0xed, 0x7f), (0xed, 0xff), (0xee, 0x7f), (0xee, 0xff)] {
            let mut key = [0xff; ED25519_PUBLIC_BYTES];
            key[0] = low;
            key[31] = high;
            for n in 0..64u8 {
                assert!(!ed25519_half(&key, &[n], &forged), "{low:x} {high:x} {n}");
            }
        }
    }

    #[test]
    fn malformed_inputs_verify_nothing() {
        assert!(!verify(
            "grant",
            b"m",
            &[0u8; SIG_BYTES - 1],
            &[0u8; PUBLIC_BYTES]
        ));
        assert!(!verify(
            "grant",
            b"m",
            &[0u8; SIG_BYTES],
            &[0u8; PUBLIC_BYTES]
        ));
    }
}
