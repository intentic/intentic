//! The Rust port of `hsig-root/1`, the release key's signature suite: `hsig_root` verifies an Ed25519 + SLH-DSA-SHA2-256s
//! signature. It is defined over bytes, exactly as `@intentic/sandbox-contract/crypto` defines it, and `tests/golden.rs`
//! holds this crate to the same golden/crypto-suites.json the TypeScript is held to. No Rust encrypts or checks an
//! hsig/1 signature, so those suites have no port here.

pub mod hsig_root;
