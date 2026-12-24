import { defineStep, deletes } from "../state-steps.js";

// What the deploy engine's runs kept, retired on 2026-11-17 with self-hosting: each infra apply's event log, and the
// per-run event files its checks streamed.
export const deployLedgersLeftoversStep = defineStep({
    id: "deploy-ledgers-leftovers",
    describe: "deletes what the retired deploy engine's runs kept: the apply event log and its checks' event files",
    plan: deletes(
        [
            { root: "history", path: "apply-events.ndjson" },
            { root: "history", path: "check-events/" },
        ],
        (count) => `deletes ${count} file(s) the retired deploy engine's runs left behind`,
    ),
});
