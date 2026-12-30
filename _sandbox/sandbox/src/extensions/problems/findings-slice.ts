import { join } from "node:path";
import type { CompositionCore } from "../../composition.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { defineSlice } from "../../seams/slice.js";
import { sandboxZone } from "../../workload/zone-clock.js";
import { createFindingsNight, fileFindingsNight, findingsDocument, type FindingsNight } from "./findings-night.js";

export interface FindingsSlice {
    // What was found through the day and waits for one batch of agents at night (findings-night.ts).
    readonly findings: FindingsNight;
}

export const findingsSlice = defineSlice<FindingsSlice>({
    build: ({ whole, workspace, logger }: Pick<CompositionCore, "whole" | "workspace" | "logger">) => ({
        findings: createFindingsNight({
            file: fileFindingsNight(join(workspace.root, findingsDocument.path)),
            zone: () => sandboxZone(whole()),
            changed: () => publishRuntimeChange("findings"),
            failed: (error) => logger.warn({ err: error }, "findings: the night could not be started"),
        }),
    }),
    stop: ({ findings }) => findings.stop(),
});
