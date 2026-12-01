# pq-suite

The crypto suites' Rust port: `hkem/1` to encrypt to a public key with X25519 and ML-KEM-1024 combined, `hsig/1` to verify an Ed25519 + ML-DSA-87 signature, and behind the `root` feature `hsig-root/1` to verify an Ed25519 + SLH-DSA-SHA2-256s one, byte for byte what `@intentic/sandbox-contract/crypto` makes.

- The suites, and which one each use takes, are [docs/architecture/cryptography.md](../../docs/architecture/cryptography.md).
  This crate is their Rust side, so a Rust end (the edge, `ic`, remoted) and a TypeScript end agree on every byte.
- `tests/golden.rs` reads the contract's `golden/crypto-suites.json`, which the TypeScript suites write and test
  against, and checks the combiner, decapsulation, the AEAD and `hsig/1` verification against it.
- Built on `aws-lc-rs`, the same provider rustls uses across the repository: ML-KEM-1024 and ML-DSA-87 come from
  AWS-LC's formally verified implementations. AWS-LC cannot derive an ML-KEM encapsulation key from a raw decapsulation
  key, so a stored key pair keeps its public half beside the secret (`hkem::KeyPair::from_parts`).
- Rust only verifies `hsig/1` and `hsig-root/1`: every key that signs lives in TypeScript.
- `hsig_root` (the `root` feature, 2026-12-01) is the release key's suite, which the desktop updater checks a download
  with. aws-lc-rs (1.19) exposes no SLH-DSA, so that half is RustCrypto's `slh-dsa`, pinned exactly while
  it is a release candidate and compiled only by a crate that turns `root` on. CI's `netd-check` tests with
  `--all-features`, so its golden vector is checked there.
- Its own Cargo workspace, built by path by whatever needs it and tested on its own in CI's `netd-check` job.

## Key files

- [src/hkem.rs](src/hkem.rs) — hkem/1: key pairs, encapsulation, the combiner, seal and open.
- [src/hsig.rs](src/hsig.rs) — hsig/1 verification over the domain-prefixed bytes.
- [src/hsig_root.rs](src/hsig_root.rs) — hsig-root/1 verification (the `root` feature), the release key's suite.
- [tests/golden.rs](tests/golden.rs) — the TypeScript suites' recorded bytes, reproduced here.
