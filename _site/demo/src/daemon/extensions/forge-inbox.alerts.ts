import type { DemoItem } from "./forge-inbox.items";

// GitHub's security alerts of one repository as the forge-inbox backend cuts them (its src/server/alerts.ts): a day's
// code scanning alerts and a day's vulnerable packages, each one item on the board under one agent, and what turned up
// since, waiting for the next batch.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface DemoAlert {
    readonly kind: `code-scanning` | `dependabot`;
    readonly number: number;
    readonly rule: string;
    readonly title?: string;
    readonly severity: string;
    readonly message: string;
    readonly path?: string;
    readonly line?: number;
    readonly fixedIn?: string;
    readonly dev?: boolean;
    readonly url: string;
}

type AlertRepo = Pick<DemoItem, `repo` | `host` | `project` | `url`>;

const scanned = (repo: AlertRepo, number: number, severity: string, rule: string, title: string, message: string, at: Pick<DemoAlert, `path` | `line`>): DemoAlert => ({
    kind: `code-scanning`,
    number,
    rule,
    title,
    severity,
    message,
    ...at,
    url: `${repo.url}/security/code-scanning/${number}`,
});

const vulnerable = (repo: AlertRepo, number: number, severity: string, rule: string, message: string, rest: Pick<DemoAlert, `fixedIn` | `dev`>): DemoAlert => ({
    kind: `dependabot`,
    number,
    rule,
    severity,
    message,
    path: `pnpm-lock.yaml`,
    url: `${repo.url}/security/dependabot/${number}`,
    ...rest,
});

const batchOf = (repo: AlertRepo, kind: DemoAlert[`kind`], at: number, alerts: readonly DemoAlert[], rest: Pick<DemoItem, `id` | `title` | `lane` | `actions` | `agent` | `batchAt`>): DemoItem => ({
    repo: repo.repo,
    host: repo.host,
    project: repo.project,
    kind,
    number: Math.max(...alerts.map((alert) => alert.number)),
    url: `${repo.url}/security/${kind}`,
    own: false,
    labels: [],
    assignees: [],
    createdAt: at,
    updatedAt: at,
    comments: 0,
    alerts,
    ...rest,
});

export const alertBatches = (repo: AlertRepo, now: number): DemoItem[] => [
    batchOf(
        repo,
        `dependabot`,
        now - 25 * MINUTE,
        [
            vulnerable(repo, 58, `high`, `tar`, `tar can write outside the folder it unpacks into through a hard link`, { fixedIn: `7.5.4`, dev: true }),
            vulnerable(repo, 57, `medium`, `tar`, `tar can overwrite files through a symlink`, { fixedIn: `7.5.3`, dev: true }),
            vulnerable(repo, 61, `high`, `undici`, `undici reads an unbounded response into memory`, { fixedIn: `7.18.2` }),
            vulnerable(repo, 60, `low`, `cookie`, `cookie accepts out of bounds characters in a name (affected: < 0.7.0)`, {}),
        ],
        { id: `${repo.repo}:dependabot:61`, title: `tar, undici, cookie`, lane: `fix`, actions: [`fix`] },
    ),
    batchOf(
        repo,
        `code-scanning`,
        now - 40 * MINUTE,
        [
            scanned(repo, 39, `high`, `js/file-system-race`, `Potential file system race condition`, `The file may have changed since it was checked.`, { path: `src/upload/receipts.ts`, line: 88 }),
            scanned(repo, 41, `high`, `js/file-system-race`, `Potential file system race condition`, `The file may have changed since it was checked.`, { path: `scripts/seed-catalogue.ts`, line: 24 }),
            scanned(repo, 40, `medium`, `js/polynomial-redos`, `Polynomial regular expression used on uncontrolled data`, `This regular expression that depends on library input may run slow on strings with many repetitions of ' '.`, { path: `src/search/parseQuery.ts`, line: 17 }),
        ],
        {
            id: `${repo.repo}:code-scanning:41`,
            title: `Potential file system race condition +1`,
            lane: `fix`,
            actions: [`fix`],
            agent: { conversationId: `forge-${repo.repo}-code-scanning-41`, attempt: 1, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` },
        },
    ),
    batchOf(
        repo,
        `code-scanning`,
        now - 40 * MINUTE,
        [
            scanned(repo, 43, `high`, `js/insecure-temporary-file`, `Insecure temporary file`, `Insecure creation of file in the os temp dir.`, { path: `tools/export/worker.mjs`, line: 377 }),
            // Scorecard's, about the repository as a whole: no file.
            scanned(repo, 44, `high`, `VulnerabilitiesID`, `3 existing vulnerabilities detected`, `score is 7: 3 existing vulnerabilities detected: Warn: Project is vulnerable to: https://osv.dev/RUSTSEC-2026-0740`, {}),
            scanned(repo, 42, `medium`, `SASTID`, `SAST tool detected but not run on all commits`, `score is 7: SAST tool detected but not run on all commits: Warn: 0 commits out of 1 are checked with a SAST tool`, {}),
        ],
        { id: `${repo.repo}:code-scanning:waiting`, title: `Insecure temporary file +2`, lane: `others`, actions: [], batchAt: now - 40 * MINUTE + DAY },
    ),
];
