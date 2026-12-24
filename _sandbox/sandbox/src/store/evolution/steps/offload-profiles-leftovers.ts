import { join } from "node:path";
import { defineStep } from "../state-steps.js";

// What offloaded commands took on their runners, kept apart until 2026-12-24 under names of its own that said neither the
// repository nor the folder: it is measured into command-peaks.json now, beside what the same command took here. Those
// names cannot be told which command they were, and a run of each measures it again, so the step deletes the file.
const PROFILES = "offload-profiles.json";

export const offloadProfilesLeftoversStep = defineStep({
    id: "offload-profiles-leftovers",
    describe: "deletes the offloaded commands' own measurements, kept with the queued ones now",
    plan: async ({ roots, kind }) => {
        const profiles = join(roots.history, PROFILES);
        if ((await kind(profiles)) !== "file") {
            return undefined;
        }
        return { changes: ["deletes the offloaded commands' measurements from before they were kept with the queued ones"], writes: new Map([[profiles, undefined]]) };
    },
});
