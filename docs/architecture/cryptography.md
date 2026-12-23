# Cryptography

Which algorithms intentic uses for what: one named suite per use, every public-key use hybrid (a classical algorithm and a post-quantum one, both required), and every format naming the suite it carries so the next change is a version, not a redesign.

```mermaid
flowchart LR
    use["What the code needs"] --> enc{"encrypt to<br/>a public key?"}
    use --> sig{"sign?"}
    use --> sym{"symmetric?"}
    enc --> hkem["hkem/1<br/>X25519 + ML-KEM-1024<br/>→ AES-256-GCM"]
    sig -->|"often: tokens, grants,<br/>envelopes, documents"| hsig["hsig/1<br/>Ed25519 + ML-DSA-87"]
    sig -->|"rarely: keys that<br/>anchor others"| root["hsig-root/1<br/>Ed25519 + SLH-DSA-SHA2-256s"]
    sym --> aead["AES-256-GCM · HKDF-SHA256<br/>HMAC-SHA256 · scrypt"]
    sym -->|"a shared link's copy"| ishare["ishare/1<br/>key in the link's fragment<br/>→ chunked AES-256-GCM"]
    tls["TLS"] --> pqtls["X25519MLKEM768 first<br/>(the ecosystem's hybrid)"]
```

## Rules

1. **Every public-key use is hybrid.** A classical algorithm alone is broken by a quantum computer, and a
   post-quantum one alone rests on younger assumptions; both together hold while either does. New code takes one of
   the suites ([`suites.ts`](../../_shared/sandbox-contract/src/protocol/crypto/suites.ts)) rather than a curve. The
   [`crypto-primitives`](../../_tools/checks/doors.rules.mjs) check holds it there: a raw curve, RSA or
   post-quantum primitive outside the suites' homes (`protocol/crypto`, `pq-suite`, the phone's `Hkem.kt`), the golden
   writer and tests is a finding unless the site says why, as a version-1 form an older peer still reads (rules 4 and
   5) or as one of rule 7's.
2. **The highest NIST level each use can afford**: ML-KEM-1024 and ML-DSA-87, not 768 and 65.
3. **Different foundations for the keys that anchor the rest.** A root key's post-quantum half is SLH-DSA, which rests
   on hash functions alone, so a break in lattices (ML-KEM and ML-DSA are both lattice schemes) does not reach it.
4. **Every format names its suite** (a version field, a prefix, a protocol id). A stronger choice is a new id beside
   the old one; the old one is still read until its horizon, and never written once both ends speak the new one.
5. **No downgrade.** Where an old peer can only take the classical form, a sender falls back to it only for a peer
   that has never shown a post-quantum key; once one is pinned, the classical form from or to that peer is refused.
