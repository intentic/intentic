// forge: the issues and pull requests (GitLab: merge requests) open on the workspace repositories' GitHub and GitLab
// remotes, read and pressed through the connected account CI already reads runs with (capabilities/cli/git-access.ts
// forgeAccounts). The daemon only reads and passes a person's press along; what an item owes and the agent put on it are
// the forge-inbox extension's (_extensions/forge-inbox), which reads these through its `permissions.daemon`.
import { z } from "zod";
import { InputParametersSchema } from "../protocol/doors/input-parameters.js";
import { CiHostSchema } from "./ci.js";

// An issue, or a pull request (a merge request on GitLab): the two have one number space on GitHub, and their own on GitLab.
export const ForgeItemKindSchema = z.enum(["issue", "pull"]);
export type ForgeItemKind = z.infer<typeof ForgeItemKindSchema>;

// Re-resolves repo -> project + token on every call, as every CI route does: a stale screen cannot act on a repository the
// workspace no longer maps.
const repoField = z.string().describe("Which workspace repository. The project behind it is resolved fresh each call.");
const numberField = z.number().int().positive().describe("The item's number on its forge: GitHub's `#number`, GitLab's `!iid` or `#iid`.");

export const ForgeRepoSchema = z.object({
    repo: repoField,
    host: CiHostSchema.describe("Which forge it lives on."),
    project: z.string().describe("The project there, as that forge names it: owner/name on GitHub, the namespaced path on GitLab."),
    url: z.string().describe("The project's page on the forge."),
    login: z
        .string()
        .optional()
        .describe("The connected account's own login on that forge: what it wrote is the owner's, the rest is somebody else's. Absent when the forge would not say."),
});
export type ForgeRepo = z.infer<typeof ForgeRepoSchema>;
export const ForgeReposResponseSchema = z.object({
    repos: z.array(ForgeRepoSchema).describe("Every workspace repository whose remote lands on a connected GitHub or GitLab account."),
});

const itemFields = {
    number: numberField,
    title: z.string().describe("Its title, as its author wrote it."),
    url: z.string().describe("Its page on the forge."),
    author: z.string().optional().describe("Who opened it, by login. Absent for a deleted account."),
    bot: z.literal(true).optional().describe("GitHub says its author is an app, not a person. Absent for a person, and on GitLab, which does not say."),
    association: z
        .string()
        .optional()
        .describe("GitHub's word for how its author relates to the repository (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, FIRST_TIME_CONTRIBUTOR, NONE). Absent on GitLab."),
    labels: z.array(z.string()).describe("Its labels, by name."),
    assignees: z.array(z.string()).describe("Who it is assigned to, by login."),
    createdAt: z.number().describe("When it was opened, in milliseconds."),
    updatedAt: z.number().describe("When it last moved, in milliseconds."),
    comments: z.number().int().nonnegative().describe("How many comments it has, a forge's own notes about it left out."),
    body: z.string().describe("Its description as its author wrote it, empty when there is none."),
    parameters: InputParametersSchema.optional().describe(
        "What it came in as: its author's account by number, the fork its branch is on, the repository. An agent starts on none a block stands on.",
    ),
};

export const ForgeIssueSchema = z.object(itemFields);
export type ForgeIssue = z.infer<typeof ForgeIssueSchema>;

// Every check on the head commit collapsed onto one word: GitHub's status check rollup, GitLab's head pipeline.
export const ForgeChecksSchema = z.enum(["success", "failure", "pending", "none"]);
export type ForgeChecks = z.infer<typeof ForgeChecksSchema>;
export const ForgeMergeableSchema = z.enum(["mergeable", "conflicting", "unknown"]);
export type ForgeMergeable = z.infer<typeof ForgeMergeableSchema>;
// Where its review stands: approved, changes asked for, a review the rules still require, or nothing asked.
export const ForgeReviewSchema = z.enum(["approved", "changes-requested", "required", "none"]);
export type ForgeReview = z.infer<typeof ForgeReviewSchema>;

