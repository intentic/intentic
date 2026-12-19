import { z } from "zod";

// A hosted sandbox's overlay build, since there's no host to run `ic sandbox rebuild` and watch.
// `hash` is the approved content's sha256; `log` is builder output, present above all for a failed RUN step.
export const HostedBuildStateSchema = z.object({
    state: z.enum(["building", "built", "failed"]),
    hash: z.string(),
    startedAt: z.string(),
    finishedAt: z.string().optional(),
    error: z.string().optional(),
    log: z.string().optional(),
});
export type HostedBuildState = z.infer<typeof HostedBuildStateSchema>;

// Largest overlay the platform will build; far past any real recipe, short of an abusive one.
export const HOSTED_OVERLAY_MAX_BYTES = 256 * 1024;

// The build in flight or last finished, null if never asked; `applied` is the hash last booted. The owner's page reads it
// (`hostedBuildStatus`), and a hosted sandbox reads its own (`hostedSelfBuild`).
export const HostedBuildStatusSchema = z.object({
    build: HostedBuildStateSchema.nullable(),
    applied: z.string().nullable(),
});
export type HostedBuildStatus = z.infer<typeof HostedBuildStatusSchema>;

/* A HOSTED SANDBOX CHANGING ITSELF (2026-12-19), the hosted counterpart of a connected device's `ic sandbox update` and
 * `ic sandbox rebuild`. The daemon asks once nothing a restart would cut is in flight (its update when quiet, its rebuild
 * when idle), under its connect token, so a hosted sandbox takes an update or an approved environment the way one on
 * its owner's own computer does, without a press. The platform holds every limit an owner's press meets: the owner's
 * standing, their hours, their build allowance, the state gate. */

// `update`: onto the image the platform offers today. A stock machine restarts onto it; one with an environment rebuilds
// that environment on it first (a build, then the swap). `rebuild`: build the approved environment and swap onto it, the
// content re-hashed against `hash` as for the owner's press.
export const HostedSelfChangeBodySchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("update") }),
    z.object({
        op: z.literal("rebuild"),
        hash: z.string().regex(/^[0-9a-f]{64}$/u),
        content: z.string().min(1).max(HOSTED_OVERLAY_MAX_BYTES),
    }),
]);
export type HostedSelfChangeBody = z.infer<typeof HostedSelfChangeBodySchema>;

// What happens next. `restart`: the machine is stopped and started on the new image within seconds of this answer.
// `build`: a build started (or one already finished for this recipe is reused), its state as `build`; the swap at its end
// restarts the sandbox, and `hostedSelfBuild` follows it.
export const HostedSelfChangedSchema = z.object({
    ok: z.literal(true),
    change: z.enum(["restart", "build"]),
    build: HostedBuildStateSchema.optional(),
});
export type HostedSelfChanged = z.infer<typeof HostedSelfChangedSchema>;
