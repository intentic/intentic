import { deviceBatchesContract } from "@intentic/sandbox-contract/contracts/device-batches.contract";
import { sandboxSlugOf } from "@intentic/sandbox-run";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { requireMaintainer } from "../../auth/owner-gates.js";
import type { Services } from "../../composition.js";
import { manageDeviceSandbox } from "../device-reports.js";
import { createDeviceBatches } from "./device-batches.js";

/* `deviceBatches.*` (device-batches.ts): one verb over several sandboxes on one of the owner's computers, run by this
daemon. Floored as `system.manageDeviceSandbox` is, the door each sandbox's op goes through. One registry per router,
which is one per daemon. */

const REFUSAL = "only a sandbox maintainer can act on connected devices";

export const createDeviceBatchRoutes = (services: Services) => {
    const i = implement(deviceBatchesContract).$context<OrpcContext>();
    const batches = createDeviceBatches({
        runFlow: (id, flow) => manageDeviceSandbox(services, id, flow),
        selfSlug: () => sandboxSlugOf(services.config.sandbox.name),
    });
    return {
        start: i.start.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            yield* batches.start(input);
        }),
        running: i.running.handler(async ({ context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return { batches: [...batches.running()] };
        }),
        follow: i.follow.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            const lines = batches.follow(input.batchId);
            if (lines === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `No batch ${input.batchId} is running here, or ended in the last few minutes.` });
            }
            yield* lines;
        }),
    };
};
