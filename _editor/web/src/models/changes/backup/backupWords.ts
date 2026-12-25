import type {
    BackupProblem,
    BackupProblemKind,
    BackupState,
    BackupStatus,
    PullRequestRef,
    RepoBackup,
    SecretFinding,
} from "@intentic/sandbox-contract/schemas/git/backup";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { t } from "@intentic/ui/i18n";
import type { Audience } from "../../../app/useAudience";
import { pushFix, syncFix } from "../gitFixes";
import type { AgentFix } from "../../fixes/agentFix";

// WHETHER THE WORK IS BACKED UP, SAID (schemas/git/backup.ts). The daemon keeps one status per repository; this turns it
// into the sentence a reader reads, in plain words for a maker and git's for a developer, and into the ONE thing each
// state asks for. Pure, so every surface (the restore points, the Changes panel's banner, the attention list) says the same.

/** The one press a repository's backup asks for; undefined when it asks for nothing. */
export type BackupAction =
    // Judgment only an agent can bring: the remote moved, a hook said no, a file is too big. The existing push and sync briefs.
    | { readonly kind: `fix`; readonly fix: AgentFix }
    // An agent the sandbox already handed it to: its conversation, instead of a second press racing it.
    | { readonly kind: `fixing`; readonly conversation: string }
    // The account has to be connected again; `capability` is the tile that signs in to that host, where there is one.
    | { readonly kind: `reconnect`; readonly host: string; readonly capability: `github` | `gitlab` | undefined }
    // The branch takes changes only through a pull request: switch where backups go, then send.
    | { readonly kind: `pull-request` }
    // The secret check held it: say it is not a secret (up to `through`, the tip it was shown on) or have it taken out.
    | { readonly kind: `secret`; readonly findings: readonly SecretFinding[]; readonly through: string | undefined; readonly takeOut: AgentFix }
    // The remote could not be reached: ask again.
    | { readonly kind: `retry` }
    // Nowhere to back up to: the Publish row.
    | { readonly kind: `publish` }
    // Waiting for a person's press: a sandbox that does not back up by itself, or a branch it does not publish by itself.
    | { readonly kind: `back-up` };

// The git host a capability signs in to, from the host the daemon named.
const capabilityOfHost = (host: string): `github` | `gitlab` | undefined => {
    if (/(^|\.|\/\/)github\.com\b/iu.test(host)) {
        return `github`;
    }
    return /(^|\.|\/\/)gitlab\.com\b/iu.test(host) ? `gitlab` : undefined;
};

// The problem as the push run the existing briefs read (gitFixes.ts pushFix): what ran, why not, what it printed.
const runOf = (repo: string, problem: BackupProblem): PushRun => ({
    status: `failed`,
    repo,
    command: problem.command ?? `git push`,
    output: problem.output ?? ``,
    reason: problem.reason,
    ...(problem.kind === `hook` ? { refusedBy: `hook` as const } : problem.kind === `remote-ahead` ? { refusedBy: `remote` as const } : {}),
});

/** What the agent sent to "Take it out" is asked: the credential out of the unsent commits, kept as a sandbox secret instead. */
const takeOutFix = (repo: RepoBackup, findings: readonly SecretFinding[]): AgentFix => ({
    title: t(`workspace.backup.takeOutTitle`, { repo: repo.repo }),
    repo: repo.repo,
    facts: findings.map(
        (finding) =>
            `\`${finding.path}${finding.line === undefined ? `` : `:${finding.line}`}\` looks like a ${finding.rule}${finding.commit === undefined ? `` : ` (commit ${finding.commit})`}`,
    ),
    // The words are the agent's, so they are English, like every brief the app composes for one (gitFixes.ts).
    goal:
        `The backup of this repository was held because what would be sent looks like it holds a credential. ` +
        `Take it out of the commits that are not on the remote yet: rewrite only those unpushed commits so none of them holds it, and leave every commit already on the remote as it is. ` +
        `Keep the value as a sandbox secret instead (the \`secrets\` command) and make the code read it from there. ` +
        `Never print the value, never force-push, and never rewrite a commit the remote already has. Then let the backup go.`,
    tree: `shared`,
});

