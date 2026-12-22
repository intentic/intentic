import { arrivalsContract } from "@intentic/sandbox-contract/contracts/arrivals.contract";
import { implement, ORPCError } from "@orpc/server";
import { ArrivalFormatError, ArrivalStaleError } from "../arrival-error.js";
import { ensureMaintainer, ownerDenied } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { applyProviderKeys, listProviderKeys, providerKeyDeps } from "../migrations/provider-keys.js";
import { MAX_UPLOAD_BYTES, UploadTooLargeError } from "../workspace/files/workspace-files-upload.js";
import { type Arrivals, createArrivals } from "./arrival.js";
import { defineRawRoutes } from "../http/raw-route-server.js";

// Everything arriving at this sandbox (sandbox.toml, an environment bundle, a packed foreign home) through one
// preview-first pipeline, not three routes. Only the arbitrary-size upload stream is raw Hono; owner-only throughout.
// Four calls — plan, scan, apply, delete — and the format is never one of them: the daemon sniffs it from the bytes.
// Beside them, the two for model API keys alone (migrations/provider-keys.ts), which hold nothing between calls.

// allow(module-state): one entry per composed Services, collected with it; nothing outlives the daemon that made it.
const pipelines = new WeakMap<Services, Arrivals>();

// The daemon's one pipeline: the upload's plan, read by the raw route, is the one the procedures apply.
const arrivalsOf = (services: Services): Arrivals => {
    const arrivals = pipelines.get(services) ?? createArrivals(services);
    pipelines.set(services, arrivals);
    return arrivals;
};

// Two ways a caller can be wrong, told apart: a file that isn't what it claims is 400 with the reader's own message; a
// token that no longer matches is 409, since the file was fine and the preview went stale.
const arrivalFailed = (error: unknown): { readonly error: string; readonly status: 400 | 409 | 413 } | undefined => {
    if (error instanceof ArrivalStaleError) {
        return { error: error.message, status: 409 };
    }
    if (error instanceof ArrivalFormatError) {
        return { error: error.message, status: 400 };
    }
    return error instanceof UploadTooLargeError ? { error: "that arrival is too large", status: 413 } : undefined;
};

// Runs one step of a held plan, answering the ways a caller can be wrong as refusals.
const orArrivalRefusal = async <T>(step: () => Promise<T>): Promise<T> => {
    try {
        return await step();
    } catch (error) {
        const failed = arrivalFailed(error);
        if (failed === undefined) {
            throw error;
        }
        throw new ORPCError(failed.status === 409 ? "CONFLICT" : failed.status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST", { message: failed.error });
    }
};

export const createArrivalsRoutes = (services: Services) => {
    const i = implement(arrivalsContract).$context<OrpcContext>();
    const arrivals = arrivalsOf(services);
    return {
        // Owner's own devices as arrival sources, probed live so the offer appears before they read a packing
        // instruction. Never fails the card: a probe's own failure becomes that row's `detail`.
        hosts: i.hosts.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return { hosts: await arrivals.hosts() };
        }),
        scan: i.scan.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return orArrivalRefusal(() => arrivals.scan(input.host));
        }),
        apply: i.apply.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return orArrivalRefusal(() => arrivals.apply(input));
        }),
        // Model API keys on the owner's devices; a device asleep or holding none is simply not in the list.
        keys: i.keys.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return { keys: await listProviderKeys(providerKeyDeps(services)) };
        }),
        applyKeys: i.applyKeys.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return applyProviderKeys(providerKeyDeps(services), input.ids);
        }),
        abandon: i.abandon.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return { ok: await arrivals.abandon() };
        }),
    };
};

// An archive read into a plan: the request's body is the archive itself.
export const arrivalRawRoutes = defineRawRoutes((services: Services) => {
    const arrivals = arrivalsOf(services);
    return {
        "POST /arrivals/plan": async (c) => {
            const denied = await ownerDenied(services, c);
            if (denied !== undefined) {
                return denied;
            }
            const body = c.req.raw.body;
            if (body === null) {
                return c.json({ error: "empty body" }, 400);
            }
            try {
                return c.json(await arrivals.plan(body, MAX_UPLOAD_BYTES));
            } catch (error) {
                const failed = arrivalFailed(error);
                if (failed === undefined) {
                    throw error;
                }
                return c.json({ error: failed.error }, failed.status);
            }
        },
    };
});
