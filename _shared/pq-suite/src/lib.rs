//! The signature suites' Rust port. `hsig` verifies an Ed25519 + ML-DSA-87 signature, and `hsig_root` (the `root`
//! feature) an Ed25519 + SLH-DSA-SHA2-256s one. Both are defined over bytes, exactly as
//! `@intentic/sandbox-contract/crypto` defines them, and `tests/golden.rs` holds this crate to the same
//! golden/crypto-suites.json the TypeScript is held to. No Rust encrypts, so hkem/1 has no port here.

pub mod hsig;
#[cfg(feature = "root")]
pub mod hsig_root;

use std::fmt;

/// Why an operation refused: an input of the wrong shape.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// An input was not the length or form the suite fixes; names which.
    Malformed(&'static str),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(what) => write!(f, "malformed {what}"),
        }
    }
}

impl std::error::Error for Error {}
