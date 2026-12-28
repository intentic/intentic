import type { CompositionCore } from "../composition.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { defineSlice } from "../seams/slice.js";
import { createSends, type Sends } from "./jobs.js";

export interface SendsSlice {
    // The files each person here is sending somewhere (jobs.ts).
    readonly sends: Sends;
}

export const sendsSlice = defineSlice<SendsSlice>({
    build: ({ logger }: Pick<CompositionCore, "logger">) => ({
        sends: createSends({
            now: Date.now,
            changed: () => publishRuntimeChange("downloads"),
            failed: (error) => logger.warn({ err: error }, "sends: a file could not be sent"),
        }),
    }),
});
