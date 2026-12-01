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
    UnparsedPublicKey::new(&ED25519, ed_key)
        .verify(&bytes, ed_sig)
        .is_ok()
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
