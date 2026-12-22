import type { IdentityPayload, IdentityReach } from "@intentic/extension-api";
import { extensionSignDomain, generateKeySet, generateRecoveryKey, signExtensionPayload, signIdentity, vouchFor } from "@intentic/sandbox-contract/s2s";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { EXTENSION_ID } from "../log/entry.js";

// A sandbox's identity for tests: a real hybrid key set and the document it signed, signing as `api.identity` would for
// this extension, so what a test publishes verifies with the same pure functions a far reader uses. `rotate` moves it to
// a new key set the old one vouches for (`prev`), as the daemon's own rotation does. With `recovery`, its document
// publishes a recovery key's fingerprint, and `recover` moves it to a new key set that recovery key vouches for, as the
// daemon's recovery does (an hsig-root/1 signature: seconds of work).
export const testIdentity = (
    host = `sandbox-a.sbx.test`,
    sandbox = `a`,
    options: { readonly recovery?: boolean } = {},
): IdentityReach & { readonly current: () => SandboxIdentity; readonly rotate: () => void; readonly recover: () => void } => {
    const recovery = options.recovery === true ? generateRecoveryKey() : undefined;
    const facts = { sandbox, name: `Sandbox ${sandbox}`, host, domains: [], recovery: recovery?.fingerprint, issuedAt: Date.parse(`2026-11-28T00:00:00Z`) };
    let keySet = generateKeySet();
    let document: SandboxIdentity = signIdentity(facts, keySet);
    return {
        current: () => document,
        document: async () => document,
        sign: async (purpose: string, payload: IdentityPayload) => ({
            domain: extensionSignDomain(EXTENSION_ID, purpose),
            sig: signExtensionPayload(EXTENSION_ID, purpose, payload, keySet),
            fingerprint: document.fingerprint,
            document,
        }),
        rotate: () => {
            const next = generateKeySet();
            document = signIdentity({ ...facts, issuedAt: facts.issuedAt + 1000 }, next, vouchFor(sandbox, next, { by: `key`, keySet }, Date.parse(`2026-12-01T00:00:00Z`)));
            keySet = next;
        },
        recover: () => {
            if (recovery === undefined) {
                throw new Error(`this test identity was made without a recovery key`);
            }
            const next = generateKeySet();
            document = signIdentity({ ...facts, issuedAt: facts.issuedAt + 2000 }, next, vouchFor(sandbox, next, { by: `recovery`, recovery }, Date.parse(`2026-12-02T00:00:00Z`)));
            keySet = next;
        },
    };
};
