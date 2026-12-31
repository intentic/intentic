import type { S2sContact, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { type MemberTier, MemberTierSchema, tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { contactAt, typedAddress } from "../contacts/newContact";

// Where "Send to…" can take a file (sendToAsk.ts), in the order the panel lists it: what the person used last leads.

export type SendPlace =
    | { readonly kind: `here` }
    | { readonly kind: `sandbox`; readonly id: string; readonly name: string }
    | { readonly kind: `contact`; readonly id: string; readonly name: string };

export const samePlace = (left: SendPlace, right: SendPlace): boolean =>
    left.kind === right.kind && (left.kind === `here` ? `` : left.id) === (right.kind === `here` ? `` : right.id);

const mayWrite = (tier: string): boolean => {
    const known = MemberTierSchema.safeParse(tier);
    return known.success && tierAtLeast(known.data satisfies MemberTier, `writer`);
};

interface SandboxRow {
    readonly id: string;
    readonly tier: string;
    readonly daemonUrl: string | null;
    readonly lastSeenAt: string | null;
}

/** The person's other sandboxes that take a file: with an address, and where they may write. */
export const sandboxesToSendTo = <Row extends SandboxRow>(
    rows: readonly Row[],
    here: string | undefined,
    recent: readonly string[],
): (Row & { readonly daemonUrl: string })[] => {
    const rank = (id: string): number => {
        const at = recent.indexOf(id);
        return at === -1 ? recent.length : at;
    };
    return rows
        .filter(
            (row): row is Row & { readonly daemonUrl: string } =>
                row.id !== here && row.daemonUrl !== null && row.daemonUrl !== `` && mayWrite(row.tier),
        )
        .toSorted((a, b) => rank(a.id) - rank(b.id) || (b.lastSeenAt ?? ``).localeCompare(a.lastSeenAt ?? ``));
};

/**
 * The contacts a message can go to now, the last spoken with first. One that is a sandbox of the person's own is left to
 * the list above it, where the file lands in its Downloads instead.
 */
export const contactsToSendTo = (
    contacts: readonly S2sContact[],
    threads: readonly S2sThreadSummary[],
    own: readonly { readonly daemonUrl: string }[],
): S2sContact[] => {
    const mine = new Set(
        own.map(({ daemonUrl }) => typedAddress(daemonUrl)).map((host) => (host === undefined ? undefined : contactAt(contacts, host)?.id)),
    );
    const spoken = (contact: S2sContact): number =>
        Math.max(contact.createdAt, ...threads.filter((thread) => thread.contact === contact.id).map((thread) => thread.last.at));
    return contacts
        .filter((contact) => contact.state === `accepted` && !mine.has(contact.id))
        .toSorted((a, b) => spoken(b) - spoken(a) || a.name.localeCompare(b.name));
};

/** Those whose name holds what was typed. */
export const named = <Row extends { readonly name: string }>(rows: readonly Row[], typed: string): readonly Row[] => {
    const wanted = typed.trim().toLowerCase();
    return wanted === `` ? rows : rows.filter(({ name }) => name.toLowerCase().includes(wanted));
};
