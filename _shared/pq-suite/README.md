# pq-suite

The crypto suites for the parts that are not TypeScript: `hkem/1` encrypts to a public key with X25519 and ML-KEM-1024 combined, `hsig/1` verifies an Ed25519 + ML-DSA-87 signature, and `hsig-root/1` an Ed25519 + SLH-DSA-SHA2-256s one.

[sandbox-contract](../sandbox-contract) decides which suite a use takes and holds the TypeScript side. Both sides agree on every byte: the tests read the bytes its suites recorded in `golden/crypto-suites.json`.

## Rules

- It exists twice. The edge, `ic` and remoted build the Blood, over [awslc](../awslc). The desktop app builds the Rust crate in the same folder. Change both together.
- This side only verifies signatures. Every key that signs lives in TypeScript.
- ML-KEM-1024 and ML-DSA-87 come from AWS-LC's formally verified code. It cannot derive an ML-KEM public key from a stored secret one, so a stored key pair keeps its public half beside the secret.
- `hsig-root/1` is the release key's suite, which the desktop updater checks a download with. AWS-LC has no SLH-DSA. The Blood has its own in [slh_dsa.blood](src/slh_dsa.blood), and the Rust takes RustCrypto's, behind the feature `root`.

## Key files

- [src/hkem.blood](src/hkem.blood): key pairs, encapsulation, the combiner, seal and open.
- [src/hsig.blood](src/hsig.blood) and [src/hsig_root.blood](src/hsig_root.blood): verification.
- [src/golden_tests.blood](src/golden_tests.blood): the recorded bytes, made again here.

## Commands

```sh
blood test _shared/pq-suite
cargo test --manifest-path _shared/pq-suite/Cargo.toml --all-features
```