6. **Full-length fingerprints** of everything a person compares, post-quantum keys included.
7. **Outside our control, by name**: WebAuthn passkeys (ES256, RS256, EdDSA), WebPKI and ACME certificates (P-256), Web
   Push and VAPID (P-256), Google's and Apple's JWTs (RS256, ES256), SSH user keys (Ed25519), user-supplied VPNs,
   minisign (below), another network's own signatures verified as it makes them (nostr's Schnorr, Atlas's Falcon), a key
   an issuer demands (e-Doręczenia's RSA-2048 request), the phone's presence key (EC P-256, the only kind the
   Android Keystore keeps behind a biometric gate), and what a PC's own parts sign and check on Intentic OS (the
   security chip's ECDSA P-256 statements, Secure Boot's RSA-2048). A site using one says so with `// allow(crypto-primitives): <why>`.
   A user's WireGuard config gains quantum resistance from a `PresharedKey` under `[Peer]`, which `wg-quick` applies as
   written; the VPN and exit forms say so in the config field's (i). Windows Hello's KeyCredential (RSA-2048, PKCS#1
   v1.5) is one too: the keyring derives a vault wrap's key from a Hello signature AND a secret kept under DPAPI, which
   is symmetric (`hello2`, [keyring](../../_devices/keyring/README.md#the-windows-hello-wrap)), so recovering the
   credential's private key does not open a stolen vault.

## Decisions

- **Hybrid, ML-KEM-1024 and ML-DSA-87, with SLH-DSA for roots** (2026-12-01). Anthropic's quasi-polynomial quantum
  algorithm for module lattices (30 Nov 2026) is far from practical against ML-KEM and ML-DSA, but its cost grows with
  the module rank, which the higher levels raise, and it lowered confidence in structured lattices generally. CIRG's
  advice was the highest level, hybrids across foundations and agility, which this follows. A third, non-lattice KEM
  (HQC, FrodoKEM, Classic McEliece) was rejected for now: HQC is not final, no audited JavaScript implementation of
  either exists (liboqs is for prototyping), and McEliece's keys run to a megabyte. It joins as `hkem/2` when one does.
- **Sandbox-to-sandbox moves to `s2s/2`** (2026-12-01). A sandbox's key set is an hsig/1 key and an hkem/1 key
  (fingerprint `isk2:`), and a new recovery key is hsig-root/1 (`isr2:`, secret `isrs2.`), the one key that anchors an
  identity across rotations. A sandbox holding an `s2s/1` set moves by itself on first need, its old key vouching for
  the new one through the existing `prev`, so a contact that pinned it can follow; `s2s/1` stays readable only, for
  envelopes stored under a previous key and vouches in a `prev` chain, and a peer speaking only `s2s/1` is refused with
  words saying it needs an update. A clean step rather than a hybrid of
  versions, since the protocol was days old and every daemon updates itself.
- **Only a key vouches for a key** (2026-12-22). A contact's new key is followed when the pinned key or its recovery key
  signed for it, never because a domain's TXT record names it: DNS is no part of this chain of trust, and a domain can
  change hands. A sandbox's address is unauthenticated too, so a contact is followed to a new host only once that host
  serves the pinned key's document ([links.md](links.md#a-contact-is-its-key-wherever-it-is)).
- **Releases are signed twice, minisign and the release key on `hsig-root/1`** (2026-12-01). The minisign key (Ed25519,
  id F384CE6F888FF96A) still signs every installer and `SHA256SUMS`, since every installed updater and agent knows only
  it. Beside it the release's post-quantum key signs the same sums as `SHA256SUMS.slh.sig` (domain
  `intentic-release-sums`, over `"<version>\n" ‖ SHA256SUMS`, so an older release's sums cannot answer for a newer one)
  and each installer in `latest.json` as `pqSignature` (domain `intentic-desktop-update`, over
  `"<version>\n<platform>\n<sha256>\n"`), which a new desktop app checks after the download because `latest.json` is
  itself listed in the sums. The seed is the release workflow's `RELEASE_PQ_SIGNING_SEED` secret; the public key is
  [`release-pq-key.ts`](../../_devices/machine/src/release/release-pq-key.ts) and the desktop app's
  `release-pq-key.json`, null until the owner makes it, and while null nothing is fetched or checked. Agents and apps
  built with the key check a signature that is there and require it from the key's cut-over on. Per-installer signatures
  were chosen over the desktop fetching the sums: the app checks the bytes it holds, with no second download that a
  network failure could turn into a refused update.
- **Our own combiner over the library's hybrids.** `@noble/post-quantum`'s `hybrid.js` calls itself flawed and offers
  no X25519 + ML-KEM-1024 pairing; ours ([`hkem.ts`](../../_shared/sandbox-contract/src/protocol/crypto/hkem.ts)) binds
  every ciphertext and key the way X-Wing does and is short enough to port.
- **The keyring's sealed boxes go hybrid one receiver at a time** (2026-12-01). A box (`policy/keyring-seal.ts`) keeps
  its classical fields and adds `suite: "hkem/1"` and `kem`; each receiver publishes its hkem/1 key in an optional field
  beside its X25519 key (`sealPq`, `inboxPq`, `keyPq`), which an older reader strips or never receives, so a box goes
  hybrid only where every hop is new. Rule 5 is kept in that file's one place: a pinned post-quantum key is always
  sealed to, a changed one is a mismatch, a missing one changes nothing; and a receiver refuses a classical box from a
  peer once that peer has sealed a hybrid one to it, the peer's own box being the evidence rather than its key (which
  would cut off a peer that has a key but has not learnt ours yet). Fingerprints are the whole SHA-256 over both keys
  once both sides of a pairing have one, the classical short form when either does not, so the two screens agree.
  Still classical: a value relayed from one computer's keyring to another's, since the relay grant names only the
  target keyring's X25519 key (`sealTo`), until it carries that keyring's hkem/1 key too.
- **The platform's tokens go hybrid one verifier at a time** (2026-12-01). Each signed token (the identity assertion, the
  sandbox pass, the owner ticket, the reachability grant, the adoption ticket) keeps its Ed25519 version and gains an
  hsig/1 one under the next prefix (`pa2`, `sp2`, `ot2`, `ig2`, `at2`;
  [`policy/platform-tokens/hybrid-token.ts`](../../_shared/sandbox-contract/src/policy/platform-tokens/hybrid-token.ts)), the domain per kind taking
  the place of version 1's signed prefix, which a grant and a ticket never had: a version-1 grant renamed `ot1` was
  refused only for lacking an email. A daemon names the kinds it verifies on its announce and the platform mints those
  to it; the edge says on `/health` that it holds the platform's hybrid key, by fingerprint, before the platform mints
  it `ig2`. Rule 5 lives in the daemon's `refusesClassical`: once an announce answer has handed it the platform's hybrid
  key, the classical forms are refused, but a hybrid key from a hosted machine's env alone does not pin, since such a
  machine meets its first assertion before the platform has heard what it verifies. `ig1` is never refused, which
  rule 5 would ask for, because a self-hosted container's grant lives in its env for good and the edge cannot know
  which sandbox it is talking to before the grant says.