export const ForgePullSchema = z.object({
    ...itemFields,
    draft: z.boolean().describe("Whether its author marked it a draft, not ready to merge."),
    head: z.string().describe("The branch it merges from."),
    base: z.string().describe("The branch it merges into."),
    headSha: z.string().describe("The commit at the head of its branch, which its checks ran on and a merge is held to."),
    mergeable: ForgeMergeableSchema.describe("Whether the forge says it merges cleanly; unknown while the forge is still working it out."),
    mergeState: z
        .string()
        .optional()
        .describe("The forge's own word on what stands between it and a merge (GitHub's merge state status, GitLab's detailed merge status), lowercased."),
    review: ForgeReviewSchema.describe("Where its review stands."),
    reviewers: z.array(z.string()).describe("The people asked to review it who have not yet, by login; a team asked is left out."),
    checks: ForgeChecksSchema.describe("Every check on its head commit as one word."),
});
export type ForgePull = z.infer<typeof ForgePullSchema>;

export const ForgeItemsParamSchema = z.object({ repo: repoField });
export const ForgeItemsResponseSchema = z.object({
    issues: z.array(ForgeIssueSchema).describe("Its open issues, most recently moved first."),
    pulls: z.array(ForgePullSchema).describe("Its open pull requests (GitLab: merge requests), most recently moved first."),
    truncated: z.boolean().describe("Whether more were open than one read lists: the oldest-moved are the ones left out."),
});
export type ForgeItemsResponse = z.infer<typeof ForgeItemsResponseSchema>;

// (2026-12-22) What GitHub's own scanners say of a repository's default branch: a dependency reported as malware, one
// with a known vulnerability (both Dependabot's), and what a code scanner flags (CodeQL, Scorecard, whatever uploads
// SARIF). Named as GitHub's page of each list is (`/security/<kind>`).
export const ForgeAlertKindSchema = z.enum(["malware", "dependabot", "code-scanning"]);
export type ForgeAlertKind = z.infer<typeof ForgeAlertKindSchema>;
export const ForgeAlertSeveritySchema = z.enum(["critical", "high", "medium", "low"]);
export type ForgeAlertSeverity = z.infer<typeof ForgeAlertSeveritySchema>;
export const ForgeAlertSchema = z.object({
    kind: ForgeAlertKindSchema.describe("Which scanner's list it is on."),
    number: z.number().int().positive().describe("Its number on that list, which is not an issue's number."),
    rule: z.string().describe("What it is about: the scanner's rule, or for a dependency the package."),
    title: z.string().optional().describe("What is wrong in a few plain words, for a code scanning alert whose scanner says it. A dependency's is its package."),
    severity: ForgeAlertSeveritySchema.describe("How bad the scanner says it is."),
    message: z.string().describe("The scanner's one line on this place, or the advisory's summary."),
    path: z.string().optional().describe("The file it points at: for a dependency, the manifest or lockfile that names the package."),
    line: z.number().int().positive().optional().describe("The line in that file, where it names one."),
    fixedIn: z.string().optional().describe("For a vulnerable dependency, the first version without it. Absent while none is published."),
    dev: z.boolean().optional().describe("True for a dependency only development uses."),
    url: z.string().describe("Its page on the forge."),
});
export type ForgeAlert = z.infer<typeof ForgeAlertSchema>;
export const ForgeAlertsResponseSchema = z.object({
    alerts: z.array(ForgeAlertSchema).describe("Its open alerts, oldest first. Empty where the scanners are switched off, and always on GitLab."),
    off: z
        .array(ForgeAlertKindSchema)
        .optional()
        .describe("The lists switched off for it on GitHub, which is not the same as an empty one. Named only where the connected account administers the repository, so may switch them on."),
});
export type ForgeAlertsResponse = z.infer<typeof ForgeAlertsResponseSchema>;

export const ForgeItemParamSchema = z.object({
    repo: repoField,
    kind: ForgeItemKindSchema.describe("An issue or a pull request."),
    number: numberField,
});
export type ForgeItemParam = z.infer<typeof ForgeItemParamSchema>;

