import { enginesContract } from "@intentic/sandbox-contract/contracts/engines.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { ensureMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { enginesView, revertEngine, setChannel, updateAllEngines, updateEngine } from "./engines.js";

// Which version of each agent engine this sandbox runs, and where it comes from. Maintainer-only like the environment
// for the same reason: these writes install code every turn then runs. Update's version is optional; absent takes what
// the channel offers, naming one deliberately takes an unblessed version, the way past a floor the blessed list has not
// caught up with.

export type EnginesRoutesDeps = Pick<Services, "auth" | "workspace" | "logger">;

export const createEnginesRoutes = (services: EnginesRoutesDeps) => {
    const i = implement(enginesContract).$context<OrpcContext>();
    // What every write answers: what happened, plus the whole view, never a patch to reconcile.
    const written = async <T extends object>(outcome: T) => ({ ...outcome, engines: await enginesView(services) });
    return {
        view: i.view.handler(() => enginesView(services)),
        setChannel: i.setChannel.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            try {
                await setChannel(services, input.id, { kind: input.kind, ...opt("version", input.version) });
            } catch (error) {
                throw new ORPCError("BAD_REQUEST", { message: error instanceof Error ? error.message : "the channel could not be set" });
            }
            return written({ applied: null });
        }),
        update: i.update.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            try {
                const applied = await updateEngine(services, input.id, { ...opt("version", input.version), ...opt("floor", input.floor) });
                // Nothing to do answers the view, not an error: a second tab's Update is a race, not a fault.
                return await written({ applied: applied ?? null });
            } catch (error) {
                // Install itself refused (bad download, or a version that would not launch); reason comes from the store.
                throw new ORPCError("BAD_GATEWAY", { message: error instanceof Error ? error.message : "the engine could not be installed" });
            }
        }),
        updateAll: i.updateAll.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            // Answered once the batch ends; a request dropped before then leaves the batch running (updateAllEngines).
            return written(await updateAllEngines(services));
        }),
        revert: i.revert.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return written({ applied: await revertEngine(services, input.id) });
        }),
    };
};
