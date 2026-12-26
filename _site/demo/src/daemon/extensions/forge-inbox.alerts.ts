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
    readonly severity: string;
    readonly message: string;
    readonly path: string;
    readonly line?: number;
    readonly fixedIn?: string;
    readonly dev?: boolean;
    readonly url: string;
}

type AlertRepo = Pick<DemoItem, `repo` | `host` | `project` | `url`>;

const scanned = (repo: AlertRepo, number: number, severity: string, rule: string, path: string, line: number, message: string): DemoAlert => ({
    kind: `code-scanning`,
    number,
    rule,
    severity,
    message,
    path,
    line,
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
            scanned(repo, 39, `high`, `js/file-system-race`, `src/upload/receipts.ts`, 88, `The file may have changed since it was checked.`),
            scanned(repo, 41, `high`, `js/file-system-race`, `scripts/seed-catalogue.ts`, 24, `The file may have changed since it was checked.`),
            scanned(repo, 40, `medium`, `js/polynomial-redos`, `src/search/parseQuery.ts`, 17, `This regular expression that depends on library input may run slow on strings with many repetitions of ' '.`),
        ],
        {
            id: `${repo.repo}:code-scanning:41`,
            title: `js/file-system-race ×2, js/polynomial-redos`,
            lane: `fix`,
            actions: [`fix`],
            agent: { conversationId: `forge-${repo.repo}-code-scanning-41`, attempt: 1, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` },
        },
    ),
    batchOf(
        repo,
        `code-scanning`,
        now - 40 * MINUTE,
        [scanned(repo, 43, `medium`, `js/incomplete-sanitization`, `src/search/highlight.ts`, 31, `This replaces only the first occurrence of '<'.`)],
        { id: `${repo.repo}:code-scanning:waiting`, title: `js/incomplete-sanitization`, lane: `others`, actions: [], batchAt: now - 40 * MINUTE + DAY },
    ),
];
