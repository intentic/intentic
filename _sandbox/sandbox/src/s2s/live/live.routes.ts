import { liveCallsContract } from "@intentic/sandbox-contract/contracts/live-calls.contract";
import { LIVE_NAME_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { refusedWith } from "../../http/refusal.js";
import { type AskerDeps, askerOf, mayUse, type S2sAsker } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { askerDepsOf } from "../s2s-wiring.js";
import { type LivePerson, LiveRefusal, openTo } from "./live-calls.js";

// Live calls as a window asks for them (contracts/live-calls.contract.ts): a person signed in, about calls with a contact
// they may use. A turn is nobody here, whomever it acts for: no agent rings a person or answers for one.

type Person = Extract<S2sAsker, { kind: "person" }>;

// What the others see of a person: the name on their account, else what their address begins with, on one line.
const shownName = (identity: { readonly name?: string; readonly email: string }): string => {
    const said = (identity.name ?? "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
    return (said === "" ? (identity.email.split("@")[0] ?? identity.email) : said).slice(0, LIVE_NAME_MAX);
};

export interface LiveRouteDeps {
    readonly askers: AskerDeps;
}
export const liveDepsOf = (services: Parameters<typeof askerDepsOf>[0]): LiveRouteDeps => ({ askers: askerDepsOf(services) });

const answered = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (error) {
        throw error instanceof LiveRefusal ? refusedWith(error.status, error.message) : error;
    }
};

export const createLiveRoutes = (services: Pick<Services, "s2s">, deps: LiveRouteDeps) => {
    const i = implement(liveCallsContract).$context<OrpcContext>();
    const { live, contacts } = services.s2s;

    const personOf = async (context: OrpcContext): Promise<{ readonly asker: Person; readonly who: LivePerson }> => {
        const asker = await askerOf(deps.askers, context);
        if (asker.kind !== "person" || context.identity === undefined) {
            throw refusedWith(403, "a call is made and answered by a person signed in");
        }
        return { asker, who: { email: asker.email, name: shownName(context.identity) } };
    };
    const usable = async (asker: Person): Promise<ReadonlyMap<string, ContactRow>> =>
        new Map((await contacts.list()).filter((row) => mayUse(asker, row.scope)).map((row) => [row.id, row]));
    // Whoever asks, once the call is one they may see; the same 404 as for none at all.
    const inCall = async (context: OrpcContext, id: string): Promise<LivePerson> => {
        const { asker, who } = await personOf(context);
        const call = live.calls.get(id);
        const theirs = await usable(asker);
        if (call === undefined || !openTo(call, asker.email, (contact) => theirs.has(contact))) {
            throw refusedWith(404, "that call is over");
        }
        return who;
    };
    const allUsable = async (asker: Person, asked: readonly { readonly contact: string }[]): Promise<void> => {
        const theirs = await usable(asker);
        const missing = asked.find(({ contact }) => !theirs.has(contact));
        if (missing !== undefined) {
            throw refusedWith(404, `no contact ${missing.contact} you may call here`);
        }
    };

    return {
        list: i.list.handler(async ({ context }) => {
            const asker = await askerOf(deps.askers, context);
            if (asker.kind !== "person") {
                return { calls: [] };
            }
            const theirs = await usable(asker);
            return { calls: [...live.calls.list(asker.email, (contact) => theirs.has(contact))] };
        }),
        ice: i.ice.handler(async ({ input, context }) => {
            const { asker } = await personOf(context);
            const row = input.contact === undefined ? undefined : (await usable(asker)).get(input.contact);
            if (row?.state === "accepted") {
                // The session a ring goes under, opened now; one that does not open says so when it is rung.
                void services.s2s.calls.client.ready(row);
            }
            return live.relay.ice();
        }),
        start: i.start.handler(async ({ input, context }) => {
            const { asker, who } = await personOf(context);
            await allUsable(asker, input.ring);
            return answered(() => live.calls.start(who, input));
        }),
        invite: i.invite.handler(async ({ input: { id, ...input }, context }) => {
            const { asker, who } = await personOf(context);
            await allUsable(asker, input.ring);
            return answered(() => live.calls.invite(who, id, input));
        }),
        join: i.join.handler(async ({ input: { id, ...input }, context }) => {
            const who = await inCall(context, id);
            return answered(() => live.calls.join(who, id, input));
        }),
        decline: i.decline.handler(async ({ input, context }) => {
            await inCall(context, input.id);
            await answered(() => live.calls.decline(input.id));
            return { ok: true as const };
        }),
        signal: i.signal.handler(async ({ input, context }) => {
            const { who } = await personOf(context);
            await answered(() => live.calls.say(who, input.id, input.seat, input.signals));
            return { ok: true as const };
        }),
        leave: i.leave.handler(async ({ input, context }) => {
            const { who } = await personOf(context);
            await live.calls.leave(who, input.id, input.seat);
            return { ok: true as const };
        }),
        watch: i.watch.handler(async ({ input, context, signal }) => {
            const { who } = await personOf(context);
            // Asked before the stream begins, so a call that is over is a refusal and not a stream that ends.
            if (live.calls.get(input.id)?.seats.get(input.seat)?.person !== who.email) {
                throw refusedWith(404, "no seat of yours in that call");
            }
            return live.calls.watch(who, input.id, input.seat, input.after, signal);
        }),
    };
};