/** The one press a repository's backup asks for, by its state and, for a problem, its kind. */
export const backupAction = (repo: RepoBackup): BackupAction | undefined => {
    if (repo.state === `no-remote`) {
        return { kind: `publish` };
    }
    if (repo.state === `manual` || repo.state === `not-published`) {
        return { kind: `back-up` };
    }
    const problem = repo.problem;
    if (repo.state !== `problem` || problem === undefined) {
        return undefined;
    }
    // Somebody is on it already; a second press would race them.
    if (problem.fixing !== undefined) {
        return { kind: `fixing`, conversation: problem.fixing.conversation };
    }
    const title = t(`workspace.backup.fixTitle`, { repo: repo.repo });
    switch (problem.kind) {
        case `remote-ahead`:
        case `remote-clash`:
            return { kind: `fix`, fix: syncFix({ repo: repo.repo, title, reason: problem.reason, push: true }) };
        case `hook`:
        case `too-large`:
        case `other`:
            return { kind: `fix`, fix: pushFix(title, runOf(repo.repo, problem)) };
        case `auth`: {
            const host = problem.host ?? ``;
            return { kind: `reconnect`, host, capability: capabilityOfHost(host) };
        }
        case `protected`:
            return { kind: `pull-request` };
        case `secret`: {
            const findings = problem.findings ?? [];
            return { kind: `secret`, findings, through: repo.head, takeOut: takeOutFix(repo, findings) };
        }
        case `unreachable`:
            return { kind: `retry` };
    }
};

// The names a developer's sentence uses, with a plain fallback where the daemon could not say one.
const upstreamOf = (repo: RepoBackup): string => repo.upstream ?? repo.remote ?? t(`workspace.backup.theRemote`);
const branchOf = (repo: RepoBackup): string => repo.branch ?? t(`workspace.backup.thisBranch`);
const hostOf = (repo: RepoBackup, problem: BackupProblem): string => problem.host ?? repo.remote ?? t(`workspace.backup.theRemote`);
const firstPath = (problem: BackupProblem): string | undefined => problem.paths?.[0];

type Sentence = (repo: RepoBackup, problem: BackupProblem) => string;

// One literal `t()` per sentence rather than a built key, so the catalogue check can see every word that ships.
const MAKER = {
    "remote-ahead": () => t(`workspace.backup.maker.remoteAhead`),
    "remote-clash": () => t(`workspace.backup.maker.remoteClash`),
    hook: () => t(`workspace.backup.maker.hook`),
    auth: (repo, problem) => t(`workspace.backup.maker.auth`, { host: hostOf(repo, problem) }),
    protected: () => t(`workspace.backup.maker.protected`),
    "too-large": (_repo, problem) => {
        const path = firstPath(problem);
        return path === undefined ? t(`workspace.backup.maker.tooLarge`) : t(`workspace.backup.maker.tooLargeFile`, { path });
    },
    secret: () => t(`workspace.backup.maker.secret`),
    unreachable: () => t(`workspace.backup.maker.unreachable`),
    other: () => t(`workspace.backup.maker.other`),
} satisfies Readonly<Record<BackupProblemKind, Sentence>>;

const DEVELOPER = {
    "remote-ahead": (repo) => t(`workspace.backup.developer.remoteAhead`, { upstream: upstreamOf(repo) }),
    "remote-clash": (repo) => t(`workspace.backup.developer.remoteClash`, { upstream: upstreamOf(repo), branch: branchOf(repo) }),
    hook: () => t(`workspace.backup.developer.hook`),
    auth: (repo, problem) => t(`workspace.backup.developer.auth`, { host: hostOf(repo, problem) }),
    protected: (repo) => t(`workspace.backup.developer.protected`, { branch: branchOf(repo) }),
    "too-large": (_repo, problem) => {
        const path = firstPath(problem);
        return path === undefined ? t(`workspace.backup.developer.tooLarge`) : t(`workspace.backup.developer.tooLargeFile`, { path });
    },
    secret: () => t(`workspace.backup.developer.secret`),
    unreachable: (repo) => t(`workspace.backup.developer.unreachable`, { remote: repo.remote ?? t(`workspace.backup.theRemote`) }),
    other: () => t(`workspace.backup.developer.other`),
} satisfies Readonly<Record<BackupProblemKind, Sentence>>;

