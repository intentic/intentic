import type { BackupProblem, BackupProblemKind } from "../schemas/git/backup.js";

// WHAT FIXED LOOKS LIKE, for a git failure in the owner's own checkout: the goals of the editor's Fix with agent briefs
// (models/changes/gitFixes.ts) and of the backup problems the daemon hands an agent by itself while the sandbox runs
// hands-off (conversations/land/settle/backup-handover.ts), in one place so a press and the hand-over never ask for
// different things. The words are the agent's, so they are English, like every brief composed for one.

/** Bring a branch level with the one it tracks, both sides' work kept. */
export const LEVEL_WITH_UPSTREAM =
    `Bring this repository level with its upstream: fetch, then replay my local commits onto it (rebase, unless this repository's history shows it merges instead), ` +
    `resolving each conflict by reading both sides and keeping what each side meant. Run this repository's own checks over what you touched.`;

/** A pull, or the pull half of a sync, that git refused; `push` when the sync pressed meant to push as well. */
export const syncGoal = (push: boolean): string => (push ? `${LEVEL_WITH_UPSTREAM} Then push, as the sync I pressed meant to.` : LEVEL_WITH_UPSTREAM);

/** Said of a refused push whose branch takes changes only through a pull request. */
export const PULL_REQUEST_FACT = `The remote takes changes on this branch only through a pull request.`;

/** A push that settled refused: through a pull request when the branch takes changes only that way, else the cause dealt with. */
export const pushGoal = (viaPullRequest: boolean): string =>
    viaPullRequest
        ? `Do not try to get around the rule. Push my unpushed commits to a new branch named for what they do, open a pull request from it into the branch I was pushing to, and give me its link. ` +
          `Then put my local branch back level with its upstream, so the commits are not counted as unpushed twice; keep every commit reachable from the new branch.`
        : `Find out why the push was refused and deal with the cause. If this repository's own hook refused it, fix what the hook found, commit the fix, and push again. ` +
          `If the remote is ahead: ${LEVEL_WITH_UPSTREAM} Then push again. ` +
          `If a credential is missing or wrong, tell me which account to connect rather than guessing at one.`;

/** `remote-clash`: the remote's versions and the ones saved here change the same lines. */
export const REMOTE_CLASH_GOAL = `The remote has changes on this branch that clash with the ones saved here. ${LEVEL_WITH_UPSTREAM} Then push.`;

/** `remote-ahead`: the remote moved on and following it did not bring its versions in. */
export const REMOTE_AHEAD_GOAL = `The remote has versions of this branch that are not here yet. ${LEVEL_WITH_UPSTREAM} Then push.`;

/** `too-large`: a file in what would be sent is over the host's size limit. */
export const TOO_LARGE_GOAL =
    `A file in the commits that are not on the remote yet is over the host's size limit. Find it (\`git rev-list --objects @{upstream}..HEAD | git cat-file --batch-check='%(objectsize) %(rest)'\` lists what those commits carry, with sizes), ` +
    `then take it out of those commits: move it into a folder this repository ignores, or into Git LFS if this repository already uses it (a \`filter=lfs\` line in \`.gitattributes\`). ` +
    `Keep the file itself on disk. Rewrite only the commits that are not on the remote yet, never one it already has, and never force-push. Then push.`;

/** `hook`: this repository's own pre-push check refused what would be sent. */
export const HOOK_GOAL =
    `This repository's own pre-push check refused what would be sent. Run that check yourself, fix what it found, commit the fix, and push again. ` +
    `Never skip the check (no --no-verify).`;

/** `other` with no push behind it (a detached HEAD, say): what keeps the work from going at all. */
export const NOTHING_SENDABLE_GOAL =
    `Find out what keeps the versions saved here from reaching the remote, and deal with the cause. If no branch is checked out (a detached HEAD), ` +
    `put the commits made there onto the branch this repository works on, check that branch out, and push it.`;

// The problems an agent can settle by itself. Not `auth` (a person connects or reconnects an account), `secret` (a person
// decides whether it is one), `protected` (the backup goes through a pull request instead) or `unreachable` (the sandbox
// tries again by itself).
const AGENT_KINDS: ReadonlySet<BackupProblemKind> = new Set(["remote-ahead", "remote-clash", "hook", "too-large", "other"]);

/** Whether a backup problem of this kind is one the sandbox may hand to an agent while it runs hands-off. */
export const handedToAgent = (kind: BackupProblemKind): boolean => AGENT_KINDS.has(kind);