- **The sandbox's grants are signed hsig/1 beside Ed25519** (2026-12-01). The sandbox's keyring signing pair gains the
  ML-DSA-87 half of an hsig/1 key whose Ed25519 half is the key it had. It is stored as the whole 64-byte seed beside
  that pair, and published at `GET /keyring/keys` as `signPq`. Each keyring grant and administrator grant keeps its
  Ed25519 `sig` and adds `sigPq` over the same payload (domains `keyring-grant` and `admin-run-grant`). A keyring is
  sent `sigPq` only once its state lists `grantSigs: ["hsig/1"]`, since a grant is strict and an older keyring or
  machine agent would refuse the field. remoted's Windows service ignores a field it does not know, so an
  administrator grant always carries it. Rule 5, both ends: the keyring pins `signPq` like `sealPq` (taken when its
  Ed25519 half is the pinned key, a changed one a mismatch, a missing one changing nothing), and remoted pins it at
  install (`--trust-pq`). After that, a grant without a `sigPq` that verifies is refused. A pin made before keeps
  taking the Ed25519 signature alone. The rule is stated once in `policy/keyring-seal.ts` (its (d)) and kept in
  remoted's `verify_grant`. Sharing the Ed25519 key, rather than a second one, lets a verifier see that the new key
  belongs with the one it pinned. remoted can also tell which trust entry a post-quantum key binds without a mapping
  of its own.
- **A sandbox moves between computers over two hkem/1 agreements** (2026-12-01). `ic sandbox move-out` and `move-in`
  carry a sandbox's env, credentials, at-rest key and backup key in one stream (`ICMOVE2`,
  [`device_move/wire.rs`](../../_hosts/ic/src/sandbox/device_move/wire.rs)). Each side makes an hkem/1 key pair for the
  move, and the daemon hands each the other's public key. The source encapsulates to the target's key, and the target
  back to the source's, both under `context = "intentic-move/v2\0" ‖ pk_target ‖ pk_source ‖ move id`. Each direction's
  AES-256-GCM key is HKDF-SHA256 over both secrets (`info` `intentic-move/v2 source-to-target` or `target-to-source`).
  So the stream stays private while either X25519 or ML-KEM-1024 holds, and only the holders of both private keys can
  read or write it. There is no classical fallback: the classical `ICMOVE1` is gone, and the daemon moves a sandbox only
  between computers whose `ic` both advertise `sandbox-move-pq`, which keeps rule 5 by refusing an old peer outright.
