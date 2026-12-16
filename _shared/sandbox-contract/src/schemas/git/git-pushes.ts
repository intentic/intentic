import { z } from "zod";
import { PushRunSchema } from "./git.js";
import { GitViewSchema } from "./git-view.js";

// Every copy's last push, as the sandbox holds them: the shared tree's and each conversation's copy or branch it has served
// a push in, so a page that reloaded, or another one, finds a push still going or how one ended.
export const GitPushesSchema = z.object({
    pushes: z
        .array(
            z.object({
                view: GitViewSchema.optional().describe("The copy it was pushed from; absent for the shared workspace."),
                run: PushRunSchema,
            }),
        )
        .describe("The last push of each repository in each copy, running or settled; one only until that repository's next push."),
});
export type GitPushes = z.infer<typeof GitPushesSchema>;
