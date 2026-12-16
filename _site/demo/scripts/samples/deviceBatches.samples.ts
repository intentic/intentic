import type { GroupSamples } from "./context.ts";

// One restart over the paired computer's docs site, the running list read while it goes, and a follow of a batch the demo
// never ran, which it refuses: it keeps no batch past its own stream (daemon/batches/deviceBatches.handler.ts).
export const deviceBatchesSamples: GroupSamples<`deviceBatches`> = ({ host }) => ({
    start: { id: host, op: `restart`, slugs: [`docs-site`] },
    running: undefined,
    follow: { batchId: `smoke-batch` },
});