- **Falcon and stateful hash signatures were rejected**: Falcon is a structured lattice too, and XMSS or LMS break
  when a state is reused, as a restored backup would.
- **A backup carries the sandbox's definition, and the recovery kit carries the keys** (2026-12-15,
  [`backup_seal.rs`](../../_hosts/ic/src/sandbox/backup_seal.rs),
  [`backup_kit.rs`](../../_hosts/ic/src/sandbox/backup_kit.rs)). So that a backup on a drive brings a sandbox back as
  itself on a fresh computer, each full snapshot holds its definition (its container's inspect, connect credentials
  included, its plan and channel record) sealed exactly as the at-rest key already is, HKDF-SHA256 over the backup
  password into AES-256-GCM, under its own info string (`intentic-backup-definition-v1`) so neither seal opens as the
  other. Nothing new is trusted: the backup password already reads every file the sandbox holds. What cannot ride in
  the backup is the backup password itself, so `ic sandbox backup-kit` seals every key in `~/.intentic/keys` into one
  `ickit/1` file under a passphrase the person types: Argon2id (64 MiB, t = 3, p = 1, a 16-byte random salt), because a
  typed passphrase needs a memory-hard stretch and PBKDF2 is not one, into AES-256-GCM with a random nonce and the whole
  header (format, parameters, salt, nonce) as additional data. A passphrase under 12 characters is refused, and a kit
  asking for more than four times ic's own parameters is not run. Symmetric throughout: a passphrase has no public key
  to encapsulate to, and AES-256 holds against a quantum adversary as rule 5 asks.
- **A shared link's copy is sealed with `ishare/1`, a symmetric suite** (2026-12-14,
  [`ishare.ts`](../../_shared/sandbox-contract/src/protocol/crypto/ishare.ts)). The copy the platform keeps behind a
  shared link has to open for a recipient who holds no key of their own, a client opening a PDF on a phone, so nothing
  can be encapsulated to them, and `hkem/1` (what `s2s/2` and the keyring's boxes use) has nothing to encrypt to. The
  key is 32 random bytes in the link's fragment (`/s/<id>#<secret>`), which a browser never sends, so the platform
  stores ciphertext it cannot open. Every key is HKDF-SHA256 with the share's id in the salt, so a secret opens only
  its own share, and each blob's key names the blob, so the platform cannot hand one file out as another. A version's
  files are sealed under a random content key that its manifest carries, and only the manifest under the link's
  master, so a new password re-seals the manifest alone over the blobs already stored: what the link opens stays what
  was shared, and the next version draws a new content key. A blob is a
  32-byte header (`ISH1`, the chunk size, a 24-byte salt) and 64 KiB chunks of AES-256-GCM whose nonce is the chunk's
  counter and a last-chunk flag, as age's STREAM is: a viewer opens a range of a large file chunk by chunk, and a
  reordered or truncated blob fails. A password share mixes a scrypt key (N=2^16, r=8, p=1, bound to the id and a salt
  the platform keeps) into the master key, and the platform keeps only the SHA-256 of a check derived from that key,
  which it compares, rate-limited, before handing out any ciphertext. Neither half is enough on its own: a leaked link
  can only guess passwords through the platform's limit, and the platform, holding the check, never holds the link's
  secret. Nothing here is public-key, so rule 1 does not apply and AES-256 is already out of a quantum computer's
  reach. Rejected: reusing the `s2s/2` envelope (it presumes keys at both ends); one key per account or per sandbox
  (revoking or leaking one link would touch the others); signing the manifest with the sandbox's `hsig/1` key (the
  AEAD already stops the platform changing a byte, and a browser has no pinned key to check a signature against, so it
  would prove nothing to the person reading). Sealing a link's key to an invited Intentic account's `hkem/1` key, so
  that such a link carries no key at all, waits for people to have keys: today only sandboxes and keyrings do. The
  limit stays that of any page that decrypts in a browser: the viewer's code comes from the platform's own origin, so
  a platform that served a malicious viewer could read what it decrypts. The one other script that page may run is
  Google's sign-in (its policy names that URL alone), loaded only on an invite link's sign-in wall; a shared page's own
  scripts run in an opaque-origin frame with no way into it.
