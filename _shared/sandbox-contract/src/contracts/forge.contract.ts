import { procedure } from "../protocol/route-meta.js";
import {
    ForgeAlertsResponseSchema,
    ForgeCloseParamSchema,
    ForgeCommentParamSchema,
    ForgeFileParamSchema,
    ForgeItemParamSchema,
    ForgeItemResponseSchema,
    ForgeItemsParamSchema,
    ForgeItemsResponseSchema,
    ForgeMergeParamSchema,
    ForgeMergeResponseSchema,
    ForgeReposResponseSchema,
} from "../schemas/forge.js";
import { FileDiffSchema } from "../schemas/history.js";
import { OkSchema } from "../schemas/shared.js";

// (2026-12-15) The issues and pull requests open on the workspace repositories' GitHub and GitLab remotes, through the
// connected account CI reads runs with, for the forge-inbox extension's backend (the Issues & PRs board): reads, and the
// writes a person presses there. The daemon decides nothing about them; each route re-resolves repo -> project and token
// per call, and a forge's refusal comes back in its own words. The writes reach neither a control token nor the panel
// token: a comment, a close or a merge lands where other people read, so it is a person's press through an extension
// that checked who pressed (its `api.caller`), never something a program on the box does by itself.
export const forgeContract = {
    repos: procedure
        .route({
            method: "GET",
            path: "/forge/repos",
            summary: "The repositories whose issues and pull requests can be read",
            description: "Every workspace repository whose remote lands on a connected GitHub or GitLab account, with the account's own login there.",
        })
        .output(ForgeReposResponseSchema),
    items: procedure
        .route({
            method: "POST",
            path: "/forge/items",
            summary: "A repository's open issues and pull requests",
            description:
                "Its open issues and pull requests (GitLab: merge requests), asked of the forge now: who opened each, its labels and assignees, and for a pull request its branches, whether it merges cleanly, where its review stands and its checks as one word.",
        })
        .input(ForgeItemsParamSchema)
        .output(ForgeItemsResponseSchema),
    item: procedure
        .route({
            method: "POST",
            path: "/forge/items/read",
            summary: "One issue or pull request whole",
            description: "Its description and comments, and for a pull request the files it changes with their line counts, asked of the forge now.",
        })
        .input(ForgeItemParamSchema)
        .output(ForgeItemResponseSchema),
    file: procedure
        .route({
            method: "POST",
            path: "/forge/pulls/file",
            summary: "One file a pull request changes, before and after",
            description:
                "The file whole as it was where the branch left its base and as the branch leaves it, asked of the forge now. A file too big to send twice comes as the forge's own patch of it, a binary one is only named so.",
        })
        .input(ForgeFileParamSchema)
        .output(FileDiffSchema),
    alerts: procedure
        .route({
            method: "POST",
            path: "/forge/alerts",
            summary: "A repository's open security alerts",
            description:
                "The malware and vulnerability alerts on its dependencies and the code scanning alerts on its default branch, asked of GitHub now. A repository whose scanners are switched off has none, and says which are off; one on GitLab has none.",
        })
        .input(ForgeItemsParamSchema)
        .output(ForgeAlertsResponseSchema),
    alertsOn: procedure
        .route({
            method: "POST",
            path: "/forge/alerts/on",
            summary: "Switch a repository's dependency alerts on",
            description: "Has GitHub watch its dependencies for known vulnerabilities and malware, as the connected account, which must administer it. Refused for a repository on GitLab.",
        })
        .meta({ control: "never", panel: false })
        .input(ForgeItemsParamSchema)
        .output(OkSchema),
    comment: procedure
        .route({ method: "POST", path: "/forge/items/comment", summary: "Comment on an issue or pull request", description: "Posts a comment as the connected account." })
        .meta({ control: "never", panel: false })
        .input(ForgeCommentParamSchema)
        .output(OkSchema),
    close: procedure
        .route({
            method: "POST",
            path: "/forge/items/close",
            summary: "Close an issue or pull request",
            description: "Closes it as the connected account, posting the comment first when one is given.",
        })
        .meta({ control: "never", panel: false })
        .input(ForgeCloseParamSchema)
        .output(OkSchema),
    reopen: procedure
        .route({ method: "POST", path: "/forge/items/reopen", summary: "Reopen an issue or pull request", description: "Reopens it as the connected account." })
        .meta({ control: "never", panel: false })
        .input(ForgeItemParamSchema)
        .output(OkSchema),
    merge: procedure
        .route({
            method: "POST",
            path: "/forge/pulls/merge",
            summary: "Merge a pull request",
            description:
                "Merges it as the connected account, held to the head commit the person saw when one is given. The forge's refusal (checks, reviews, conflicts, a branch that moved) comes back in its own words.",
        })
        .meta({ control: "never", panel: false })
        .input(ForgeMergeParamSchema)
        .output(ForgeMergeResponseSchema),
};
