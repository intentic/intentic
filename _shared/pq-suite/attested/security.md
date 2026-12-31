# Security read of pq-suite

Read on 2026-12-31 by separate runs of one AI model (Claude Opus 5.6), none shown what another had found. No person has audited it. Three read the package before the fixes. A fourth, after them, was cut off before its report, and what its runs showed is counted below. The fifth read the code as it now stands and found nothing that called for a change to it. Every line of the Blood and the Rust was read, with the functions of [awslc](../../awslc) it calls and the TypeScript twin in [sandbox-contract](../../sandbox-contract/src/protocol/crypto).

## Threat model

The attacker writes everything that arrives from outside: public keys, encapsulations, nonces, ciphertexts, signatures and the messages they sign. He may sit in the middle, hold keys of his own, break one half of a hybrid, and later read the memory a process has freed. He has no secret of the honest side and runs no code in its process.

## Found, and what became of it

No read found a way to forge a signature under an honest key, open a box, or crash a caller.

| Finding | Severity | Outcome |
| --- | --- | --- |
| The AES-256 key stayed on the stack after every seal and open: AWS-LC's cleanup does nothing for AES-GCM | Medium | Fixed in `shim.c`. A memory scan no longer finds it |
| An Ed25519 key of small order was accepted, under which anyone can sign. An all-zero hsig/1 key could be forged whole | Low | Fixed in both twins. TypeScript already refused it |
| A stored pair loaded though its ML-KEM half was another key's | Low | Fixed. Both halves are compared |
| The Rust `hkem` wiped none of its secrets | Low | Fixed as far as Rust allows, see below |
| `combine` took secrets of any length, and the twins then derived different keys | Low | Fixed. It takes 32 bytes |
| TypeScript threw on a malformed domain where it promises `false` | Low | Fixed |
| The tests passed with a constant ephemeral key, a zero nonce, most of the small-order table gone, or a longer signature let through | Low | Fixed. Each of these now fails a test |
| The holder of a key can make a signature TypeScript accepts and AWS-LC refuses | Low | Kept. It forges nothing, and no caller lets a signer gain by it |
| The signed bytes do not name the suite | Low | Kept, since changing them breaks every signature. The README forbids sharing an Ed25519 seed between suites |
| A stored pair whose ML-KEM secret is damaged elsewhere than in its public key still loads | Note | Kept. It opens nothing. The README claimed more and now says so |
| Rust moves can leave copies of a derived key on the stack | Low | Kept. No shipped Rust calls `hkem` |

## Compared with a second implementation

The final code was run on 26,852 altered inputs against its twins, about half of them by the fifth reader. Blood and Rust never differed. TypeScript differed on 470, all of the kind kept above. The first three reads ran more than 25,000 before the fixes, among them 2,104 SLH-DSA signatures against a verifier written from FIPS 205.

The tests were tried against 21 deliberate faults in the Blood, wipes aside. They catch 16. The other five loosen a length check behind which a second one stands, and change no answer.

## Not looked at

- AWS-LC, RustCrypto's `slh-dsa`, `@noble` and the Blood compiler, which are trusted.
- Anything but x86-64 Linux: no arm64, Windows or Android build was run.
- Timing and other side channels, beyond the use of constant-time comparison.
- Whether a wipe is still there: no test reads freed memory, so dropping one fails nothing. Memory was scanned by hand in the reads.
- The callers. `session` in ic's `device_move/wire.blood` and `make_key` in its `second/handing.blood` leave part or all of a secret in freed memory.
