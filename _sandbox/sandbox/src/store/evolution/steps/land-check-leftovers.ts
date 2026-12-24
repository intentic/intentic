import { defineStep, deletes } from "../state-steps.js";

// What the check after every land kept, retired on 2026-09-27 when CI became the only check: its verdicts and failing
// streaks, and each run's log, exit status, report and verdict beside them.
export const landCheckLeftoversStep = defineStep({
    id: "land-check-leftovers",
    describe: "deletes what the retired check after landing kept: its verdicts and its runs' files",
    plan: deletes(
        [
            { root: "state", path: "records/verify.json" },
            { root: "state", path: "local/verify/" },
        ],
        (count) => `deletes ${count} file(s) the retired check after landing left behind`,
    ),
});
