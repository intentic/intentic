import { defineStep, deletes } from "../state-steps.js";

// What offloaded commands took on their runners, kept apart until 2026-12-24 under names of its own that said neither the
// repository nor the folder: it is measured into command-peaks.json now, beside what the same command took here. Those
// names cannot be told which command they were, and a run of each measures it again.
export const offloadProfilesLeftoversStep = defineStep({
    id: "offload-profiles-leftovers",
    describe: "deletes the offloaded commands' own measurements, kept with the queued ones now",
    plan: deletes([{ root: "history", path: "offload-profiles.json" }], () => "deletes the offloaded commands' measurements from before they were kept with the queued ones"),
});
