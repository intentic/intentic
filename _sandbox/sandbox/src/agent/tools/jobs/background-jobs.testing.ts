import { mkdirSync } from "node:fs";
import { type BackgroundJob, type BackgroundJobSeed, newJobPlace, openBackgroundJob } from "./background-jobs.js";

/** A job filed in one step, its capture dir made with it, for a test of what becomes of it. */
export const openJobNow = (seed: BackgroundJobSeed, spec: Parameters<typeof openBackgroundJob>[1]): BackgroundJob => {
    const place = newJobPlace(seed);
    mkdirSync(place.dir, { recursive: true, mode: 0o700 });
    return openBackgroundJob(seed, spec, place);
};
