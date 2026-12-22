import { z } from "zod";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { removeStoredValue, storedValue } from "../../../../app/storage/browserStorage";
import { ReturnAtSchema } from "../../../../workbench/operations/followReturn";
import { keptFollow } from "../../../../workbench/operations/operationRestarts";

// WHAT A RELOAD GOES ON FROM, kept with the restart the run ends in (RestartEnding.follow). Anywhere else a reload
// re-dates contact from the moment this browser starts asking again, since a tab closed mid-build says nothing about the
// build. The restart is the exception: there the silence IS the sandbox, the daemon these reads ride being the thing
// replaced, so a reload twenty minutes into a swap that never came back must not paint a fresh "Restarting onto it" and
// hand it another fifteen.
const KeptSchema = z.object({
    startedAt: z.number(),
    restart: z
        .object({
            heardAt: z.number(),
            // `image` is absent for a swap the log reached without docker ever printing in its tail.
            stageAt: z.object({ compile: z.number(), image: z.number().optional(), swap: z.number() }),
            // Only assumed (DevRebuildRun.swapAssumed), so the first log a reloaded page reads can still undo it.
            assumed: z.boolean(),
            // Where the silence stood, once there was one.
            at: ReturnAtSchema.optional(),
        })
        .optional(),
});

export const runKey = (slug: string): string => `sandbox/${slug}/checkout-rebuild`;

export const keptRebuild = (slug: string): z.infer<typeof KeptSchema> | undefined => {
    const sandbox = activeSandboxId.value;
    const kept = KeptSchema.safeParse(sandbox === undefined ? undefined : keptFollow(sandbox, runKey(slug)));
    if (kept.success) {
        return kept.data;
    }
    // An editor from before 2026-12-21 kept the start under a key of its own. Read once, while somebody may still be
    // waiting on that rebuild: it is how the page that takes over from one learns how its own build ended.
    const old = `intentic.devRebuild.${slug}`;
    const startedAt = Number(storedValue(old) ?? Number.NaN);
    removeStoredValue(old);
    removeStoredValue(`${old}.restart`);
    return Date.now() - startedAt < 60 * 60_000 ? { startedAt } : undefined;
};
