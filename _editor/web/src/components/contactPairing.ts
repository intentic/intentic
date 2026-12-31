import { LINK_TURNS_PER_HOUR_DEFAULT, LINK_TURNS_PER_HOUR_MAX } from "@intentic/sandbox-contract/schemas/links";
import type { S2sContact, S2sGrantsInput, S2sMe, S2sPairingAnswer, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { hasInjectionContext, inject, type InjectionKey } from "vue";
import { SandboxHttpError } from "../client/sandbox/sandboxHttpError";
import { sandboxRaw } from "../client/sandbox/sandboxRaw";
import { sandboxScopeOf } from "../client/sandbox/scope/sandboxScopeOf";
import { type ProcedureInput, sandboxRpc } from "../client/sandbox/sandboxRpc";

// PAIRING TWO OF THE READER'S SANDBOXES AS CONTACTS, done by this editor because it is the one party signed in to both.
// It reads this sandbox's document here, posts it to the other sandbox under the reader's session there (POST
// /s2s/pairings), which files an accepted contact and answers its own document and grants, and hands that answer back
// here (POST /s2s/contacts/paired). No message crosses: each side pins the other's key from a document read over the
// reader's own sessions. Here among the components rather than with the Contacts tab, since the contact and route cards
// of a conversation (features/needs) pair contacts too.

/** The four daemon calls a pairing makes, here and on the other sandbox; the Contacts tab's seam carries the same ones. */
export interface ContactPairingApi {
    readonly me: () => Promise<S2sMe>;
    /** The public document alone (GET /s2s/identity), which needs no floor: what a reader below maintainer pairs with. */
    readonly identity: () => Promise<SandboxIdentity>;
    /** POST /s2s/pairings on another of the reader's sandboxes, under their session there. */
    readonly pairAt: (sandboxId: string, request: ProcedureInput<`contacts.pair`>) => Promise<S2sPairingAnswer>;
    readonly paired: (paired: ProcedureInput<`contacts.paired`>) => Promise<S2sContact>;
}

/** The daemon's own: this sandbox's calls here, the other one's half under the reader's session there. */
export const daemonContactPairingApi: ContactPairingApi = {
    me: () => sandboxRpc.identity.view(),
    identity: () => sandboxRaw(`GET /s2s/identity`),
    pairAt: (sandboxId, request) => sandboxRpc.contacts.pair(request, { context: { at: sandboxId } }),
    paired: (paired) => sandboxRpc.contacts.paired(paired),
};

/** The same calls with the first half at a sandbox named by id: two of the reader's paired while they are in either, or a third. */
export const contactPairingApiAt = (sandboxId: string): ContactPairingApi => {
    const { rpc } = sandboxScopeOf(sandboxId);
    return {
        me: () => rpc.identity.view(),
        identity: async () => (await rpc.identity.view()).document,
        pairAt: daemonContactPairingApi.pairAt,
        paired: (paired) => rpc.contacts.paired(paired),
    };
};

export const CONTACT_PAIRING_API: InjectionKey<ContactPairingApi> = Symbol.for(`intentic.contact-pairing-api`);

/** The seam an ancestor provided, or the daemon's own; outside a setup (a plain handler) always the daemon's. */
export const useContactPairingApi = (): ContactPairingApi => (hasInjectionContext() ? inject(CONTACT_PAIRING_API, daemonContactPairingApi) : daemonContactPairingApi);

export interface PairContactAsk {
    /** The other sandbox, by its id and name. */
    readonly far: { readonly id: string; readonly name: string };
    /** The sandbox as itself (a maintainer's press on both sides), or the reader's own route between the two. */
    readonly scope: `sandbox` | `person`;
    /** What this sandbox lets the other do here. */
    readonly here: S2sGrantsInput;
    /** What the other sandbox lets this one do there. */
    readonly there: S2sGrantsInput;
}

export interface PairContactWords {
    /** Said when the other sandbox runs a build with no pairing door: nothing holds it to this editor's floor. */
    readonly tooOld: string;
}

// The other sandbox's 404 for the pairing door, in the words given; anything else is passed on in its own words.
const tooOldIf404 = async <T>(call: () => Promise<T>, words: string): Promise<T> => {
    try {
        return await call();
    } catch (error) {
        throw error instanceof SandboxHttpError && error.status === 404 ? new Error(words, { cause: error }) : error;
    }
};

/**
 * This sandbox's document: GET /s2s/me for a maintainer, who reads the whole identity anyway, and the public document
 * (GET /s2s/identity) for anyone below, whom /s2s/me refuses while pairing their own route is theirs.
 */
const ownDocument = async (api: Pick<ContactPairingApi, `me` | `identity`>, maintainer: boolean): Promise<SandboxIdentity> =>
    maintainer ? (await api.me()).document : api.identity();

/** Pairs the two, and answers the contact filed here. */
export const pairContact = async (
    api: ContactPairingApi,
    ask: PairContactAsk,
    maintainer: boolean,
    words: PairContactWords,
): Promise<S2sContact> => {
    const document = await ownDocument(api, maintainer);
    const answer = await tooOldIf404(() => api.pairAt(ask.far.id, { document, scope: ask.scope, grants: ask.there, theirGrants: ask.here }), words.tooOld);
    return api.paired({ answer, scope: ask.scope, grants: ask.here });
};

/** What a person's contact lets this sandbox do as them over there: their drops, reads and tasks, held to their floor there. */
export const PERSON_ROUTE_GRANTS: S2sGrantsInput = { message: true, task: { approve: false, turnsPerHour: LINK_TURNS_PER_HOUR_DEFAULT }, records: true, wake: true };

/**
 * What a sandbox lets one that directs it do there, over what it lets it do already: its tasks run at once, taken as the
 * words of the person it speaks for, and it reads how they went.
 */
export const directingGrants = (held?: S2sGrantsInput): S2sGrantsInput => ({
    ...held,
    message: true,
    records: true,
    wake: true,
    task: { ...held?.task, approve: false, turnsPerHour: LINK_TURNS_PER_HOUR_MAX, control: true },
});

/** What the sandbox that hands work over lets the other do back: say things, and wake it, so a task's report wakes it. */
export const ASKER_GRANTS: S2sGrantsInput = { message: true, wake: true };
