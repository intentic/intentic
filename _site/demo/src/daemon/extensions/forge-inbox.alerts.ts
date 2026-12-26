import type { DemoItem } from "./forge-inbox.items";

// A day's code scanning alerts of one repository as the forge-inbox backend cuts them (its src/server/alerts.ts): one
// item on the board, under one agent.

const MINUTE = 60_000;

export interface DemoAlert {
    readonly kind: `code-scanning`;
    readonly number: number;
    readonly rule: string;
    readonly severity: string;
    readonly message: string;
    readonly path: string;
    readonly line: number;
    readonly url: string;
}

type AlertRepo = Pick<DemoItem, `repo` | `host` | `project` | `url`>;

const alertsOf = (repo: AlertRepo): DemoAlert[] => {
    const alertOf = (number: number, severity: string, rule: string, path: string, line: number, message: string): DemoAlert => ({
        kind: `code-scanning`,
        number,
        rule,
        severity,
        message,
        path,
        line,
        url: `${repo.url}/security/code-scanning/${number}`,
    });
    return [
        alertOf(39, `high`, `js/file-system-race`, `src/upload/receipts.ts`, 88, `The file may have changed since it was checked.`),
        alertOf(41, `high`, `js/file-system-race`, `scripts/seed-catalogue.ts`, 24, `The file may have changed since it was checked.`),
        alertOf(40, `medium`, `js/polynomial-redos`, `src/search/parseQuery.ts`, 17, `This regular expression that depends on library input may run slow on strings with many repetitions of ' '.`),
    ];
};

export const alertBatch = (repo: AlertRepo, now: number): DemoItem => ({
    id: `${repo.repo}:code-scanning:41`,
    repo: repo.repo,
    host: repo.host,
    project: repo.project,
    kind: `code-scanning`,
    number: 41,
    title: `js/file-system-race ×2, js/polynomial-redos`,
    url: `${repo.url}/security/code-scanning`,
    own: false,
    labels: [],
    assignees: [],
    createdAt: now - 40 * MINUTE,
    updatedAt: now - 40 * MINUTE,
    comments: 0,
    lane: `fix`,
    actions: [`fix`],
    alerts: alertsOf(repo),
    agent: { conversationId: `forge-${repo.repo}-code-scanning-41`, attempt: 1, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` },
});
