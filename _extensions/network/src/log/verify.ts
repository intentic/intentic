import { verifyExtensionPayload, verifyIdentity, verifyPasskeyCosign } from "@intentic/sandbox-contract/s2s";
import type { S2sAnySigningKeys, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { type Checkpoint, type CheckpointFacts, originOf, parseCheckpointBody } from "./checkpoint.js";
import { CHECKPOINT_PURPOSE, digestOf, ENTRY_PURPOSE, entryLeaf, EXTENSION_ID, type ServedEntry } from "./entry.js";
import type { Hash } from "@intentic/network-protocol";

/* WHAT A READER CAN CHECK WITHOUT TRUSTING WHOEVER SERVED IT: given a sandbox's identity document (fetched and pinned
   by the reader), that the sandbox signed a checkpoint, that an entry is signed by it and sits where it says, and that a
   passkey co-signature on an entry is a real assertion over that entry's own digest. Whether the entries hash to the
   checkpoint's root is the reader's to rebuild (peers/sync.ts). Pure: the caller fetched everything. It does not say the content is true, nor that the sandbox published nothing else to
   someone else; witnesses (a later stage) answer the second. */

export type Verdict<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
const fail = <T>(reason: string): Verdict<T> => ({ ok: false, reason });

// The signing keys for a fingerprint the document vouches for: its own, or the key set its `prev` names, which after the
// move onto s2s/2 is the s2s/1 one every entry signed before it was signed with.
export const keysFor = (identity: SandboxIdentity, fingerprint: string): S2sAnySigningKeys | undefined => {
    if (fingerprint === identity.fingerprint) {
        return identity.keys;
    }
    return identity.prev?.by === `key` && identity.prev.fingerprint === fingerprint ? identity.prev.keys : undefined;
};

// The origins a sandbox's log may name: its host's, and each own domain's.
const originsOf = (identity: SandboxIdentity): readonly string[] => [identity.host, ...identity.domains].map((host) => originOf(host));

export const verifyCheckpoint = (identity: SandboxIdentity, checkpoint: Checkpoint): Verdict<CheckpointFacts> => {
    const document = verifyIdentity(identity);
    if (!document.ok) {
        return fail(`the identity document does not verify: ${document.reason}`);
    }
    const keys = keysFor(identity, checkpoint.fingerprint);
    if (keys === undefined) {
        return fail(`the checkpoint is signed by a key the identity document does not vouch for`);
    }
    if (!verifyExtensionPayload(EXTENSION_ID, CHECKPOINT_PURPOSE, { body: checkpoint.body }, checkpoint.sig, keys)) {
        return fail(`the checkpoint's signature does not verify`);
    }
    const facts = parseCheckpointBody(checkpoint.body);
    if (facts === undefined) {
        return fail(`the checkpoint's body is not a tlog checkpoint`);
    }
    return originsOf(identity).includes(facts.origin) ? { ok: true, value: facts } : fail(`the checkpoint names another log (${facts.origin})`);
};

interface EntryCheck {
    readonly leaf: Hash;
    // Whether a passkey co-signature rides on it and verifies over its digest for this sandbox.
    readonly cosigned: boolean;
}

export const verifyEntry = async (identity: SandboxIdentity, served: ServedEntry): Promise<Verdict<EntryCheck>> => {
    if (!(`signed` in served)) {
        return { ok: true, value: { leaf: new Uint8Array(Buffer.from(served.leaf, `hex`)), cosigned: false } };
    }
    const { entry, sig, fingerprint } = served.signed;
    const keys = keysFor(identity, fingerprint);
    if (keys === undefined || !verifyExtensionPayload(EXTENSION_ID, ENTRY_PURPOSE, entry, sig, keys)) {
        return fail(`entry ${served.seq}'s signature does not verify`);
    }
    if (entry.seq !== served.seq) {
        return fail(`entry ${served.seq} says it is entry ${entry.seq}`);
    }
    const digest = digestOf(entry);
    if (digest === undefined) {
        return fail(`entry ${served.seq} is neither a record nor a tombstone`);
    }
    if (entry.cosign !== undefined) {
        const cosign = await verifyPasskeyCosign(entry.cosign, { sandbox: identity.sandbox, digest });
        if (!cosign.ok) {
            return fail(`entry ${served.seq}'s passkey co-signature does not verify: ${cosign.reason}`);
        }
    }
    return { ok: true, value: { leaf: entryLeaf(served.signed), cosigned: entry.cosign !== undefined } };
};
