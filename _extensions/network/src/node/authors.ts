import { type CheckpointVerifier, SIGNING } from "@intentic/network-protocol";
import { classifyIdentityChange, verifyExtensionPayload } from "@intentic/sandbox-contract/s2s";
import { type SandboxIdentity, S2sSignatureSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { keysFor } from "../log/verify.js";
import type { NodeNet } from "./node-net.js";
import type { NodeStore, PinnedAuthor } from "./node-store.js";

/* WHO AN AUTHOR IS: its address resolved the s2s way and its identity pinned on first contact, as peers/sync.ts pins a
   followed sandbox. A later key change continues only through the contract's rotation table (a rotation or a recovery
   its old key vouched for); anything else holds the author, and nothing it sends is indexed until a person looks. A
   checkpoint of its log verifies against the keys that pinned identity vouches for (log/verify.ts `keysFor`), as an
   s2s/2 extension payload of `intentic.network` for `log.checkpoint`. */

export type PinOutcome = { readonly ok: true; readonly author: Pick<PinnedAuthor, `address` | `host` | `document`> } | { readonly ok: false; readonly status: 400 | 409 | 502; readonly reason: string };

const refuse = (status: 400 | 409 | 502, reason: string): PinOutcome => ({ ok: false, status, reason });

// The author's identity to verify with: as pinned, carried through a rotation it vouched for, or (first contact) as
// resolved now. `persist` writes the pin at once; left false, the caller pins it only once it keeps something it verified
// with it (intake.ts), so a refused notify leaves no trace. A key change with no vouch is held either way.
export const pinAuthor = async (net: NodeNet, store: NodeStore, address: string, now: number, persist = true): Promise<PinOutcome> => {
    const resolved = await net.resolve(address);
    if (!resolved.ok) {
        return refuse(502, resolved.message);
    }
    if (resolved.address !== address) {
        return refuse(400, `${address} resolves as ${resolved.address}: notify under that address`);
    }
    const pinned = store.author(address);
    if (pinned?.state === `held`) {
        return refuse(409, `this node holds ${address}: ${pinned.problem ?? `its identity changed`}`);
    }
    if (pinned !== undefined) {
        const change = classifyIdentityChange({
            pinned: { address: pinned.address, fingerprint: pinned.document.fingerprint, recovery: pinned.document.recovery },
            next: resolved.document,
            address: resolved.address,
            txt: resolved.txt,
        });
        if (change.kind === `key-changed` || change.kind === `unrelated` || change.kind === `invalid`) {
            const problem = `its key changed with no proof the old key vouched for (${change.kind})`;
            store.holdAuthor(address, problem);
            return refuse(409, `this node holds ${address}: ${problem}`);
        }
    }
    if (persist) {
        store.pin(address, resolved.host, resolved.document, now);
    }
    return { ok: true, author: { address, host: resolved.host, document: resolved.document } };
};

// Whether the author whose identity is `document` signed a checkpoint.
export const verifierFor =
    (document: SandboxIdentity): CheckpointVerifier =>
    (checkpoint) => {
        const keys = keysFor(document, checkpoint.fingerprint);
        const sig = S2sSignatureSchema.safeParse(checkpoint.sig);
        return keys !== undefined && sig.success && verifyExtensionPayload(SIGNING.extension, SIGNING.purpose, { body: checkpoint.body }, sig.data, keys);
    };
