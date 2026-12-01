// THE RELEASE'S POST-QUANTUM KEY (docs/architecture/cryptography.md, rule 3): an hsig-root/1 public key (Ed25519 and
// SLH-DSA-SHA2-256s), which signs every release's SHA256SUMS a second time, as SHA256SUMS.slh.sig, beside the minisign
// signature release-verify.ts already requires. Written by _tools/scripts/release/release-pq-keygen.mjs together with
// _editor/desktop-app/src-tauri/release-pq-key.json, which a test holds equal to it; the seed it was made from is the
// RELEASE_PQ_SIGNING_SEED secret of the release workflow and nowhere else.
//
// Both are null until the owner makes the key (the runbook in _tools/scripts/README.md). With no key nothing is fetched
// or checked, so every release verifies exactly as it did before. This module imports nothing, so the release scripts
// read it as it is.

/** The release's hsig-root/1 public key, 96 bytes in base64url (Ed25519's 32, then SLH-DSA's 64); null until made. */
export const RELEASE_PQ_PUBLIC_KEY: string | null = null;

/**
 * The first release whose SHA256SUMS.slh.sig is required, set to the next release when the key is committed. Before it
 * (and while it is null) a present signature is still checked against the key and a missing one is let through.
 */
export const PQ_SIGNED_SUMS_FROM: string | null = null;