/**
 * The press that sends a protected branch's work through review: a maker sends it for review, a developer as a pull
 * request (BackupAction's `pull-request`).
 */
export const sendForReviewLabel = (audience: Audience): string =>
    audience === `maker` ? t(`workspace.backup.maker.sendForReview`) : t(`workspace.backup.sendAsPullRequest`);

/**
 * The review link's words while backups go through review: one opened reads as waiting for review to a maker and as
 * the pull request (by its number, else its branch) to a developer; one not opened yet asks for it.
 */
export const reviewLinkLabel = (review: PullRequestRef, audience: Audience): string => {
    if (audience === `maker`) {
        if (!review.opened) {
            return t(`workspace.backup.maker.askForReview`);
        }
        return review.number === undefined ? t(`workspace.backup.maker.inReview`) : t(`workspace.backup.maker.inReviewNumber`, { number: review.number });
    }
    if (!review.opened) {
        return t(`workspace.backup.openPullRequest`);
    }
    return review.number === undefined ? t(`workspace.backup.reviewBranch`, { branch: review.branch }) : t(`workspace.backup.pullRequest`, { number: review.number });
};

/** Why the work did not go, in one sentence, for this reader. */
export const problemSentence = (repo: RepoBackup, problem: BackupProblem, audience: Audience): string =>
    (audience === `maker` ? MAKER : DEVELOPER)[problem.kind](repo, problem);

type StateSentence = (repo: RepoBackup, clean: boolean) => string;

// Where a repository's versions stand, per state; `problem` says its problem's own sentence (problemSentence).
const MAKER_STATE = {
    problem: (repo) => (repo.problem === undefined ? t(`workspace.backup.maker.other`) : MAKER[repo.problem.kind](repo, repo.problem)),
    "backed-up": (_repo, clean) => (clean ? t(`workspace.backup.maker.backedUpAll`) : t(`workspace.backup.maker.backedUp`)),
    waiting: () => t(`workspace.backup.maker.waiting`),
    sending: () => t(`workspace.backup.maker.sending`),
    "no-remote": () => t(`workspace.backup.maker.noRemote`),
    "not-published": () => t(`workspace.backup.maker.notPublished`),
    manual: (repo) => t(`workspace.backup.maker.manual`, { count: repo.ahead }, repo.ahead),
} satisfies Readonly<Record<BackupState, StateSentence>>;

const DEVELOPER_STATE = {
    problem: (repo) => (repo.problem === undefined ? t(`workspace.backup.developer.other`) : DEVELOPER[repo.problem.kind](repo, repo.problem)),
    "backed-up": (_repo, clean) => (clean ? t(`workspace.backup.developer.backedUpAll`) : t(`workspace.backup.developer.backedUp`)),
    waiting: () => t(`workspace.backup.developer.waiting`),
    sending: () => t(`workspace.backup.developer.sending`),
    "no-remote": () => t(`workspace.backup.developer.noRemote`),
    "not-published": () => t(`workspace.backup.developer.notPublished`),
    manual: (repo) => t(`workspace.backup.developer.manual`, { count: repo.ahead }, repo.ahead),
} satisfies Readonly<Record<BackupState, StateSentence>>;

/** One repository's state as one sentence: a problem's own, otherwise where its versions stand. */
const repoLine = (repo: RepoBackup, audience: Audience, clean = true): string =>
    (audience === `maker` ? MAKER_STATE : DEVELOPER_STATE)[repo.state](repo, clean);

/** One line of the backup status over History: one repository's problem, or the state of all of them together. */
export interface BackupLine {
    // The repository a line is about, which its press is on; for the line that speaks for every repository, the speaker.
    readonly repo: string;
    // Whether the line says which repository: only beside others.
    readonly named: boolean;
    readonly state: BackupState;
    readonly text: string;
    readonly action: BackupAction | undefined;
    readonly problem: BackupProblem | undefined;
    // With the pull-request destination: where the review is, or where one opens.
    readonly pullRequest: PullRequestRef | undefined;
}