/** What fixed looks like for a backup problem handed to an agent. */
export const backupFixGoal = (problem: Pick<BackupProblem, "kind" | "command">): string => {
    switch (problem.kind) {
        case "remote-clash":
            return REMOTE_CLASH_GOAL;
        case "remote-ahead":
            return REMOTE_AHEAD_GOAL;
        case "too-large":
            return TOO_LARGE_GOAL;
        case "hook":
            return HOOK_GOAL;
        case "protected":
            return pushGoal(true);
        default:
            return problem.command === undefined ? NOTHING_SENDABLE_GOAL : pushGoal(false);
    }
};

// What each kind is, in a person's words, for the fix conversation's title: the board shows it to people who never push.
const PLAIN = {
    "remote-ahead": "the remote has newer changes",
    "remote-clash": "the remote has clashing changes",
    hook: "this project's own check refused it",
    auth: "an account has to be connected",
    protected: "the branch takes changes only through a review",
    "too-large": "a file is too large to back up",
    secret: "it looks like it holds a password or key",
    unreachable: "the remote could not be reached",
    other: "it could not be sent",
} as const satisfies Record<BackupProblemKind, string>;

// The longest title a conversation keeps (CONVERSATION_TITLE_MAX); the repository is cut before the words are.
const TITLE_MAX = 80;

/** The fix conversation's title: "Fix backup: the remote has clashing changes", with the repository unless it is the workspace's own. */
export const backupFixTitle = (repo: string, kind: BackupProblemKind): string => {
    const title = `Fix backup: ${PLAIN[kind]}`;
    return repo === `root` ? title : `${title} (${repo})`.slice(0, TITLE_MAX);
};

// A fence longer than any backtick run inside, so output quoting markdown cannot close it early.
const fence = (text: string): string => {
    const longest = Math.max(2, ...[...text.matchAll(/`+/gu)].map((run) => run[0].length));
    const ticks = "`".repeat(longest + 1);
    return `${ticks}\n${text}\n${ticks}`;
};

const OUTPUT_LINES = 80;

// The end of what git printed: a failure's cause is nearly always in its last lines.
const outputTail = (output: string): string => output.trimEnd().split("\n").slice(-OUTPUT_LINES).join("\n");

// Whose tree it is and who is watching: the owner's own checkout, a turn nobody watches, a person who does not know git.
// Pushing goes through `backup now`, which sends through the same checks every backup passes (the secret check among
// them) and the destination the sandbox is set to (a pull request where the branch takes only those).
const handOverRules = (repo: string): string =>
    [
        `You are working in the owner's own checkout, not a copy: its branch, commits and remote are the real ones. Nobody is watching this turn, and the person this sandbox works for does not write code or know git, so decide what you can yourself.`,
        `Never force-push, never rewrite or drop a commit the remote already has, and never discard uncommitted changes.`,
        `To push, run \`backup now --repo ${repo} --wait\` rather than \`git push\`: it sends through the checks every backup passes and says how it ended.`,
        `If fixing it needs a decision only the owner can make (which side of a clash wins where both cannot stand, going around a rule the remote enforces, an account to connect), stop there and end with one plain sentence saying what they need to decide, without git's words.`,
    ].join(" ");

const repoLine = (repo: string): string => (repo === `root` ? `Repository: the workspace's own repository (its root).` : `Repository: \`${repo}\``);

/**
 * The opening brief of the conversation the sandbox hands a backup problem to: what stopped the backup, the evidence as
 * the backup status holds it (the command, git's words, the end of its output, the files it is about), what fixed
 * looks like, and the rules of working unwatched in the owner's checkout.
 */
export const backupFixBrief = (repo: string, problem: Pick<BackupProblem, "kind" | "reason" | "command" | "output" | "paths">): string => {
    const output = problem.output === undefined ? `` : outputTail(problem.output);
    const reason = problem.reason.trim();
    const paths = problem.paths ?? [];
    return [
        `The sandbox could not back this repository up to its remote: ${PLAIN[problem.kind]}. Fix it, so the work is backed up.`,
        [
            repoLine(repo),
            ...(problem.command === undefined || problem.command === `` ? [] : [`Command: \`${problem.command}\``]),
            ...(paths.length === 0 ? [] : [`- Files it is about: ${paths.map((path) => `\`${path}\``).join(`, `)}`]),
        ].join(`\n`),
        // The reason is often the output's own last line; said twice, it reads as two problems.
        reason === `` || output.includes(reason) ? `` : `What it said:\n${fence(reason)}`,
        output === `` ? `` : `What it printed (the end):\n${fence(output)}`,
        backupFixGoal(problem),
        handOverRules(repo),
    ]
        .filter((part) => part !== ``)
        .join(`\n\n`);
};
