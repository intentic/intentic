import type { S2sContact, S2sGrantsInput } from "@intentic/sandbox-contract/schemas/s2s";
import { ASKER_GRANTS, directingGrants, type PairContactAsk } from "../../../../components/contactPairing";
import { contactAt, typedAddress } from "../../../../models/messages/newContact";

// WHICH OF THE READER'S OTHER SANDBOXES THIS ONE DIRECTS, read off the contacts it holds: a contact there that takes its
// tasks as their own words (a task grant's `control`). Turning one on pairs the reader's own route to it, used for them
// alone; turning it off takes the tasks back from every contact that had them, and leaves the rest of what it may do.

export interface Reach<Sandbox> {
    readonly sandbox: Sandbox;
    /** The reader's own route to it. */
    readonly route: S2sContact | undefined;
    /** The contacts this sandbox directs it by. */
    readonly by: readonly S2sContact[];
}

// The daemon trusts the same ones (links/contact-children.ts `directs`): never what a contact made by message says of itself.
const directs = (contact: S2sContact | undefined): contact is S2sContact =>
    contact?.state === `accepted` && contact.theirGrants?.task?.control === true && contact.origin !== `request` && contact.origin !== `report-bootstrap`;

export const reachOf = <Sandbox extends { readonly daemonUrl: string }>(
    sandboxes: readonly Sandbox[],
    contacts: readonly S2sContact[],
    person: string,
): Reach<Sandbox>[] => {
    const email = person.toLowerCase();
    const theirs = contacts.filter(({ scope }) => scope.kind === `person` && scope.person === email);
    const shared = contacts.filter(({ scope }) => scope.kind === `sandbox`);
    return sandboxes.map((sandbox) => {
        const host = typedAddress(sandbox.daemonUrl);
        const at = (among: readonly S2sContact[]): S2sContact | undefined => (host === undefined ? undefined : contactAt(among, host));
        const route = at(theirs);
        return { sandbox, route, by: [route, at(shared)].filter(directs) };
    });
};

const withoutTasks = ({ task: _task, ...rest }: S2sGrantsInput): S2sGrantsInput => rest;

/** The pairings that make this sandbox direct the other one, or stop it. */
export const reachAsks = ({ sandbox, route, by }: Reach<{ readonly id: string; readonly name: string }>, on: boolean): PairContactAsk[] => {
    const far = { id: sandbox.id, name: sandbox.name };
    if (on) {
        return [{ far, scope: `person`, here: { ...route?.grants, ...ASKER_GRANTS }, there: directingGrants(route?.theirGrants) }];
    }
    return by.map((contact) => ({ far, scope: contact.scope.kind, here: contact.grants, there: withoutTasks(contact.theirGrants ?? {}) }));
};
