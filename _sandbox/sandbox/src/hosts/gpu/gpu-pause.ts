import { join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { GPU_PAUSE_MAX } from "@intentic/sandbox-contract/schemas/settings";
import { z } from "zod";
import { opt } from "../../opt.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { defineStep } from "../../store/evolution/state-steps.js";
import { openDocument } from "../../store/open-document.js";

// Why GPU work is paused, after a GPU reset on the computer this sandbox runs on (host-crashes.ts), until the owner
// resumes it. The daemon wrote it into settings.json (`gpu.pausedFor`) until 2026-12-21, where it read as the owner's
// choice, left a tracked file uncommitted and travelled to other computers in a bundle and to runners. The settings
// routes still answer and take it as `gpu.pausedFor` (settings/settings.routes.ts), which every editor reads.
const GpuPauseSchema = z.object({
    // Absent once the owner resumed.
    reason: z.string().max(GPU_PAUSE_MAX).optional(),
});
export const gpuPauseDocument = defineDocument({
    root: "history",
    path: "gpu-pause.json",
    // About the GPU of the computer this sandbox runs on, so it stays with it.
    portability: "derived",
    schema: GpuPauseSchema,
});

export interface GpuPause {
    // Undefined while GPU work is not paused.
    readonly reason: () => Promise<string | undefined>;
    // Undefined resumes.
    readonly set: (reason: string | undefined) => Promise<void>;
    // Hears every pause and resume; answers the unsubscribe.
    readonly onSet: (listener: () => void) => () => void;
}

export const fileGpuPause = (historyRoot: string): GpuPause => {
    const file = openDocument(gpuPauseDocument, join(historyRoot, gpuPauseDocument.path), { fallback: () => ({}) });
    const listeners = new Set<() => void>();
    return {
        reason: async () => (await file.read()).reason,
        set: async (reason) => {
            let moved = false;
            await file.update((held) => {
                moved = held.reason !== reason;
                return moved ? opt("reason", reason) : held;
            });
            if (!moved) {
                return;
            }
            publishRuntimeChange("gpu-pause");
            for (const listener of listeners) {
                listener();
            }
        },
        onSet: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};

const PausedSettingsSchema = z.object({ gpu: z.object({ pausedFor: z.string().max(GPU_PAUSE_MAX) }) });

// Taken once: settings.json is tracked, so the step leaves it alone, and the next save drops the key from it (`gpu` in
// SETTINGS_HISTORY). A pause resumed since keeps its file, so the one still written there never comes back.
export const gpuPauseStep = defineStep({
    id: "gpu-pause-out-of-settings-2026-12",
    describe: "keeps a GPU pause that stood in settings.json on the history volume",
    plan: async ({ roots, read }) => {
        const path = join(roots[gpuPauseDocument.root], gpuPauseDocument.path);
        const settings = await read(join(roots.workspace, stateRelPath(".intentic/config/settings.json")));
        const reason = settings === undefined ? undefined : parseJsonWith(settings, PausedSettingsSchema)?.gpu.pausedFor;
        return reason === undefined || (await read(path)) !== undefined
            ? undefined
            : { changes: ["keeps the standing GPU pause"], writes: new Map([[path, `${JSON.stringify({ reason }, undefined, 2)}\n`]]) };
    },
});
