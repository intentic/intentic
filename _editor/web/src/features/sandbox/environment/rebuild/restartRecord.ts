import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { removeStoredValue, storedValue, storeValue } from "../../../../app/storage/browserStorage";
import type { DevRebuildStage } from "./devRebuildStages";
import { type DevRebuildRun, rebuildRunning } from "./devRebuildRun";

// THE RESTART STEP'S SILENCE, KEPT ACROSS A RELOAD. Anywhere else a reload re-dates contact from the moment this browser
// starts asking again, since a tab closed mid-build says nothing about the build. The restart is the exception: there
// the silence IS the sandbox, the daemon these reads ride being the thing replaced, so a reload twenty minutes into a
// swap that never came back must not paint a fresh "Restarting onto it" and hand it another fifteen. A key beside the
// marker rather than a new shape for it, so a page from either side of the swap still reads the marker as a number.
const restartKey = (slug: string): string => `intentic.devRebuild.${slug}.restart`;

interface RestartRecord {
    readonly heardAt: number;
    readonly stageAt: Partial<Record<DevRebuildStage, number>>;
    /** Only assumed (DevRebuildRun.swapAssumed), so the first log a reloaded page reads can still undo it. */
    readonly assumed: boolean;
}

// What a stored record must hold to be read at all: storage outlives every version of this page, so it is parsed
// rather than trusted. `image` is absent for a swap the log reached without docker ever printing in its tail.
const RestartRecordSchema = z.object({
    heardAt: z.number(),
    stageAt: z.object({ image: z.number().optional(), swap: z.number() }),
    assumed: z.boolean().optional(),
});

export const keepRestart = (run: DevRebuildRun, slug: string): void => {
    if (run.stage !== `swap` || run.heardAt === undefined || !rebuildRunning(run.phase)) {
        return;
    }
    const record: RestartRecord = { heardAt: run.heardAt, stageAt: run.stageAt, assumed: run.swapAssumed };
    storeValue(restartKey(slug), JSON.stringify(record));
};

// A record older than the run it sits beside belongs to a rebuild before it, and is no record of this one.
export const restartOf = (slug: string, startedAt: number): RestartRecord | undefined => {
    const text = storedValue(restartKey(slug));
    if (text === undefined) {
        return undefined;
    }
    // A half-written or hand-edited record is no record at all; the reload dates contact afresh.
    const record = parseJsonWith(text, RestartRecordSchema);
    if (record === undefined || record.heardAt < startedAt || record.stageAt.swap < startedAt) {
        return undefined;
    }
    const { image, swap } = record.stageAt;
    // An image step dated before the run began is the same stale record's, and draws no number rather than a wrong one.
    const stageAt = image !== undefined && image >= startedAt ? { compile: startedAt, image, swap } : { compile: startedAt, swap };
    return { heardAt: record.heardAt, stageAt, assumed: record.assumed ?? false };
};

export const forgetRestart = (slug: string): void => removeStoredValue(restartKey(slug));
