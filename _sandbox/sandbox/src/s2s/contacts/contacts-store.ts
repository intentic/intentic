import {
    S2S_NOTE_MAX,
    S2sAddressSchema,
    S2sContactAboutSchema,
    S2sContactNoticeSchema,
    S2sContactOriginSchema,
    S2sContactScopeSchema,
    type S2sContactScope,
    S2sContactStateSchema,
    S2sGrantsSchema,
    S2sRecoveryFingerprintSchema,
    S2sRefSchema,
    type SandboxIdentity,
    SandboxIdentitySchema,
} from "@intentic/sandbox-contract/schemas/s2s";
import { type IdentityContinuity, identityContinuity, normalizeAddress, type PinnedIdentity } from "@intentic/sandbox-contract/s2s";
import { sandboxHostname } from "@intentic/sandbox-contract/ids/hostnames";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

// THE CONTACTS: every other sandbox this one knows, each pinned to the key
// its last verified document showed. That key is which sandbox a contact is (2026-12-22): its address is only where it was
// last found, and follows it to another host or domain (contact-whereabouts.ts). A row keeps that whole document (the pinned key, its recovery fingerprint, its host
// and domains), the scope, the state, what this sandbox grants it and what it said it grants back, notices, and how it
// was made. Wake secrets are not here: they live in the auth root (s2s-secrets.ts). On the history volume, out of every
// turn's reach: an agent that could edit a row could pin a key of its choosing.

