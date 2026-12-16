import { procedure } from "../protocol/route-meta.js";
import { GitPushesSchema } from "../schemas/git/git-pushes.js";
import { GitViewQuerySchema } from "../schemas/git/git-view.js";

// Every copy's last push (schemas/git/git-pushes.ts), spread into `gitContract` under its own key (`git.pushes`); a file
// of its own so the git contract stays readable.
export const gitPushesContract = {
    pushes: procedure
        .route({
            method: "GET",
            path: "/git/pushes",
            summary: "Every copy's last push",
            description:
                "The last push of each repository in the shared workspace and in every conversation's copy or branch a push was sent from, running or settled, with what sent it: a Push pressed in a review, or backing up. Read it to find a push still going after a reload, or how one ended, without asking each repository in each copy. Kept in memory: a restart forgets them.",
        })
        .input(GitViewQuerySchema.optional())
        .output(GitPushesSchema),
};
