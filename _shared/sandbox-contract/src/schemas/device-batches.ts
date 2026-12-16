import { z } from "zod";
import { DeviceSandboxOpSchema } from "./devices.js";

/* ONE VERB OVER SEVERAL SANDBOXES ON ONE COMPUTER (2026-12-16, deviceBatches.*): the device page's "Stop 3" or "Update 4"
over the rows a person ticked. The page used to send each sandbox's op itself, one after another, so closing the tab
stopped the batch after the sandbox under way and left the rest as they were. The daemon runs it now, each sandbox's op
in turn through the same door `system.manageDeviceSandbox` is, and keeps each batch while it runs, so a reload, another
window or the page coming back finds it and follows it to its end. */

/** The verbs a batch takes: the power verbs and an update. Removal is not one, since half of it is the page's own unpairing. */
export const DeviceBatchOpSchema = DeviceSandboxOpSchema.extract(["start", "stop", "restart", "update"]);
export type DeviceBatchOp = z.infer<typeof DeviceBatchOpSchema>;

export const DeviceBatchAskSchema = z.strictObject({
    id: z.string().min(1).describe("The connected computer the sandboxes run on, by its host id."),
    op: DeviceBatchOpSchema,
    slugs: z.array(z.string().min(1)).min(1).max(100).describe("The sandboxes, by slug, in the order they are acted on."),
});
export type DeviceBatchAsk = z.infer<typeof DeviceBatchAskSchema>;

/** One batch as the daemon holds it. */
export const DeviceBatchSchema = z.object({
    batchId: z.string(),
    id: z.string().describe("The computer it runs on, by its host id."),
    op: DeviceBatchOpSchema,
    slugs: z.array(z.string()),
    startedAt: z.number(),
});
export type DeviceBatch = z.infer<typeof DeviceBatchSchema>;

export const DeviceBatchFollowSchema = z.object({ batchId: z.string().min(1) });
export type DeviceBatchFollow = z.infer<typeof DeviceBatchFollowSchema>;

export const DeviceBatchesRunningSchema = z.object({ batches: z.array(DeviceBatchSchema) });
export type DeviceBatchesRunning = z.infer<typeof DeviceBatchesRunningSchema>;

// A batch's stream, from its start or replayed to a follower from its start: `begun` first, then `started` and one of
// `settled` or `refused` per sandbox, then `done`. A refused sandbox never stops the rest. `error` alone is a batch that
// never began (another already running on that computer) or broke; the sandboxes it had not reached are as they were.
export const DeviceBatchLineSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("begun"), batch: DeviceBatchSchema }),
    z.object({ kind: z.literal("started"), slug: z.string(), index: z.number().int().nonnegative(), count: z.number().int().positive() }),
    // The machine's own sentence, as `manageDeviceSandbox`'s result or refusal carries it.
    z.object({ kind: z.literal("settled"), slug: z.string(), message: z.string() }),
    z.object({ kind: z.literal("refused"), slug: z.string(), message: z.string() }),
    z.object({
        kind: z.literal("done"),
        settled: z.array(z.string()),
        refused: z.array(z.object({ slug: z.string(), message: z.string() })),
    }),
    z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type DeviceBatchLine = z.infer<typeof DeviceBatchLineSchema>;
