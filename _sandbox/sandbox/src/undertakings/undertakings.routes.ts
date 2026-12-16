import { undertakingsContract } from "@intentic/sandbox-contract/contracts/undertakings.contract";
import { UNDERTAKING_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { toORPCError } from "@orpc/client";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { actorOf } from "../auth/principal.js";
import type { Services } from "../composition.js";
import { callingExtensionIdentity } from "../extensions/runtime/calling-extension.js";
import { publishRuntimeChange, publishRuntimeMilestone } from "../seams/runtime-feed.js";
import { createUndertakingStore, type UndertakingCaller, UndertakingRefused, type UndertakingRefusalReason, type UndertakingStore } from "./undertakings-store.js";

// The `undertakings.*` procedures (contracts/undertakings.contract.ts) over one store per daemon. Who asks is the daemon's
// own word, never the body's: the actor the request was authorized as, which says whose work a record is (`mine`), and
// the extension whose token it carries, which keeps that extension to the keys under its own `ext/<id>/`.
// And `servingUndertaking`, which any route wraps its work in to serve the record a request names (UNDERTAKING_HEADER):
// the one line a route adds to leave its true outcome behind for a client that reloaded while it ran.

export interface UndertakingsDeps {
    /** The extension (publisher.name) whose token a request carries; undefined for a person, a panel or a program. */
    readonly extensionOf: (headers: Headers) => Promise<string | undefined>;
}

const STATUS = {
    outside: "FORBIDDEN",
    missing: "NOT_FOUND",
    stale: "CONFLICT",
    full: "TOO_MANY_REQUESTS",
} as const satisfies Readonly<Record<UndertakingRefusalReason, string>>;

// A refusal as the caller is told it, in the status that says which.
const answered = <T>(work: () => T): T => {
    try {
        return work();
    } catch (error) {
        if (error instanceof UndertakingRefused) {
            throw new ORPCError(STATUS[error.reason], { message: error.message });
        }
        throw error;
    }
};

// Who a request is, as the store reads a caller.
const callerOf = async (context: OrpcContext, { extensionOf }: UndertakingsDeps): Promise<UndertakingCaller> => ({
    actor: actorOf(context.identity, context.principal),
    extension: await extensionOf(context.headers),
});

/**
 * Runs `work`, the request's own, as the work of the record the request names (UNDERTAKING_HEADER), if it names one the
 * caller holds: while it runs the record holds with no lease, and its end settles the record, done with the answer or
 * failed with the refusal's message under the claim's own sentence, as the caller is told it. A request naming none, or
 * a lease that no longer holds, runs `work` exactly as it would without; the header is never read before then.
 */
export const servedUndertaking = async <T>(store: UndertakingStore, context: OrpcContext, deps: UndertakingsDeps, work: () => Promise<T>): Promise<T> => {
    const lease = context.headers.get(UNDERTAKING_HEADER) ?? "";
    const serving = lease === "" ? undefined : store.serve(await callerOf(context, deps), lease);
    if (serving === undefined) {
        return await work();
    }
    try {
        const answer = await work();
        serving.done(answer);
        return answer;
    } catch (error) {
        serving.failed(toORPCError(error).message);
        throw error;
    }
};

/** The procedures over `store`, for a suite to hand its own. */
export const undertakingsRoutes = (store: UndertakingStore, deps: UndertakingsDeps) => {
    const i = implement(undertakingsContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async ({ input, context }) => {
            const caller = await callerOf(context, deps);
            return store.list(caller, input.under);
        }),
        claim: i.claim.handler(async ({ input, context }) => {
            const caller = await callerOf(context, deps);
            return answered(() => store.claim(caller, input));
        }),
        report: i.report.handler(async ({ input, context }) => {
            const caller = await callerOf(context, deps);
            return answered(() => store.report(caller, input));
        }),
        settle: i.settle.handler(async ({ input, context }) => {
            const caller = await callerOf(context, deps);
            return answered(() => store.settle(caller, input));
        }),
    };
};

// allow(module-state): one store per composed Services, collected with it; the undertakings routes and every route
// serving a record must reach the same one, and a suite composing its own Services gets its own.
const stores = new WeakMap<Services, UndertakingStore>();

// The daemon's one store, every move pushed as the `undertakings` runtime domain (a claim, a settle and an abandonment at
// once).
const undertakingsOf = (services: Services): UndertakingStore => {
    const known = stores.get(services);
    if (known !== undefined) {
        return known;
    }
    const store = createUndertakingStore({ changed: (milestone) => (milestone ? publishRuntimeMilestone("undertakings") : publishRuntimeChange("undertakings")) });
    stores.set(services, store);
    return store;
};

// Its callers' extension, read off the extension token they carry.
const depsOf = (services: Services): UndertakingsDeps => ({ extensionOf: (headers) => callingExtensionIdentity(services, (name) => headers.get(name)) });

/** The procedures over the daemon's one store. */
export const createUndertakingsRoutes = (services: Services) => undertakingsRoutes(undertakingsOf(services), depsOf(services));

/**
 * A route's opt-in to serving records: `handler(({ input, context }) => servingUndertaking(services, context, () => work(input)))`.
 * Its work then settles the record its request names, whatever became of the client that claimed it (servedUndertaking).
 */
export const servingUndertaking = <T>(services: Services, context: OrpcContext, work: () => Promise<T>): Promise<T> =>
    servedUndertaking(undertakingsOf(services), context, depsOf(services), work);
