import { classifyIdentityChange } from "@intentic/sandbox-contract/s2s";
import type { SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import { type ContactsCore, keyChangesOf, rotatedDocumentProblem } from "./contacts.js";
import type { ContactRow } from "./contacts-store.js";

// A CONTACT PINNED UNDER S2S/1 (docs/architecture/messages.md, "Identity"; 2026-12-01): this sandbox seals and signs only
// under s2s/2, so before anything goes to a contact whose pinned document is still an s2s/1 one, the document its address
// serves now is fetched and weighed by the rotation table. A sandbox that moved onto s2s/2 serves one whose `prev` its old
// key signed, which is pinned in place of the old one as any rotation is, with its notice; one still on s2s/1 is refused
// in words naming the update it needs, and what waits for it waits (the outbox's hold) until it has one. Without this, two
// contacts that both moved would each hold the other's old document and neither could tell the other of its new key.

export type SealableContact = { readonly ok: true; readonly row: ContactRow & { readonly document: SandboxIdentityV2 } } | { readonly ok: false; readonly reason: string };

const sealable = (row: ContactRow): SealableContact | undefined => {
    const { document } = row;
    return document.v === 2 ? { ok: true, row: { ...row, document } } : undefined;
};

/** The contact as this sandbox may seal to it: as pinned when that is s2s/2, else moved onto the s2s/2 document it now serves, or why not. */
export const sealableContactOf =
    (core: ContactsCore) =>
    async (row: ContactRow): Promise<SealableContact> => {
        const ready = sealable(row);
        if (ready !== undefined) {
            return ready;
        }
        const resolved = await core.deps.resolve(row.address);
        if (!resolved.ok) {
            return {
                ok: false,
                reason: resolved.code === "too_old" ? resolved.message : `${row.address} was pinned under s2s/1, and its identity could not be fetched again to see whether it moved on: ${resolved.message}`,
            };
        }
        const change = classifyIdentityChange({
            pinned: { address: row.address, fingerprint: row.document.fingerprint, recovery: row.document.recovery },
            next: resolved.document,
            address: row.address,
            txt: resolved.txt,
        });
        if (change.kind === "key-changed") {
            await keyChangesOf(core).hold(row, resolved.document);
            return { ok: false, reason: "its key changed with no proof: trust the new one on the Messages tab first" };
        }
        const followed = change.kind === "rotated" || change.kind === "recovered" || change.kind === "rekeyed-by-domain";
        if (!followed || rotatedDocumentProblem(row, resolved.document) !== undefined) {
            return { ok: false, reason: `${row.address} now serves an identity this sandbox cannot follow from the s2s/1 key it pinned (${change.kind})` };
        }
        return sealable(await keyChangesOf(core).adopt(row, resolved.document, change.kind)) ?? { ok: false, reason: `${row.address} still serves an s2s/1 identity` };
    };
