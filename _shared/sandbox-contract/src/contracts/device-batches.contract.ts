import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import { DeviceBatchAskSchema, DeviceBatchesRunningSchema, DeviceBatchFollowSchema, DeviceBatchLineSchema } from "../schemas/device-batches.js";

// (2026-12-16) ONE VERB OVER SEVERAL SANDBOXES ON ONE COMPUTER, RUN BY THE SANDBOX (schemas/device-batches.ts): the device
// page's batch bar. Floored as `system.manageDeviceSandbox` is, the door each sandbox's op goes through: a sandbox
// maintainer, never a control token.

// The box itself, as every system route: no control token reaches these whatever the floor.
const systemRoute = procedure.meta({ control: "never" });

export const deviceBatchesContract = {
    start: systemRoute
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/system/device-batches",
            summary: "Start, stop, restart or update several sandboxes on one of your devices",
            description:
                "Runs one op over several sandboxes on a machine you own, one after another, each exactly as `system.manageDeviceSandbox` runs it. The sandbox runs the batch, so it goes on to its end whether or not anybody still reads the stream. A sandbox the machine refuses is named with its reason and the rest go on. One batch at a time per machine: a second while one runs is answered with an `error` line.",
        })
        .input(DeviceBatchAskSchema)
        .output(streamOf(DeviceBatchLineSchema)),
    running: systemRoute
        .route({
            method: "GET",
            path: "/system/device-batches",
            summary: "The batches running on your devices",
            description:
                "Every batch still running, with the machine, the op and the sandboxes it was asked for: what a reloaded page follows again.",
        })
        .output(DeviceBatchesRunningSchema),
    follow: systemRoute
        .route({
            method: "POST",
            path: "/system/device-batches/{batchId}/follow",
            summary: "Follow a batch on one of your devices",
            description:
                "One batch's stream from its start: the lines so far, then the rest as they come, ending with its `done`. Answers for a batch still running and for a few minutes after it ends; NOT_FOUND after that, or for a batch this sandbox never ran.",
        })
        .input(DeviceBatchFollowSchema)
        .output(streamOf(DeviceBatchLineSchema)),
};
