import { defineStep, deletes } from "../state-steps.js";

// What the push checks kept, retired on 2026-09-28 when CI became the only check and the pre-push hook went: each push
// the hook measured, what it let through, and every project's failed push with the decisions about it.
export const pushChecksLeftoversStep = defineStep({
    id: "push-checks-leftovers",
    describe: "deletes what the retired push checks kept: each push they measured and what it left",
    plan: deletes([{ root: "state", path: "records/push-checks.json" }], () => "deletes the record the retired push checks left behind"),
});
