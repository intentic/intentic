// The host GPU settings, apart from settings.ts for its size; settings.ts re-exports them for every reader.
import { z } from "zod";

/* THE HOST GPU, FOR A SANDBOX WHOSE GPU SWITCH IS ON (2026-11-03). On a Windows PC that GPU is the owner's display GPU,
   shared through WSL (/dev/dxg). Until 2026-11-03 the engine put its driver libraries on every process's library path,
   so 65 conversations' browsers and shells rendered on it unasked, and one GPU hang powered rog off. Now nothing uses it
   unless asked: `gpu-run <command>` runs one command with it (bin/gpu-run), and `shells: "all"` gives it to every
   command an agent runs. Read by the daemon (gpu/gpu-state.ts), which hands gpu-run what it needs in a state file. */
export const GpuShellsSchema = z.enum(["on-request", "all"]);
export const GpuSettingsSchema = z.object({
    shells: GpuShellsSchema.default("on-request").describe(
        "Which of an agent's commands may use this sandbox's GPU. `on-request` (the default): only a command run through `gpu-run`, so a browser, a test run or a build never lands on your display GPU by accident. `all`: every command an agent runs, as if each one went through gpu-run.",
    ),
});
export type GpuSettings = z.infer<typeof GpuSettingsSchema>;

// The longest sentence a pause carries.
export const GPU_PAUSE_MAX = 400;

// What the settings routes serve and take beside the choice: whether GPU work is paused. The daemon's own finding, kept on
// its history volume and never in settings.json (hosts/gpu/gpu-pause.ts): set when the computer this sandbox runs on
// reported a GPU reset while something in this sandbox had the GPU (hosts/gpu/host-crashes.ts, gpu-use.ts), and ended by
// the owner's "resume" press, which is a save of `gpu` without it. A sentence, so whoever reads it sees why.
export const ServedGpuSettingsSchema = GpuSettingsSchema.extend({
    pausedFor: z
        .string()
        .max(GPU_PAUSE_MAX)
        .optional()
        .describe(
            "Set by the sandbox when the computer it runs on reported that its GPU was reset or hung while something in this sandbox was using it, naming the event and what had the GPU: while it is set, gpu-run refuses, and every command runs without the GPU. Clear it once you have looked, to let agents use the GPU again.",
        ),
});

// The settings' `gpu` field, as settings.json holds it and as the routes serve it, described here so settings.ts holds
// one line for each.
const GPU_DESCRIPTION =
    "This sandbox's use of the host GPU, where its GPU switch is on: whether agents' commands get it only through gpu-run or all of them do, and whether GPU work is paused after the host reported a GPU reset.";
export const gpuSetting = GpuSettingsSchema.prefault({}).describe(GPU_DESCRIPTION);
export const servedGpuSetting = ServedGpuSettingsSchema.prefault({}).describe(GPU_DESCRIPTION);
