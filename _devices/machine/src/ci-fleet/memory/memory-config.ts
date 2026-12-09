import { z } from "zod";

// The memory guard's settings in /etc/intentic-ci/fleet.json (`memory`, memory-guard.ts). The ceiling: every container on
// the engine together may use its memory less a headroom, this share of it and never under `headroomMinGb` GiB, kept for
// the runner processes, the engine itself and the kernel (about 18 GiB of omen's 22 GB WSL VM). The guard: once the
// containers have spent `pressurePercent` of the time or more with every one of their processes waiting on memory (the
// kernel's "full" pressure over 10 seconds) for `pressureSeconds` straight, the largest container is killed.
export const MemoryConfigSchema = z.object({
    enabled: z.boolean().default(true),
    headroomPercent: z.number().min(0).max(90).default(15),
    headroomMinGb: z.number().min(0).default(3),
    // The swap the containers together may use. Swap a whole VM shares is what lets it page for minutes instead of
    // killing a process, so the containers get little of it.
    swapGb: z.number().min(0).default(1),
    // A busy engine under its ceiling reads 0 to 2; one paging in place at the ceiling read 60 to 98 for 36 minutes on
    // 2026-12-09. 40% for 20 s (the first setting) killed verify jobs at 43 and 49, which the kernel may well have ridden
    // out, so the guard waits for the stall that does not end on its own.
    pressurePercent: z.number().int().min(1).max(100).default(60),
    pressureSeconds: z.number().int().min(0).default(30),
});
export type MemoryConfig = z.infer<typeof MemoryConfigSchema>;
