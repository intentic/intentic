//! The crypto suites' Rust port (docs/architecture/cryptography.md). `hkem` encrypts to a public key with X25519 and
//! ML-KEM-1024 combined, `hsig` verifies an Ed25519 + ML-DSA-87 signature, and `hsig_root` (the `root` feature) an
//! Ed25519 + SLH-DSA-SHA2-256s one. All are defined over bytes, exactly as
//! `@intentic/sandbox-contract/crypto` defines them, and `tests/golden.rs` holds this crate to the same
//! golden/crypto-suites.json the TypeScript is held to.

pub mod hkem;
pub mod hsig;
#[cfg(feature = "root")]
pub mod hsig_root;

use std::fmt;

/// Why an operation refused: an input of the wrong shape, or the cryptography failing (a wrong key, a changed byte).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// An input was not the length or form the suite fixes; names which.
    Malformed(&'static str),
    /// The underlying library refused: a low-order point, a failed tag, an internal error.
    Crypto,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(what) => write!(f, "malformed {what}"),
            Self::Crypto => f.write_str("the cryptographic operation failed"),
        }
    }
}

impl std::error::Error for Error {}

impl From<aws_lc_rs::error::Unspecified> for Error {
    fn from(_: aws_lc_rs::error::Unspecified) -> Self {
        Self::Crypto
    }
}

impl From<aws_lc_rs::error::KeyRejected> for Error {
    fn from(_: aws_lc_rs::error::KeyRejected) -> Self {
        Self::Crypto
    }
}
