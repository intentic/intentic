// The CI feed's frame parts that need nothing else from ci.ts, split out to keep that module one reading (2026-12-15) and
// served from its subpath as before (re-exported there); the `item` frame is only ever read inside the feed's union.
import { z } from "zod";

// (2026-11-26) What the forge said of one failed job (`failed` on its `job` frame), for main's fix agent in the pipelines
// extension: the forge's id for it, which its log is read by (POST /ci/jobs/log), the step it failed in first and every
// step it failed in where the forge names steps, the forge's reason (GitLab's `failure_reason`; on GitHub, why a job it
// reports as cancelled failed after all: `timed_out` or `runner_unavailable`), what set its run off where the core knows,
// its check run annotations where they were read, and the runner that ran it.
export const CiJobFailureSchema = z.object({
    jobId: z.number(),
    step: z.string().optional(),
    steps: z.array(z.string()).optional(),
    reason: z.string().optional(),
    trigger: z.string().optional(),
    annotations: z.array(z.string()).optional(),
    runner: z.string().optional(),
});
export type CiJobFailure = z.infer<typeof CiJobFailureSchema>;

// (2026-12-15) An issue or a pull request (merge request) that moved on a workspace repository's forge, as its webhook
// said: opened, closed, commented on, reviewed, pushed to. A nudge only: the delivery's words are never carried, and a
// reader asks the forge itself (POST /forge/items) what the item says now. `host` is ci.ts's `CiHostSchema`, spelled
// here because ci.ts imports this module.
export const CiItemFrameSchema = z.object({
    kind: z.literal("item"),
    repo: z.string(),
    host: z.enum(["github", "gitlab"]),
    project: z.string(),
    item: z.enum(["issue", "pull"]),
    number: z.number().int().positive().optional(),
    // The forge's own word for what happened (`opened`, `closed`, `created`, `synchronize`, GitLab's `open`, `update`…).
    action: z.string().optional(),
});
