# awslc

[AWS-LC](https://github.com/aws/aws-lc) for Blood: the hashes, ciphers, signatures, key exchange and TLS that every Blood program in this repository uses.

Blood's own cryptography is unaudited and has no post-quantum key exchange, so nothing here that keeps a secret or checks a
signature may use it. The Rust that stays uses AWS-LC too, through
`aws-lc-rs`.

- The shim is one flat C function per operation. It takes lengths beside every buffer, refuses a wrong one before AWS-LC sees
  it, and answers 1 or 0. Blood never holds an AWS-LC pointer it could misuse, except a handle it cannot look inside.
- A signature check answers a `bool`. Everything else fails with `Refused`, which carries no reason: a reason is what an attacker reads.
- TLS (`awslc.tls`) touches no socket: bytes from the peer go in with `feed`, bytes for the peer come out with `drain`, and
  whoever owns the socket moves them. A client checks the chain, the dates and the name, and a refusal says which of them
  failed, in the words rustls uses. Its buffers are bounded: a session takes no more than it has room for.
- A QUIC library runs the handshake itself. `itc_tls_quic_new` in [shim/tls.h](shim/tls.h) gives it libssl's session for a
  configuration made here, so it checks and presents certificates the same way.
- The roots are Mozilla's, in the program: [shim/roots.c](shim/roots.c), which [roots.sh](roots.sh) makes from the `webpki-roots` release
  it pins by checksum. `roots.sh --check` says whether the file is what that release gives.
- Argon2id is Blood code, since AWS-LC has none.
- [build.sh](build.sh) builds the static libraries for a target from the source archive `_tools/blood/pins.env` pins. They go in
  `~/.blood`, once per machine rather than once per checkout.

## Key files

- [src/awslc.blood](src/awslc.blood) — every operation, as Blood calls it.
- [src/tls.blood](src/tls.blood) — configurations, trusted roots, and certificate slots that can be refilled while a server runs.
- [src/tls_session.blood](src/tls_session.blood) — one TLS connection, as bytes in and bytes out.
- [src/argon2.blood](src/argon2.blood) — Argon2id (RFC 9106).
- [src/certificate.blood](src/certificate.blood) — PEM, a certificate's dates, and certificates made for tests.
- [shim/shim.h](shim/shim.h) and [shim/tls.h](shim/tls.h) — the C side: what each function takes and refuses.
- [build.sh](build.sh) — the static libraries, per target.

## Commands

```sh
_shared/awslc/build.sh linux-x64
blood test _shared/awslc
_shared/awslc/roots.sh --check
```
