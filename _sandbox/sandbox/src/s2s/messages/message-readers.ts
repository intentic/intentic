import type { S2sContactScope } from "@intentic/sandbox-contract/schemas/s2s";
import type { OrpcContext } from "../../app-env.js";
import { refusedWith } from "../../http/refusal.js";
import { type AskerDeps, askerOf, mayRead, type S2sAsker } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { S2s } from "../s2s-service.js";
import type { Placed, ThreadRecord } from "./threads-store.js";

// WHO READS A MESSAGE HERE: a thread is shown to whoever may read its contact (askers.ts mayRead), one whose contact is
// gone to maintainers; and one message, with its files, to whoever is shown its thread.

// Who a thread is with, as the inbox shows and cuts it: its contact, or the sender from before contacts the thread itself
// names (threads-store.ts LegacySender), shown like a person-scoped contact to that person.
export interface Party {
    readonly name: string;
    readonly scope: S2sContactScope;
}

export const contactParty = (row: ContactRow | undefined): Party | undefined => (row === undefined ? undefined : { name: row.name ?? row.document.name, scope: row.scope });

export const partyOf = (thread: Pick<ThreadRecord, "legacy">, row: ContactRow | undefined): Party | undefined =>
    contactParty(row) ?? (thread.legacy === undefined ? undefined : { name: thread.legacy.sandboxName, scope: { kind: "person", person: thread.legacy.person } });

export const readable = (asker: S2sAsker, party: Party | undefined): boolean => (party === undefined ? asker.kind === "person" && asker.maintainer : mayRead(asker, party.scope));

// Whether a thread is there for whoever asks.
export const shows = async (s2s: S2s, askers: AskerDeps, context: Pick<OrpcContext, "identity" | "headers">, thread: Pick<ThreadRecord, "contact" | "legacy">): Promise<boolean> =>
    readable(await askerOf(askers, context), partyOf(thread, await s2s.contacts.get(thread.contact)));

// The message or thread an asker reads, else the same 404 as for none at all.
export const notShown = (what: string) => refusedWith(404, `no ${what} here for you: \`messages\` lists them`);

/** One message as a reader may have it, whose thread's others stay unopened; undefined where it is none of theirs. */
export const placedOf = async (s2s: S2s, askers: AskerDeps, context: Pick<OrpcContext, "identity" | "headers">, id: string): Promise<Placed | undefined> => {
    const placed = await s2s.threads.placed(id);
    return placed !== undefined && (await shows(s2s, askers, context, placed.thread)) ? placed : undefined;
};

/** The same, a 404 where there is none. */
export const placedFor = async (s2s: S2s, askers: AskerDeps, context: Pick<OrpcContext, "identity" | "headers">, id: string): Promise<Placed> => {
    const placed = await placedOf(s2s, askers, context, id);
    if (placed === undefined) {
        throw notShown(`message ${id}`);
    }
    return placed;
};
