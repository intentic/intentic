import { join } from "node:path";
import type { HsigPublicKey } from "@intentic/sandbox-contract/crypto";
import { hybridPublicKeyOf } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { createPlatformKey, type PlatformIdentityKeyOptions, type PlatformKey, type StoredIdentityKey, storedKeyAt } from "./platform-identity-key.js";

// The hsig/1 twin of the platform's identity key (2026-12-01, sandbox-contract policy/platform-tokens/hybrid-token.ts), which verifies
// the version-2 identity assertion and sandbox pass (`pa2`, `sp2`). Held like the Ed25519 one (platform-identity-key.ts):
// a hosted machine's env (PLATFORM_IDENTITY_KEY_PQ), then every announce answer (`identityKeyPq`), kept on /history.
export type PlatformHybridKey = PlatformKey<HsigPublicKey>;

// Base64url text, as the announce and the env carry it. 0644: a public key.
export const fileHybridKey = (historyRoot: string): StoredIdentityKey =>
    // Spelled where it is joined, as every /history path is, so the state table's coverage test sees it built.
    storedKeyAt(join(historyRoot, "platform-identity-key-pq.txt"));

export const createPlatformHybridKey = (initial: string, options: PlatformIdentityKeyOptions = {}): PlatformHybridKey =>
    createPlatformKey(initial, hybridPublicKeyOf, "hybrid identity key", options);

/* NO DOWNGRADE (rule 5 of docs/architecture/cryptography.md), for the platform's tokens. A daemon tells the platform on
 * every announce which version-2 tokens it verifies (`tokens`), and the platform that takes them answers with its hybrid
 * identity key, after which it mints this daemon only the hsig/1 versions of those. From that answer on (kept across
 * restarts in the file above), the classical version of a token this daemon verifies in hybrid form is refused, so an
 * Ed25519 signature alone, forged or not, opens nothing here. A key from the env alone does not do it: a hosted machine
 * meets its first assertion before its first announce, when the platform does not yet know what it verifies.
 *
 * This is the one place it is decided. To go back to taking both versions (a platform rolled back past 2026-12-01, which
 * mints only the classical ones), make it answer false. */
export const refusesClassical = (hybrid: Pick<PlatformHybridKey, "announced">, verifiesHybridForm: boolean): boolean =>
    verifiesHybridForm && hybrid.announced();
