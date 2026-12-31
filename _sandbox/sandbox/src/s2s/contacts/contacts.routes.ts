import { contactsContract } from "@intentic/sandbox-contract/contracts/contacts.contract";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { type ContactTasks, createContactTaskRoutes } from "../../links/contacts/contact-tasks.routes.js";
import { type AskerDeps, askerOf, mayUse, NOBODY_LISTS, refusesNobody, type S2sAsker } from "../askers.js";
import { refusedWith, unlessRefused } from "../../http/refusal.js";
import { pairIn, pairOut } from "./contact-pairing.js";
import { acceptContact, addContact, blockContact, changeContact, type ContactRefusal, removeContact, trustKey } from "./contacts.js";
import type { ContactRow } from "./contacts-store.js";

// The contacts (contracts/contacts.contract.ts, schemas/s2s.ts): the list, the handshake's first half, a contact's name and
// grants, removing, accepting, blocking and trusting a new key, both halves of an editor pairing, and the tasks contacts
// handed this sandbox (links/contacts/contact-tasks.routes.ts). Who reaches each is its declaration's floor; past it, a
// person acts only on the contacts they may use (askers.ts): a sandbox-scoped one is a maintainer's, a person-scoped one
// that person's own.

// The least a person's tier must be for a pairing they press to hand this sandbox's wake secret over (2026-11-27).
const WAKE_PAIRING_FLOOR = "collaborator";

export const createContactsRoutes = (services: Pick<Services, "s2s">, askers: AskerDeps, tasks: ContactTasks) => {
    const i = implement(contactsContract).$context<OrpcContext>();
    const answered = async (result: ContactRow | ContactRefusal): Promise<S2sContact> => services.s2s.view(unlessRefused(result));

    // The contact named, when this asker may act on it; the same 404 as for none at all.
    const usable = async (id: string, context: OrpcContext): Promise<ContactRow> => {
        const [row, asker] = await Promise.all([services.s2s.contacts.get(id), askerOf(askers, context)]);
        if (row === undefined || !mayUse(asker, row.scope)) {
            throw refusedWith(404, `no contact ${id} here you may change`);
        }
        return row;
    };

    // Whether a person may hand this sandbox's wake secret to a sandbox they pair: a collaborator or above, since whoever
    // holds it can start this machine (and spend on it) at will.
    const mayWake = async (asker: S2sAsker): Promise<boolean> => {
        const tier = asker.kind === "person" ? await askers.tierOf(asker.email) : undefined;
        return tier !== undefined && tierAtLeast(tier, WAKE_PAIRING_FLOOR);
    };

    return {
        list: i.list.handler(async ({ context }) => {
            const { s2s } = services;
            const asker = await askerOf(askers, context);
            if (refusesNobody(asker, context.headers)) {
                throw refusedWith(403, NOBODY_LISTS);
            }
            const rows = (await s2s.contacts.list()).filter((row) => mayUse(asker, row.scope));
            return { contacts: await Promise.all(rows.toSorted((a, b) => b.updatedAt - a.updatedAt).map(s2s.view)) };
        }),
        toConnect: i.toConnect.handler(async ({ context }) => {
            const asker = await askerOf(askers, context);
            if (asker.kind !== "person") {
                throw refusedWith(403, "Only a signed-in person can see their pending pairings.");
            }
            return { sandboxes: await services.s2s.core.deps.toConnect.list(asker.email) };
        }),
        add: i.add.handler(async ({ input }) => answered(await addContact(services.s2s.core, input))),
        change: i.change.handler(async ({ input: { id, ...change }, context }) =>
            answered(await changeContact(services.s2s.core, (await usable(id, context)).id, change)),
        ),
        remove: i.remove.handler(async ({ input, context }) => {
            unlessRefused(await removeContact(services.s2s.core, (await usable(input.id, context)).id));
            return { ok: true as const };
        }),
        accept: i.accept.handler(async ({ input, context }) =>
            answered(await acceptContact(services.s2s.core, (await usable(input.id, context)).id, input.grants)),
        ),
        block: i.block.handler(async ({ input, context }) => answered(await blockContact(services.s2s.core, (await usable(input.id, context)).id))),
        trustKey: i.trustKey.handler(async ({ input, context }) =>
            answered(await trustKey(services.s2s.core, (await usable(input.id, context)).id, input.fingerprint)),
        ),
        pair: i.pair.handler(async ({ input, context }) => {
            const asker = await askerOf(askers, context);
            return unlessRefused(await pairIn(services.s2s.core, input, asker, await mayWake(asker)));
        }),
        paired: i.paired.handler(async ({ input, context }) => {
            const asker = await askerOf(askers, context);
            return answered(await pairOut(services.s2s.core, input, asker, await mayWake(asker)));
        }),
        ...createContactTaskRoutes(tasks, askers),
    };
};
