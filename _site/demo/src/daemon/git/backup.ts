import type { BackupProblem, BackupProblemKind, BackupStatus, RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { REPOS } from "../../fixture/workspace";
import { pushRuntime } from "../runtimePush";

// Whether the work is backed up (`git.backup`), acted out per tab. Without a scenario the sandbox backs up by hand (the
// demo is hands-on) and nothing is waiting, so the Save panel keeps its Back up press as it always did.
//
// `?backup=<scenario>` (kept in `sessionStorage['intentic.demo.backup']`, `?backup=none` clears it) serves a sandbox that
// backs up by itself, with its first repository in that state: `backed-up`, `waiting`, `sending`, `not-published`,
// `no-remote`, `pull-request`, `fixing`, or a problem kind (`remote-ahead`, `remote-clash`, `hook`, `auth`, `protected`,
// `too-large`, `secret`, `unreachable`, `other`). The other repositories have no remote, so the line reads as one
// project's. Back up now sends for a moment, then answers backed up; letting a secret go does the same.

const STORAGE_KEY = `intentic.demo.backup`;
const PROBLEMS = [`remote-ahead`, `remote-clash`, `hook`, `auth`, `protected`, `too-large`, `secret`, `unreachable`, `other`] as const satisfies readonly BackupProblemKind[];
const STATES = [`backed-up`, `waiting`, `sending`, `not-published`, `no-remote`, `pull-request`, `fixing`] as const;
type Scenario = (typeof PROBLEMS)[number] | (typeof STATES)[number];
const SCENARIOS: readonly Scenario[] = [...STATES, ...PROBLEMS];

const takeAsked = (): void => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`backup`);
    if (asked === null) {
        return;
    }
    url.searchParams.delete(`backup`);
    window.history.replaceState(window.history.state, ``, url);
    const scenario = SCENARIOS.find((candidate) => candidate === asked);
    if (scenario === undefined) {
        window.sessionStorage.removeItem(STORAGE_KEY);
    } else {
        window.sessionStorage.setItem(STORAGE_KEY, scenario);
    }
};
takeAsked();

const scenario = (): Scenario | undefined => SCENARIOS.find((candidate) => candidate === window.sessionStorage.getItem(STORAGE_KEY));

const HEAD = `4f1c2a9e7b3d5f60812a4c6e8b0d2f4a6c8e0b1d`;
const MINUTE = 60_000;

// What git said for each kind, as the daemon keeps it: the refusal, the command, the end of what it printed, and what
// the kind carries besides (the files, the host, the findings).
type Said = Omit<BackupProblem, `kind` | `since` | `at`>;
const PUSH = `git push origin main`;
const PROBLEM_WORDS = {
    "remote-ahead": {
        reason: `! [rejected] main -> main (fetch first)`,
        command: PUSH,
        output: `To github.com:acme/web.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'github.com:acme/web.git'\nhint: Updates were rejected because the remote contains work that you do not have locally.`,
    },
    "remote-clash": {
        reason: `CONFLICT (content): Merge conflict in src/pages/checkout.ts`,
        command: `git merge origin/main`,
        output: `Auto-merging src/pages/checkout.ts\nCONFLICT (content): Merge conflict in src/pages/checkout.ts`,
        paths: [`src/pages/checkout.ts`],
    },
    hook: {
        reason: `pre-push hook declined`,
        command: PUSH,
        output: `> pnpm check\nsrc/cart.ts:14:3 - error TS2322: Type 'string' is not assignable to type 'number'.\nerror: failed to push some refs to 'github.com:acme/web.git'`,
    },
    auth: {
        reason: `remote: Invalid username or token.`,
        command: PUSH,
        output: `remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/acme/web.git/'`,
        host: `github.com`,
    },
    protected: {
        reason: `remote: error: GH006: Protected branch update failed for refs/heads/main.`,
        command: PUSH,
        output: `remote: error: GH006: Protected branch update failed for refs/heads/main.\nremote: error: Changes must be made through a pull request.\n ! [remote rejected] main -> main (protected branch hook declined)`,
    },
    "too-large": {
        reason: `remote: error: File media/intro.mov is 212.40 MB; this exceeds GitHub's file size limit of 100.00 MB`,
        command: PUSH,
        output: `remote: error: GH001: Large files detected.\nremote: error: File media/intro.mov is 212.40 MB; this exceeds GitHub's file size limit of 100.00 MB`,
        paths: [`media/intro.mov`],
    },
    secret: {
        reason: `Held here: 2 findings look like credentials.`,
        findings: [
            { path: `.env`, line: 3, rule: `Stripe secret key`, commit: `9c2e1f0` },
            { path: `src/lib/mail.ts`, line: 12, rule: `SMTP password`, commit: `9c2e1f0` },
        ],
    },
    unreachable: {
        reason: `ssh: Could not resolve hostname github.com: Temporary failure in name resolution`,
        command: PUSH,
        output: `ssh: Could not resolve hostname github.com: Temporary failure in name resolution\nfatal: Could not read from remote repository.`,
    },
    other: {
        reason: `error: RPC failed; HTTP 500 curl 22 The requested URL returned error: 500`,
        command: PUSH,
        output: `error: RPC failed; HTTP 500 curl 22 The requested URL returned error: 500\nfatal: the remote end hung up unexpectedly`,
    },
} satisfies Readonly<Record<(typeof PROBLEMS)[number], Said>>;

