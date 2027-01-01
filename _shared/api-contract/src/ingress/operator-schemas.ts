import { z } from "zod";

/* THE PLATFORM'S OPEN PROBLEMS (api admin/operator-problems.ts), for a sandbox its operator points at them: the shape of
   a "problem feed", which the Operations extension reads from any address that answers it. Nothing here names a person. */

export const OperatorProblemSchema = z.object({
    // Stands for one occurrence with `since`: a problem that closed and came back is told again.
    id: z.string(),
    // `info` is what can wait: listed, and counted by nobody.
    severity: z.enum(["danger", "warning", "info"]),
    title: z.string(),
    // The title in two pieces, for a list of many: what it is about, and what is wrong with it.
    subject: z.string().optional(),
    state: z.string().optional(),
    detail: z.string(),
    since: z.iso.datetime(),
});
export type OperatorProblem = z.infer<typeof OperatorProblemSchema>;

export const OperatorProblemsSchema = z.object({ problems: z.array(OperatorProblemSchema) });