// Which repository speaks for all of them when none has a problem: the one furthest from backed up.
const LEAST_DONE: readonly BackupState[] = [`sending`, `waiting`, `not-published`, `manual`, `backed-up`];

const lineOf = (repo: RepoBackup, audience: Audience, clean: boolean, named: boolean): BackupLine => ({
    repo: repo.repo,
    named,
    state: repo.state,
    text: repoLine(repo, audience, clean),
    action: backupAction(repo),
    problem: repo.problem,
    pullRequest: repo.destination === `pull-request` ? repo.pullRequest : undefined,
});

/**
 * The backup status: one line per repository with a problem, or else one line for them all. `clean` is whether
 * nothing is waiting to be saved, which decides whether "everything" is true. Empty when there is nothing the panel
 * should say: an unknown status, or a sandbox that does not back up by itself, where the Back up press says it.
 * `pressed` names repositories whose problem a press already reports (a push a person pressed), so it is said once.
 */
export const backupLines = (
    status: BackupStatus | undefined,
    audience: Audience,
    options: { readonly clean: boolean; readonly pressed?: ReadonlySet<string> },
): readonly BackupLine[] => {
    if (status === undefined || status.repos.length === 0) {
        return [];
    }
    const pressed = options.pressed ?? new Set<string>();
    // Named by repository only beside another that backs up somewhere: a scratch repository with no remote is not one.
    const several = status.repos.filter((repo) => repo.state !== `no-remote`).length > 1;
    const problems = status.repos.filter((repo) => repo.state === `problem` && !pressed.has(repo.repo));
    if (problems.length > 0) {
        return problems.map((repo) => lineOf(repo, audience, options.clean, several));
    }
    // A repository with nowhere to go is only news when none has anywhere: a scratch repository beside the project is not.
    const reachable = status.repos.filter((repo) => repo.state !== `no-remote`);
    if (reachable.length === 0) {
        return [lineOf(status.repos[0]!, audience, options.clean, false)];
    }
    if (!status.automatic) {
        return [];
    }
    const [speaker] = reachable.toSorted((left, right) => LEAST_DONE.indexOf(left.state) - LEAST_DONE.indexOf(right.state));
    if (speaker === undefined || speaker.state === `problem`) {
        return [];
    }
    const line = lineOf(speaker, audience, options.clean, false);
    // The review link stands whichever repository speaks, as long as one is sent as a pull request.
    const review = reachable.find((repo) => repo.destination === `pull-request` && repo.pullRequest !== undefined)?.pullRequest;
    return [{ ...line, pullRequest: line.pullRequest ?? review }];
};

// Where the versions stand while the sandbox sees to them by itself.
const BY_ITSELF: ReadonlySet<BackupState> = new Set([`backed-up`, `waiting`, `sending`]);

/** Whether a line asks nothing of anyone, so a glyph says it; a review to follow, or anything stopped, takes the line. */
export const asksNothing = (line: BackupLine): boolean => BY_ITSELF.has(line.state) && line.pullRequest === undefined;

/** The repositories whose work is not on the remote because something stopped it, for the attention list and banners. */
export const problemRepos = (status: BackupStatus | undefined): readonly RepoBackup[] =>
    status?.repos.filter((repo) => repo.state === `problem` && repo.problem !== undefined) ?? [];

/** Git's own words for the Details disclosure: the refusal, then the command and what it printed. */
export const problemDetails = (problem: BackupProblem): string =>
    [problem.reason, problem.command === undefined ? undefined : `$ ${problem.command}`, problem.output?.trimEnd()]
        .filter((part): part is string => part !== undefined && part !== ``)
        .join(`\n\n`);

/** A finding as one line: where, then what it looks like. Never a value: the daemon never sends one. */
export const findingPlace = (finding: SecretFinding): string => (finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`);
