import { z } from "zod";

// WHETHER THE WORK IS BACKED UP, per repository of the main tree: the one question a person who never pushes has about
// a remote. The daemon keeps it (git/remote/backup/backup-status.ts) from what it already knows: the branch's position against
// the branch it tracks, the push runs (git/ops/push-run.ts) however they were started, what following the remote met
// (git/remote/follow-origin.ts) and what the secret check held (git/remote/backup/backup-secrets.ts). Nothing here is stored:
// a problem is what the last attempt met, and a restart attempts again and finds it again.

// Why the work is not on the remote, in the person's terms rather than git's. Each kind asks one thing of somebody, and
// the editor offers that one thing (features/workspace/changes/backup/).
export const BackupProblemKindSchema = z.enum([
    // The remote has versions this sandbox has not, and they could not be brought in by themselves (a push refused as
    // non-fast-forward while following the remote is off or has not caught up yet).
    "remote-ahead",
    // The remote's versions and the ones saved here change the same lines: following the remote stopped short of a merge.
    "remote-clash",
    // This repository's own pre-push check refused what would be sent.
    "hook",
    // The remote did not accept the credential, or none reached it: somebody has to connect or reconnect an account.
    "auth",
    // The branch takes changes only through a pull request (GitHub's rulesets and protected branches, GitLab's).
    "protected",
    // A file in what would be sent is over the host's size limit.
    "too-large",
    // What would be sent looks like it holds a password, token or key, so it was held here and never sent.
    "secret",
    // The remote could not be reached at all: network, DNS, the host down.
    "unreachable",
    // Anything git said that none of the above reads.
    "other",
]);
export type BackupProblemKind = z.infer<typeof BackupProblemKindSchema>;

// One place the secret check found something that looks like a credential. Never the value, not even a part of it.
export const SecretFindingSchema = z.object({
    path: z.string().describe("The file, relative to the repository root."),
    line: z.number().int().positive().optional().describe("The line in the file as it would be sent, when the finding has one."),
    rule: z.string().describe("What it looks like, in a few words: `GitHub token`, `private key`, `.env file`."),
    commit: z.string().optional().describe("The commit that brings it, abbreviated, when it came in a saved version."),
});
export type SecretFinding = z.infer<typeof SecretFindingSchema>;

export const BackupProblemSchema = z.object({
    kind: BackupProblemKindSchema,
    reason: z.string().describe("What stopped it, in the words of whoever refused (git, the hook, the host), one line."),
    command: z.string().optional().describe("The command that ran, when one did."),
    output: z.string().optional().describe("The end of what it printed, for whoever wants the detail."),
    paths: z.array(z.string()).optional().describe("Files the problem is about: the clashing ones, the oversized ones."),
    findings: z.array(SecretFindingSchema).optional().describe("For `secret`: what the check found, without any value."),
    host: z.string().optional().describe("For `auth`: the host whose account has to be connected, such as github.com."),
    since: z.number().describe("When this problem was first met (ms epoch); the same problem met again keeps it."),
    at: z.number().describe("When it was last met (ms epoch)."),
    fixing: z
        .object({
            conversation: z.string().describe("The conversation working on it."),
            at: z.number().describe("When it was handed over (ms epoch)."),
        })
        .optional()
        .describe("An agent the sandbox handed this problem to by itself. Each problem is handed over once; met again after that, it waits for a person."),
    handedOver: z.boolean().optional().describe("Whether the one automatic hand-over to an agent was already spent on this problem."),
});
export type BackupProblem = z.infer<typeof BackupProblemSchema>;

// Where a repository's saved versions go: straight onto the branch it tracks, or onto a review branch with a pull
// request into it (settings `backupDestination`).
export const BackupDestinationSchema = z.enum(["branch", "pull-request"]);
export type BackupDestination = z.infer<typeof BackupDestinationSchema>;

export const BackupStateSchema = z.enum([
    // Everything saved here is on the remote.
    "backed-up",
    // Saved versions are waiting a moment to go (the sandbox sends once the repository has been quiet briefly).
    "waiting",
    // A push is going now.
    "sending",
    // It did not go, and `problem` says why.
    "problem",
    // The repository has no remote at all: there is nowhere to back up to until one is connected.
    "no-remote",
    // The branch has never been sent to the remote, and this sandbox does not publish branches by itself.
    "not-published",
    // This sandbox does not back up by itself (hands-on without the back-up rule) and versions are waiting for a press.
    "manual",
]);
export type BackupState = z.infer<typeof BackupStateSchema>;

export const PullRequestRefSchema = z.object({
    url: z.string().describe("Where to open it."),
    number: z.number().int().positive().optional().describe("Its number on the host, when the host was asked."),
    branch: z.string().describe("The review branch it is opened from."),
    base: z.string().describe("The branch it asks to go into."),
    opened: z.boolean().describe("Whether it exists on the host; false means `url` is the page that opens one."),
});
export type PullRequestRef = z.infer<typeof PullRequestRefSchema>;

export const RepoBackupSchema = z.object({
    repo: z.string().describe("The repository, the same id the git routes take."),
    state: BackupStateSchema,
    branch: z.string().optional().describe("The checked-out branch; absent on a detached HEAD."),
    remote: z.string().optional().describe("The remote it backs up to, by name."),
    upstream: z.string().optional().describe("The remote branch it tracks, such as origin/main."),
    head: z.string().optional().describe("The commit the branch pointed at when this status was read: what `backupAllow` lets go through."),
    ahead: z.number().int().nonnegative().describe("Saved versions here that the remote has not got."),
    behind: z.number().int().nonnegative().describe("Versions on the remote not here yet, as of the last fetch."),
    destination: BackupDestinationSchema,
    pullRequest: PullRequestRefSchema.optional().describe("With `pull-request`: the review branch's pull request."),
    lastBackedUpAt: z.number().optional().describe("When a push of this repository last went (ms epoch), since the daemon started."),
    problem: BackupProblemSchema.optional(),
});
export type RepoBackup = z.infer<typeof RepoBackupSchema>;

export const BackupStatusSchema = z.object({
    automatic: z.boolean().describe("Whether this sandbox backs up by itself: hands-off, or the back-up rule switched on."),
    repos: z.array(RepoBackupSchema),
});
export type BackupStatus = z.infer<typeof BackupStatusSchema>;

/** What of a sandbox no remote has: each repository without one, or whose branch was never sent, `root` being the
 *  workspace itself with the sandbox's own settings. Empty where git is the copy outside the computer. Work that waits or
 *  was refused is not named: the remote has what came before it, and its own problem says the rest. A checkout on no
 *  branch is somebody else's commit, not work made here. Pure. */
export const notOnGit = ({ repos }: Pick<BackupStatus, "repos">): string[] => {
    const only = repos.filter(({ state, branch }) => state === "no-remote" || (state === "not-published" && branch !== undefined)).map(({ repo }) => repo);
    return repos.some(({ repo }) => repo === "root") ? only : ["root", ...only];
};

export const BackupNowSchema = z.object({
    repo: z.string().min(1).optional().describe("One repository; leave it out for every repository of the main tree."),
});

// "It is not a secret": lets what the secret check held go, up to the commit it was shown on. A later commit that brings
// something new is checked again.
export const BackupAllowSchema = z.object({
    repo: z.string().min(1).describe("The repository whose held push to let go."),
    through: z.string().min(4).describe("The commit (the branch's tip when the finding was shown) everything up to which may be sent."),
});
