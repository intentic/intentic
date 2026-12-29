import { TurnProfileSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";

// A job file is read back by a later daemon, so it is validated, never trusted. `turn` holds the opening turn's profile.
export const JobFileSchema = z.object({
    id: z.string(),
    conversationId: z.string(),
    command: z.string(),
    label: z.string(),
    session: z.string(),
    startedAt: z.number(),
    turn: TurnProfileSchema,
    // The SDK's background task id, the one the model knows the job by.
    shellId: z.string().optional(),
    // Whether its completion was handed to a watch; a restored unadopted job is adopted at boot.
    adopted: z.boolean().optional(),
    // Handed to that watch by a turn that was cut off rather than one that ended (background-jobs.ts JobRecord.cut).
    cut: z.boolean().optional(),
    // Left running for the person instead (job-fates.ts); never adopted, restart or not.
    handed: z.boolean().optional(),
    kept: z.string().optional(),
    ports: z.array(z.number().int()).optional(),
    // The watch it was handed to, which a stop disarms before it ends the job.
    watch: z.string().optional(),
    // A foreground call that ran past its time and was filed as a job then (background-jobs.ts fileOverrunCommand).
    overran: z.boolean().optional(),
});