export const ForgeCommentSchema = z.object({
    author: z.string().optional().describe("Who wrote it, by login. Absent for a deleted account."),
    association: z.string().optional().describe("GitHub's word for how its author relates to the repository. Absent on GitLab."),
    body: z.string().describe("What it says, as its author wrote it."),
    createdAt: z.number().describe("When it was written, in milliseconds."),
    url: z.string().optional().describe("Its own link on the forge, where it has one."),
    parameters: InputParametersSchema.optional().describe("Who wrote it, by the account's number."),
});
export type ForgeComment = z.infer<typeof ForgeCommentSchema>;

export const ForgeDiffFileSchema = z.object({
    path: z.string().describe("The file, as it is after the change."),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    status: z.string().optional().describe("The forge's word for what happened to it (added, modified, removed, renamed)."),
    was: z.string().optional().describe("What it was called before the change, for one it renamed."),
});
export const ForgeDiffStatSchema = z.object({
    files: z.number().int().nonnegative().describe("How many files it changes."),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    changed: z.array(ForgeDiffFileSchema).describe("Each file it changes, as far as one read lists them."),
    from: z.string().optional().describe("The commit its branch left the base at, which its changes are counted from. Absent when the forge would not say."),
    to: z.string().optional().describe("The commit at the head of its branch, which its changes run up to. Absent when the forge would not say."),
});
export type ForgeDiffStat = z.infer<typeof ForgeDiffStatSchema>;

export const ForgeItemResponseSchema = z.object({
    state: z.enum(["open", "closed", "merged"]).describe("Where it stands on the forge now."),
    body: z.string().describe("Its description as its author wrote it."),
    comments: z.array(ForgeCommentSchema).describe("Its comments, oldest first, a forge's own notes about it left out; at most one read's worth."),
    diff: ForgeDiffStatSchema.optional().describe("What a pull request changes, file by file. Absent for an issue."),
});
export type ForgeItemResponse = z.infer<typeof ForgeItemResponseSchema>;

// A file's address inside a repository. A `..` in it would leave the repository's own part of the forge's API, which is
// asked with the owner's token.
const pathInRepo = z
    .string()
    .min(1)
    .refine((path) => path.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "a path inside the repository");
const commitField = z.string().regex(/^[0-9a-f]{7,64}$/, "a commit's id");

export const ForgeFileParamSchema = z.object({
    repo: repoField,
    number: numberField,
    path: pathInRepo.describe("The file, as the pull request leaves it."),
    was: pathInRepo.optional().describe("What it was called before, for one the pull request renames."),
    status: z.string().optional().describe("What happened to it, as its row in `changed` says: an added file has no before, a removed one no after."),
    from: commitField.describe("The commit the changes are counted from: `from` on the pull request's `diff`."),
    to: commitField.describe("The commit they run up to: `to` on the pull request's `diff`."),
});
export type ForgeFileParam = z.infer<typeof ForgeFileParamSchema>;

// A comment's or a closing note's words: GitHub refuses past 65 536 characters.
const FORGE_COMMENT_MAX = 65_536;

export const ForgeCommentParamSchema = ForgeItemParamSchema.extend({
    body: z.string().min(1).max(FORGE_COMMENT_MAX).describe("What the comment says, posted as the connected account."),
});
export const ForgeCloseParamSchema = ForgeItemParamSchema.extend({
    comment: z.string().min(1).max(FORGE_COMMENT_MAX).optional().describe("A comment posted just before it is closed."),
});
export const ForgeMergeParamSchema = z.object({
    repo: repoField,
    number: numberField,
    sha: z.string().optional().describe("The head commit the person saw: the forge refuses the merge if the branch moved since."),
    method: z.enum(["merge", "squash", "rebase"]).optional().describe("How to merge it; the repository's own default when absent."),
});
export const ForgeMergeResponseSchema = z.object({
    merged: z.boolean().describe("Whether the forge merged it."),
    sha: z.string().optional().describe("The commit the merge made, where the forge says."),
    message: z.string().optional().describe("The forge's own words about the merge."),
});
export type ForgeMergeResponse = z.infer<typeof ForgeMergeResponseSchema>;
