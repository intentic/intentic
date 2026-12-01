//! hsig-root/1 verification: Ed25519 and SLH-DSA-SHA2-256s over `"intentic-sig/1 <domain>\n" ‖ message`, true only
//! when both halves verify. The suite of the keys that anchor the rest (the release key, a recovery key): SLH-DSA rests
//! on hash functions alone, so a break of the lattice problems ML-KEM and ML-DSA share cannot reach it. Behind the
//! `root` feature, so only what checks a root key compiles RustCrypto's `slh-dsa` (aws-lc-rs exposes no SLH-DSA).
//! Signing stays in TypeScript, where the release key's seed lives.

use aws_lc_rs::signature::{ED25519, UnparsedPublicKey};
use slh_dsa::signature::Verifier;
use slh_dsa::{Sha2_256s, Signature, VerifyingKey};

use crate::hsig::{ED25519_PUBLIC_BYTES, ED25519_SIG_BYTES, signed_bytes};

/// The suite's name, as formats that carry it spell it.
pub const SUITE: &str = "hsig-root/1";
pub const SLHDSA256S_PUBLIC_BYTES: usize = 64;
pub const SLHDSA256S_SIG_BYTES: usize = 29_792;
/// A public key on the wire: Ed25519's 32 bytes, then SLH-DSA-SHA2-256s's 64.
pub const PUBLIC_BYTES: usize = ED25519_PUBLIC_BYTES + SLHDSA256S_PUBLIC_BYTES;
/// A signature on the wire: Ed25519's 64 bytes, then SLH-DSA-SHA2-256s's 29,792.
pub const SIG_BYTES: usize = ED25519_SIG_BYTES + SLHDSA256S_SIG_BYTES;

/// True only when both halves of `signature` verify over `domain` and `message` with `public`; anything malformed is
/// false. The SLH-DSA half is FIPS 205's pure signature with an empty context, as `@noble/post-quantum` makes it.
#[must_use]
pub fn verify(domain: &str, message: &[u8], signature: &[u8], public: &[u8]) -> bool {
    if signature.len() != SIG_BYTES || public.len() != PUBLIC_BYTES {
        return false;
    }
    let Ok(bytes) = signed_bytes(domain, message) else {
        return false;
    };
    let (ed_sig, slh_sig) = signature.split_at(ED25519_SIG_BYTES);
    let (ed_key, slh_key) = public.split_at(ED25519_PUBLIC_BYTES);
    let (Ok(slh_key), Ok(slh_sig)) = (
        VerifyingKey::<Sha2_256s>::try_from(slh_key),
        Signature::<Sha2_256s>::try_from(slh_sig),
    ) else {
        return false;
    };
    UnparsedPublicKey::new(&ED25519, ed_key)
        .verify(&bytes, ed_sig)
        .is_ok()
        && slh_key.verify(&bytes, &slh_sig).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_inputs_verify_nothing() {
        assert!(!verify(
            "release",
            b"m",
            &[0u8; SIG_BYTES - 1],
            &[0u8; PUBLIC_BYTES]
        ));
        assert!(!verify(
            "release",
            b"m",
            &[0u8; SIG_BYTES],
            &[0u8; PUBLIC_BYTES + 1]
        ));
        assert!(!verify(
            "Release",
            b"m",
            &[0u8; SIG_BYTES],
            &[0u8; PUBLIC_BYTES]
        ));
        assert!(!verify(
            "release",
            b"m",
            &[0u8; SIG_BYTES],
            &[0u8; PUBLIC_BYTES]
        ));
    }
}
