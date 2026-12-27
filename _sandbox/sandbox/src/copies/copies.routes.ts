import { copiesContract } from "@intentic/sandbox-contract/contracts/copies.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { callerEmail, ensureMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { ensureTakingOut } from "../portability/taking-out.js";
import { CopyInputError } from "./engine/copies-engine.js";
import { CopyJobError } from "./engine/target/jobs.js";
import { DiskFullError } from "./engine/target/disk-room.js";
import { SourceSilentError } from "./engine/target/link.js";
import { CopyRefusal } from "./engine/wire/asks.js";

// Copying from another of the owner's sandboxes (sandbox-contract schemas/sandbox-copies.ts), the calls of the editor. All
// of them are a maintainer's; offering this sandbox to another is held to the gate a bundle of it is.

const answered = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof CopyInputError || error instanceof CopyRefusal || error instanceof DiskFullError) {
            throw new ORPCError("CONFLICT", { message: error.message });
        }
        if (error instanceof CopyJobError) {
            throw new ORPCError(error.missing ? "NOT_FOUND" : "CONFLICT", { message: error.message });
        }
        if (error instanceof SourceSilentError) {
            throw new ORPCError("SERVICE_UNAVAILABLE", {
                message: "The other sandbox does not answer. Open it once so it wakes up, then try again.",
            });
        }
        throw error;
    }
};

export const createCopiesRoutes = (services: Pick<Services, "auth" | "copies">) => {
    const i = implement(copiesContract).$context<OrpcContext>();
    const { copies } = services;
    return {
        state: i.state.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return await copies.state();
        }),
        request: i.request.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return { request: await copies.request() };
        }),
        offer: i.offer.handler(async ({ input, context }) => {
            await ensureTakingOut(services, context.headers);
            const email = await callerEmail(services, context.headers);
            return await answered(async () => await copies.offer(input.request, input.credentials, email));
        }),
        revoke: i.revoke.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            await copies.revoke(input.offer);
            return { ok: true as const };
        }),
        plan: i.plan.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            const email = await callerEmail(services, context.headers);
            return await answered(async () => await copies.plan(input.offer, email, input.from));
        }),
        children: i.children.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return { items: [...(await answered(async () => await copies.children(input.token, input.id)))] };
        }),
        start: i.start.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            const email = await callerEmail(services, context.headers);
            return await answered(async () => await copies.start(input, email));
        }),
        retry: i.retry.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return await answered(async () => await copies.retry(input.job, input.items));
        }),
        undo: i.undo.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return await answered(async () => await copies.undo(input.job, input.items));
        }),
        cancel: i.cancel.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return await answered(async () => await copies.cancel(input.job));
        }),
        dismiss: i.dismiss.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            await copies.dismiss();
            return { ok: true as const };
        }),
    };
};