const ContactRowSchema = z.object({
    id: S2sRefSchema,
    address: S2sAddressSchema.describe("Where its key was last confirmed: its host or an own domain, normalized. Never which contact it is."),
    // A name of this sandbox's own for it, a person's; absent, its document's.
    name: z.string().max(120).optional(),
    // The last document that verified and was trusted: its fingerprint is the pinned key.
    document: SandboxIdentitySchema,
    // The recovery key pinned for it, where its document names another now under the same key: only a new key the pinned
    // ones vouched for changes the recovery key that may vouch for the one after.
    recovery: S2sRecoveryFingerprintSchema.optional(),
    // The host of this sandbox's own that this contact was last told of: another one since is announced to it.
    toldHost: S2sAddressSchema.optional(),
    // What it told us, and what we last sent it, respectively. Either side can direct the other.
    about: S2sContactAboutSchema.optional(),
    toldAbout: S2sContactAboutSchema.optional(),
    scope: S2sContactScopeSchema,
    state: S2sContactStateSchema,
    grants: S2sGrantsSchema,
    theirGrants: S2sGrantsSchema.optional(),
    notices: z.array(S2sContactNoticeSchema),
    origin: S2sContactOriginSchema,
    // What its request said, while one waits on a person here.
    note: z.string().max(S2S_NOTE_MAX).optional(),
    // A key-changed contact's new document, which Trust new key pins.
    pending: SandboxIdentitySchema.optional(),
    // The state it had when its key changed with no proof, which Trust new key gives back (a request still waits).
    heldFrom: S2sContactStateSchema.exclude(["key-changed", "blocked"]).optional(),
    // The sandbox id a party other than the contact vouched for (vouchedSandboxOf): what reports and drops route by.
    vouchedSandbox: z.string().min(1).max(100).optional(),
    // This sandbox's inbound wake secret was handed to it at some point: replaced when it leaves (contacts.ts rewake).
    wakeHeld: z.boolean().optional(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
    lastSeenAt: z.number().int().optional(),
});
export type ContactRow = z.infer<typeof ContactRowSchema>;

export const s2sContactsDocument = defineDocument({
    root: "history",
    path: "s2s/contacts.json",
    // Keys this sandbox pinned and the grants its owner gave: trust decisions, made again by the target's own owner, whose
    // sandbox has a key of its own that these contacts never saw.
    portability: "identity",
    note: "Add your contacts again from the Contacts tab: the new sandbox has a key of its own.",
    schema: z.object({ contacts: z.array(ContactRowSchema) }),
});

const sameEmail = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

// Whether two scopes are the same: the sandbox, or the same person.
export const sameScope = (left: S2sContactScope, right: S2sContactScope): boolean =>
    left.kind === "sandbox" ? right.kind === "sandbox" : right.kind === "person" && sameEmail(left.person, right.person);

// The scope an envelope's `as` names: a person's route, or the sandbox itself.
export const scopeOfAs = (as: string | undefined): S2sContactScope => (as === undefined ? { kind: "sandbox" } : { kind: "person", person: as.toLowerCase() });

/** The row without the fields named: a request's note once answered, a key no longer waiting. */
export const cleared = (row: ContactRow, keys: readonly ("note" | "pending" | "heldFrom" | "about" | "toldAbout" | "theirGrants")[]): ContactRow => {
    const copy = { ...row };
    for (const key of keys) {
        delete copy[key];
    }
    return copy;
};

/** What a contact is pinned to: its key, and the recovery key that may vouch for its next one. */
export const pinnedOf = (row: Pick<ContactRow, "document" | "recovery">): PinnedIdentity => ({
    fingerprint: row.document.fingerprint,
    recovery: row.recovery ?? row.document.recovery,
});

/** How a document follows from the key a contact is pinned to, or undefined when it is, as far as anything proves, another sandbox's. */
export const continuityOf = (row: Pick<ContactRow, "document" | "recovery">, document: Pick<SandboxIdentity, "fingerprint" | "prev">): IdentityContinuity | undefined =>
    identityContinuity(pinnedOf(row), document);

/** Whether a contact was last found at an address: the one it is filed with, or its pinned document's host or a domain of it. */
export const foundAt = (row: Pick<ContactRow, "address" | "document">, address: string): boolean =>
    row.address === address || normalizeAddress(row.document.host) === address || row.document.domains.includes(address);

// What a notice says a contact was before: an address it moved from, or a key it had.
const WAS: ReadonlySet<string> = new Set(["moved", "rotated", "recovered"]);

/**
 * Every name a contact may have been written down by here besides the address it is at: its id, its key and the ones before
 * it, its host, and the addresses it moved from, but for one where another contact (of `rows`, everyone's) is found now.
 * Only what was confirmed for it: a domain its document merely lists is its own word, and could be another's name.
 */
export const namesOf = (row: ContactRow, rows: readonly ContactRow[]): string[] => {
    const others = rows.filter((other) => other.document.fingerprint !== row.document.fingerprint);
    const before = row.notices.flatMap((notice) => (WAS.has(notice.kind) && notice.from !== undefined ? [notice.from] : []));
    const names = new Set([row.id, row.document.fingerprint, row.document.host, ...before]);
    names.delete(row.address);
    return [...names].filter((name) => !others.some((other) => other.address === name || other.document.host === name));
};

const STANDING = { accepted: 0, "key-changed": 1, "pending-in": 2, "pending-out": 3, blocked: 4 } as const satisfies Record<ContactRow["state"], number>;

/**
 * The one of several rows for the same key that speaks for it, where a sandbox was once filed twice, under its host and
 * under a domain: the one furthest along, then the one at the address it speaks from, then the oldest.
 */
export const foremost = (rows: readonly ContactRow[], address?: string): ContactRow | undefined =>
    [...rows].sort(
        (left, right) => STANDING[left.state] - STANDING[right.state] || Number(right.address === address) - Number(left.address === address) || left.createdAt - right.createdAt,
    )[0];

/** The contact a document belongs to in a scope: the one pinned to its key, or to a key that vouched for it, wherever either was found. */
export const contactOf = (rows: readonly ContactRow[], document: Pick<SandboxIdentity, "fingerprint" | "prev">, scope: S2sContactScope): ContactRow | undefined =>
    foremost(rows.filter((row) => sameScope(row.scope, scope) && continuityOf(row, document) !== undefined));

export interface ContactsStore {
    readonly list: () => Promise<readonly ContactRow[]>;
    readonly get: (id: string) => Promise<ContactRow | undefined>;
    // The contact last found at an address, in a scope: for an address a person typed, never for who sent something.
    readonly find: (address: string, scope: S2sContactScope) => Promise<ContactRow | undefined>;
    // Writes the row whole, adding it when its id is new.
    readonly put: (row: ContactRow) => Promise<ContactRow>;
    // Changes one row under the file's lock; undefined when the change answers undefined or there is no such row.
    readonly change: (id: string, change: (row: ContactRow) => ContactRow | undefined) => Promise<ContactRow | undefined>;
    // Read by nobody from the call on, before the disk has it; a removal that could not be written gives the row back.
    readonly remove: (id: string) => Promise<ContactRow | undefined>;
}

export const fileContactsStore = (path: string): ContactsStore => {
    const file = openDocument(s2sContactsDocument, path, { fallback: () => ({ contacts: [] }), onUnreadable: "refuse" });
    // Those being removed. The write is flushed to the disk, which on a busy one took 22 s (2026-12-31), and a contact
    // somebody removed may not go on calling in meanwhile.
    const leaving = new Set<string>();
    const list = async (): Promise<readonly ContactRow[]> => {
        const { contacts } = await file.read();
        return leaving.size === 0 ? contacts : contacts.filter((row) => !leaving.has(row.id));
    };
    return {
        list,
        get: async (id) => (await list()).find((row) => row.id === id),
        find: async (address, scope) => (await list()).find((row) => row.address === address && sameScope(row.scope, scope)),
        put: async (row) => {
            await file.update((current) => ({ contacts: [...current.contacts.filter((held) => held.id !== row.id), row] }));
            return row;
        },
        change: async (id, change) => {
            let changed: ContactRow | undefined;
            await file.update((current) => {
                const row = current.contacts.find((held) => held.id === id);
                changed = row === undefined ? undefined : change(row);
                return changed === undefined ? current : { contacts: current.contacts.map((held) => (held.id === id && changed !== undefined ? changed : held)) };
            });
            return changed;
        },
        remove: async (id) => {
            let removed: ContactRow | undefined;
            leaving.add(id);
            try {
                await file.update((current) => {
                    removed = current.contacts.find((held) => held.id === id);
                    return removed === undefined ? current : { contacts: current.contacts.filter((held) => held.id !== id) };
                });
            } finally {
                leaving.delete(id);
            }
            return removed;
        },
    };
};

/**
 * The sandbox id a party other than the contact vouched for, or undefined when only the contact itself says which sandbox
 * it is (its document's `sandbox`, `name` and `theirGrants` are its own word). Recorded on the row (`vouchedSandbox`) by the
 * platform's pass (a first report's introduction), the person's own editor pairing (both documents read over their own
 * sessions), or, until 2026-12-22, a link or route pairing from before contacts turned into one; or read off the platform's
 * zone, when the address the contact's key was confirmed at is `sandbox-<id>.<zone>` and its document names that
 * very id, since only the platform answers there. A contact whose document names another sandbox id than it did loses the
 * recorded one with the document that named it (contact-whereabouts.ts).
 */
export const vouchedSandboxOf = (row: Pick<ContactRow, "vouchedSandbox" | "address" | "document">, zone: string | undefined): string | undefined => {
    if (row.vouchedSandbox !== undefined) {
        return row.vouchedSandbox;
    }
    return zone !== undefined && zone !== "" && row.address === sandboxHostname(row.document.sandbox, zone) ? row.document.sandbox : undefined;
};
