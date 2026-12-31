# Security read of pq-suite

Read on 2026-12-31 by separate runs of one AI model (Claude Opus 5.6), none shown what another had found. No person has audited it. Three read the package before the fixes. A fourth, after them, was cut off before its report, and what its runs showed is counted below. The fifth read the code after that and found nothing that called for a change to it. Then the Rust `hkem`, which nothing shipped used, was deleted. A sixth read took the Rust that was left, with the same result. Then the Rust `hsig/1` went too, and what `hsig-root/1` shared with it moved into its file. A seventh read took the Rust after that, again with the same result. The Blood has not changed since the fifth. Every line of the Blood and the Rust was read, with the functions of [awslc](../../awslc) it calls and the TypeScript twin in [sandbox-contract](../../sandbox-contract/src/protocol/crypto).

## Threat model

The attacker writes everything that arrives from outside: public keys, encapsulations, nonces, ciphertexts, signatures and the messages they sign. He may sit in the middle, hold keys of his own, break one half of a hybrid, and later read the memory a process has freed. He has no secret of the honest side and runs no code in its process.

## Found, and what became of it

No read found a way to forge a signature under an honest key, open a box, or crash a caller.

| Finding | Severity | Outcome |
| --- | --- | --- |
| The AES-256 key stayed on the stack after every seal and open: AWS-LC's cleanup does nothing for AES-GCM | Medium | Fixed in `shim.c`. A memory scan no longer finds it |
| An Ed25519 key of small order was accepted, under which anyone can sign. An all-zero hsig/1 key could be forged whole | Low | Fixed in both twins. TypeScript already refused it |
| A stored pair loaded though its ML-KEM half was another key's | Low | Fixed. Both halves are compared |
| The Rust `hkem` wiped none of its secrets | Low | Gone with the file: no shipped Rust encrypts |
| `combine` took secrets of any length, and the twins then derived different keys | Low | Fixed. It takes 32 bytes |
| TypeScript threw on a malformed domain where it promises `false` | Low | Fixed |
| The tests passed with a constant ephemeral key, a zero nonce, most of the small-order table gone, a longer signature let through, or the Rust's length checks deleted | Low | Fixed. Each of these now fails a test |
| The holder of a key can make a signature TypeScript accepts and AWS-LC refuses | Low | Kept. It forges nothing, and no caller lets a signer gain by it |
| The signed bytes do not name the suite | Low | Kept, since changing them breaks every signature. The README forbids sharing an Ed25519 seed between suites |
| A stored pair whose ML-KEM secret is damaged elsewhere than in its public key still loads | Note | Kept. It opens nothing. The README claimed more and now says so |
| The Rust refuses an ML-DSA-87 key that starts like a smaller key's X.509 header, and the twins take it | Note | Gone with the file: no Rust checks hsig/1 |

## Compared with a second implementation

The final code was run on 26,852 altered inputs against its twins, about half of them by the fifth reader. Blood and Rust never differed. TypeScript differed on 470, all of the kind kept above. The sixth reader ran 11,252 more over the two signature suites. There Blood and Rust differed on 8 hsig/1 keys made for it, and Rust took nothing that TypeScript refused. The seventh ran 11,852 over `hsig-root/1`. TypeScript took 1,005 that Rust refused, all of the kind kept above, and Rust took nothing that TypeScript refused. Of 1,060 run through both, Blood and Rust differed on none. The first three reads ran more than 25,000 before the fixes, among them 2,104 SLH-DSA signatures against a verifier written from FIPS 205.

The tests were tried against 21 deliberate faults in the Blood, wipes aside. They catch 16. The other five loosen a length check behind which a second one stands, and change no answer. Of 37 faults in the Rust they catch 34. Two of the others change no answer, and the third lets a `+` into a domain name.

## Not looked at

- AWS-LC, RustCrypto's `slh-dsa`, `@noble` and the Blood compiler, which are trusted.
- Anything but x86-64 Linux: no arm64, Windows or Android build was run.
- Timing and other side channels, beyond the use of constant-time comparison.
- Whether a wipe is still there: no test reads freed memory, so dropping one fails nothing. Memory was scanned by hand in the reads.
- The callers, past how they use this package. Two places in `ic` that left secrets in freed memory were fixed after the fifth read. The desktop updater's `pq.rs` did not compare the platform a release was signed for with the one it runs on. It does now, and the seventh reader read it: of 40,000 altered manifests it took none it should not.