const problemOf = (kind: (typeof PROBLEMS)[number]): BackupProblem => ({
    kind,
    ...(PROBLEM_WORDS[kind] satisfies Said),
    since: Date.now() - 12 * MINUTE,
    at: Date.now() - 2 * MINUTE,
});

// The first repository, as the scenario has it.
const lead = (repo: string, now: Scenario): RepoBackup => {
    const base: RepoBackup = { repo, state: `backed-up`, branch: `main`, remote: `origin`, upstream: `origin/main`, head: HEAD, ahead: 0, behind: 0, destination: `branch`, lastBackedUpAt: Date.now() - 4 * MINUTE };
    switch (now) {
        case `backed-up`:
            return base;
        case `waiting`:
        case `sending`:
            return { ...base, state: now, ahead: 2 };
        case `not-published`:
            return { ...base, state: now, ahead: 3, upstream: undefined };
        case `no-remote`:
            return { ...base, state: now, remote: undefined, upstream: undefined, ahead: 3 };
        case `pull-request`:
            return {
                ...base,
                destination: `pull-request`,
                pullRequest: { url: `https://github.com/acme/web/pull/42`, number: 42, branch: `intentic/backup-main`, base: `main`, opened: true },
            };
        case `fixing`:
            return { ...base, state: `problem`, ahead: 2, problem: { ...problemOf(`remote-clash`), fixing: { conversation: `cnv_checkout_stripe`, at: Date.now() - MINUTE }, handedOver: true } };
        default:
            return { ...base, state: `problem`, ahead: 2, problem: problemOf(now) };
    }
};

// A press moves the scenario on: sending for a moment, then backed up, as a push that went.
let sent: { readonly until: number } | undefined;
const SEND_MS = 2_500;

export const backupStatus = (): BackupStatus => {
    const now = scenario();
    const [first, ...rest] = REPOS;
    if (first === undefined) {
        return { automatic: now !== undefined, repos: [] };
    }
    if (now === undefined) {
        return { automatic: false, repos: REPOS.map((repo) => ({ repo, state: `backed-up`, branch: `main`, remote: `origin`, upstream: `origin/main`, head: HEAD, ahead: 0, behind: 0, destination: `branch` })) };
    }
    const others = rest.map((repo): RepoBackup => ({ repo, state: `no-remote`, branch: `main`, ahead: 0, behind: 0, destination: `branch` }));
    if (sent !== undefined) {
        const sending = Date.now() < sent.until;
        return { automatic: true, repos: [{ ...lead(first, `backed-up`), state: sending ? `sending` : `backed-up` }, ...others] };
    }
    return { automatic: true, repos: [lead(first, now), ...others] };
};

export const backupNow = (): BackupStatus => {
    sent = { until: Date.now() + SEND_MS };
    pushRuntime(`backup`);
    setTimeout(() => pushRuntime(`backup`), SEND_MS + 50);
    return backupStatus();
};
