import { S2sAddressSchema, type S2sContact } from "@intentic/sandbox-contract/schemas/s2s";

// THE ADD CONTACT PANE'S ONE FIELD (features/messages/contacts/AddContact.vue): what the reader types there either finds
// one of their own sandboxes, which pairs at once, or is the address of someone else's, which gets a request. These read
// the field both ways and say which of the reader's sandboxes, or which address, is a contact already.

/**
 * The address a person typed, in the one spelling the daemon files a contact under: lowercase, no scheme, no path, a port
 * kept. The protocol's own `normalizeAddress` (sandbox-contract `s2s/address.ts`) says the same, and is not imported here
 * for the signing code that comes with it. Undefined while the words are no address, a sandbox's name being typed say: a
 * host has a dot in it.
 */
export const typedAddress = (raw: string): string | undefined => {
    const text = raw.trim().replace(/^https?:\/\//iu, ``).split(`/`)[0] ?? ``;
    if (text === `` || text.includes(`@`) || /\s/u.test(text)) {
        return undefined;
    }
    let host: string;
    try {
        const url = new URL(`https://${text}`);
        host = `${url.hostname.replace(/\.$/u, ``)}${url.port === `` ? `` : `:${url.port}`}`;
    } catch {
        // allow(silent-catch): the URL parser refusing it is the answer: it is no host.
        return undefined;
    }
    return S2sAddressSchema.safeParse(host).success ? host : undefined;
};

/** The contact filed under this address, by the address it was added at, its current host or a domain it published. */
export const contactAt = (contacts: readonly S2sContact[], address: string): S2sContact | undefined =>
    contacts.find((contact) => contact.address === address || contact.host === address || contact.domains.includes(address));

export interface OwnSandboxRow<Sandbox> {
    readonly sandbox: Sandbox;
    /** The contact it already is here, in whatever state; undefined while it is none. */
    readonly contact: S2sContact | undefined;
}

/** The reader's own sandboxes that are no contact yet, in any state, the last heard from first: the ones there is a press for. */
export const ownToMeet = <Sandbox extends { readonly daemonUrl: string; readonly lastSeenAt: string | null }>(
    sandboxes: readonly Sandbox[],
    contacts: readonly S2sContact[],
): Sandbox[] =>
    sandboxes
        .filter((sandbox) => {
            const host = typedAddress(sandbox.daemonUrl);
            return host === undefined || contactAt(contacts, host) === undefined;
        })
        .toSorted((a, b) => (b.lastSeenAt ?? ``).localeCompare(a.lastSeenAt ?? ``));

/**
 * The reader's own sandboxes as the pane lists them, those that are no contact yet first (the ones a press is for), then
 * those that already are, each half in the order it came. Kept by the field: a name it contains, or an address it is at.
 */
export const ownSandboxRows = <Sandbox extends { readonly name: string; readonly daemonUrl: string }>(
    sandboxes: readonly Sandbox[],
    contacts: readonly S2sContact[],
    query: string,
): OwnSandboxRow<Sandbox>[] => {
    const wanted = query.trim().toLowerCase();
    const address = typedAddress(query);
    const rows = sandboxes.map((sandbox) => {
        const host = typedAddress(sandbox.daemonUrl);
        return { sandbox, host, contact: host === undefined ? undefined : contactAt(contacts, host) };
    });
    const kept = rows.filter(
        ({ sandbox, host }) => wanted === `` || sandbox.name.toLowerCase().includes(wanted) || (host !== undefined && (host === address || host.includes(wanted))),
    );
    return [...kept.filter((row) => row.contact === undefined), ...kept.filter((row) => row.contact !== undefined)].map(({ sandbox, contact }) => ({ sandbox, contact }));
};
