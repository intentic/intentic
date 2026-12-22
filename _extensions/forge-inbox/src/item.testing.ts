import type { Alert, Item, ItemAgent, PullFacts } from "./wire.js";

/* Items as a round makes them, for the suites: an issue nobody is on and a green pull request, each changed by what a
   test is about. */

export const DAY = 24 * 60 * 60_000;
export const NOW = Date.UTC(2026, 11, 15, 12);

export const anIssue = (over: Partial<Item> = {}): Item => ({
    id: `intentic:issue:${over.number ?? 72}`,
    repo: `intentic`,
    host: `github`,
    project: `intentic/intentic`,
    kind: `issue`,
    number: 72,
    title: `Terminal scrollback lost on reconnect`,
    url: `https://github.com/intentic/intentic/issues/${over.number ?? 72}`,
    author: `someone`,
    association: `NONE`,
    own: false,
    labels: [],
    assignees: [],
    createdAt: NOW - 3 * DAY,
    updatedAt: NOW - DAY,
    comments: 0,
    lane: `fix`,
    actions: [`fix`, `comment`, `close`],
    ...over,
});

export const pullFacts = (over: Partial<PullFacts> = {}): PullFacts => ({
    draft: false,
    head: `bump/tools`,
    base: `main`,
    headSha: `a`.repeat(40),
    mergeable: `mergeable`,
    review: `none`,
    reviewers: [],
    checks: `success`,
    reviewRequested: false,
    ...over,
});

export const aPull = (over: Partial<Item> = {}): Item => ({
    ...anIssue({ number: 71 }),
    id: `intentic:pull:${over.number ?? 71}`,
    kind: `pull`,
    number: 71,
    title: `chore(tools): bump the tool versions`,
    url: `https://github.com/intentic/intentic/pull/${over.number ?? 71}`,
    author: `radarsu`,
    association: `MEMBER`,
    own: true,
    pull: pullFacts(),
    lane: `merge`,
    actions: [`fix`, `merge`, `comment`],
    ...over,
});

export const anAlert = (over: Partial<Alert> = {}): Alert => ({
    kind: `code-scanning`,
    number: 1027,
    rule: `js/file-system-race`,
    severity: `high`,
    message: `The file may have changed since it was checked.`,
    path: `src/files.ts`,
    line: 39,
    url: `https://github.com/intentic/intentic/security/${over.kind ?? `code-scanning`}/${over.number ?? 1027}`,
    ...over,
});

export const aBatch = (over: Partial<Item> = {}): Item => ({
    ...anIssue({ number: 1027 }),
    id: `intentic:${over.kind ?? `code-scanning`}:1027`,
    kind: `code-scanning`,
    title: `js/file-system-race`,
    url: `https://github.com/intentic/intentic/security/${over.kind ?? `code-scanning`}`,
    alerts: [anAlert()],
    actions: [`fix`],
    ...over,
});

export const anAgent = (stance: ItemAgent[`stance`], over: Partial<ItemAgent> = {}): ItemAgent => ({
    conversationId: `forge-x`,
    attempt: 1,
    stance,
    label: stance,
    hint: ``,
    ...over,
});
