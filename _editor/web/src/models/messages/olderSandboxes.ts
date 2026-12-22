import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { InboundLinkSummary, InboundLinkTermsUpdate, LinkTerms } from "@intentic/sandbox-contract/schemas/links";
import type { S2sGrants, S2sGrantsUpdate } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";

// compat(daemon<1.437.0): the whole file; every sandbox is a contact then.
// OLDER SANDBOXES, listed with the contacts on the Messages page (docs/architecture/links.md, "Older sandboxes"): a
// sandbox on a build from before contacts is still reached by a link, both ways. A link card here hands it tasks; a link
// minted here lets it hand this sandbox tasks. Neither carries messages, and either retires by itself once both sides
// take contacts, when the far side becomes a contact. Each is one entry, keyed so the page's address tells the two apart
// from each other and from a contact's id.

export type OlderState = `online` | `revoked` | `quiet`;

/** A link card here: this sandbox hands that one tasks. */
export interface OlderCard {
    readonly kind: `card`;
    readonly key: string;
    readonly id: string;
    readonly name: string;
    readonly state: OlderState;
    readonly detail: string | undefined;
}

/** A link minted here: that sandbox hands this one tasks, under the terms written on it here. */
export interface OlderLink {
    readonly kind: `link`;
    readonly key: string;
    readonly id: string;
    readonly name: string;
    readonly link: InboundLinkSummary;
}

export type OlderSandbox = OlderCard | OlderLink;

const CARD = `card:`;
const LINK = `link:`;
/** The Messages page's address for a link card or a link minted here: a contact's id never holds a colon. */
export const olderKey = (kind: OlderSandbox[`kind`], id: string): string => `${kind === `card` ? CARD : LINK}${id}`;
export const isOlderKey = (key: string): boolean => key.startsWith(CARD) || key.startsWith(LINK);

// The card echoes the far sandbox's name as config (link.handler.ts echo); a card that never learned one is named by its id.
const NameSchema = z.string().min(1);
const nameOf = (capability: CapabilitySummary): string => {
    const name = NameSchema.safeParse(capability.config[`name`]);
    return name.success ? name.data : capability.id;
};

// Read off the card's last status: answering, revoked over there (the card's `token` code), or not answering, which a
// sandbox that is off reads as and which is no broken link.
const cardOf = (capability: CapabilitySummary): OlderCard => {
    const { state, code, detail } = capability.status;
    return {
        kind: `card`,
        key: olderKey(`card`, capability.id),
        id: capability.id,
        name: nameOf(capability),
        state: state === `active` ? `online` : code === `token` ? `revoked` : `quiet`,
        detail,
    };
};

/** The link cards and the links into this sandbox not yet upgraded to a contact, by name. */
export const olderSandboxes = (capabilities: readonly CapabilitySummary[], links: readonly InboundLinkSummary[]): readonly OlderSandbox[] =>
    [
        ...capabilities.filter((capability) => capability.kind === `link`).map(cardOf),
        ...links
            .filter((link) => link.upgraded === undefined)
            .map((link): OlderLink => ({ kind: `link`, key: olderKey(`link`, link.id), id: link.id, name: link.label, link })),
    ].sort((left, right) => left.name.localeCompare(right.name));

/** Tasks waiting for a person's yes on it: what the Messages tab counts. */
export const olderWaiting = (older: OlderSandbox): number => (older.kind === `link` ? older.link.requests.length : 0);

// A link's terms as the grants a contact holds, so one editor draws both: a link carries no messages, reports or wake,
// and its task terms are the task grant's.
export const grantsOfTerms = (terms: LinkTerms): S2sGrants => {
    const grants: S2sGrants = { message: false, report: false, records: terms.records, operate: terms.operate, wake: false };
    if (terms.tasks) {
        grants.task = { approve: terms.approve, turnsPerHour: terms.turnsPerHour };
        if (terms.actsAs !== undefined) {
            grants.task.actsAs = terms.actsAs;
        }
        if (terms.runAs !== undefined) {
            grants.task.runAs = terms.runAs;
        }
    }
    return grants;
};

// One grant changed in that editor, as the link's terms it writes. A task grant replaces the task terms whole, so a role
// or service it no longer names is taken off (null), as a contact's would be.
export const termsUpdateOf = (change: S2sGrantsUpdate): InboundLinkTermsUpdate => {
    const update: InboundLinkTermsUpdate = {};
    if (change.task === null) {
        update.tasks = false;
    } else if (change.task !== undefined) {
        const { actsAs, runAs, approve, turnsPerHour } = change.task;
        Object.assign(update, { tasks: true, actsAs: actsAs ?? null, runAs: runAs ?? null, approve, turnsPerHour });
    }
    if (change.records !== undefined) {
        update.records = change.records;
    }
    if (change.operate !== undefined) {
        update.operate = change.operate;
    }
    return update;
};
