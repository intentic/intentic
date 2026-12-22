import { z } from "zod";

// What a CI fix agent's closing line says, kept per agent for the board: a step that is the owner's, or the commit it pushed
// itself. Split out of ci.ts (2026-12-22), which serves it as before.

// A step only a person can take, outside the repository, that a CI fix agent ended its turn on: a field in a store's
// dashboard, a secret's value, an account setting. No commit fixes such a failure, so the board shows the step on the
// failed run instead of reading the agent's turn as a fix (ci/owner-steps.ts).
export const CI_OWNER_STEP_MARK = "Owner step:";
// The line a fix agent that pushed its fix itself ends its turn on, followed by the commit it pushed: what the board says
// measures the fix (`CiMainFailure.pushed` on a main line, `CiRunsResponse.pushes` for every fix agent).
export const CI_PUSHED_MARK = "Pushed:";
export const CiOwnerStepSchema = z.object({
    conversationId: z.string().describe("The fix agent that said it: which run's failure it answers is in its id."),
    step: z.string().describe("What the owner has to do, and where, in the agent's own words."),
    at: z.number().describe("When the turn that said it ended, in milliseconds."),
});
export type CiOwnerStep = z.infer<typeof CiOwnerStepSchema>;
// A fix its agent pushed itself: its branch then holds nothing, so its card alone reads as a turn that changed nothing.
export const CiFixPushSchema = z.object({
    conversationId: z.string().describe("The fix agent that pushed it: which run's failure it answers is in its id."),
    sha: z.string().describe("The commit, as the agent named it. It may be another repository's, where the cause was."),
    at: z.number().describe("When the turn that pushed it ended, in milliseconds."),
});
export type CiFixPush = z.infer<typeof CiFixPushSchema>;
