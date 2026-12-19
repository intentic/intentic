import type { InboxFinding, InboxSource } from "@intentic/extension-api";
import { facetTallies, inboxBadgeOf, inboxClaims, inboxRowsOf, inboxSources, registerInboxSource } from "./inboxSources";

const finding = (id: string, patch: Partial<InboxFinding> = {}): InboxFinding => ({ id, facet: `forge`, title: id, move: `you`, severity: `info`, ...patch });

const sourceOf = (view: string, findings: readonly InboxFinding[]): InboxSource => ({ view, findings: () => findings, open: () => undefined });

const words = { owed: (count: number) => `${count} owed`, working: (count: number) => `${count} working` };

const disposers: (() => void)[] = [];
const register = (owner: string, source: InboxSource): void => {
    const handle = registerInboxSource(owner, source);
    disposers.push(() => handle.dispose());
};

afterEach(() => {
    for (const dispose of disposers.splice(0)) {
        dispose();
    }
});

it(`lists the reader's move first, then an agent's, then others', each worst first and newest first`, () => {
    register(`forge-inbox`, sourceOf(`forge-inbox`, [finding(`waiting`, { move: `others` }), finding(`old`, { since: 1 }), finding(`new`, { since: 5 })]));
    register(`pipelines`, sourceOf(`pipelines`, [finding(`broken`, { facet: `ci`, severity: `danger` }), finding(`fixing`, { facet: `ci`, move: `agent`, severity: `warning` })]));
    expect(inboxRowsOf(inboxSources()).map((row) => row.finding.id)).toEqual([`broken`, `new`, `old`, `fixing`, `waiting`]);
});

it(`keeps one source's broken read from costing the others their rows`, () => {
    register(`forge-inbox`, { view: `forge-inbox`, findings: () => [finding(`kept`)], open: () => undefined });
    register(`product-health`, {
        view: `product-health`,
        findings: () => {
            throw new Error(`boom`);
        },
        open: () => undefined,
    });
    const quiet = console.error;
    console.error = () => undefined;
    try {
        expect(inboxRowsOf(inboxSources()).map((row) => row.finding.id)).toEqual([`kept`]);
    } finally {
        console.error = quiet;
    }
});

it(`claims a source's view for the Inbox until it is disposed, and a second registration of one view replaces the first`, () => {
    const first = registerInboxSource(`pipelines`, sourceOf(`pipelines`, [finding(`a`)]));
    const second = registerInboxSource(`pipelines`, sourceOf(`pipelines`, [finding(`b`)]));
    expect(inboxClaims(`pipelines`, `pipelines`)).toBe(true);
    expect(inboxClaims(`forge-inbox`, `pipelines`)).toBe(false);
    expect(inboxRowsOf(inboxSources()).map((row) => row.finding.id)).toEqual([`b`]);
    first.dispose();
    expect(inboxClaims(`pipelines`, `pipelines`)).toBe(true);
    second.dispose();
    expect(inboxClaims(`pipelines`, `pipelines`)).toBe(false);
});

it(`tallies each facet with anything in it, in the page's order, with what it owes and whether that is a breakage`, () => {
    register(
        `mixed`,
        sourceOf(`mixed`, [
            finding(`ci`, { facet: `ci`, severity: `danger` }),
            finding(`user`, { facet: `users`, move: `agent` }),
            finding(`pr`, { facet: `forge` }),
            finding(`pr2`, { facet: `forge`, move: `others` }),
        ]),
    );
    expect(facetTallies(inboxRowsOf(inboxSources()))).toEqual([
        { facet: `users`, owed: 0, total: 1, danger: false },
        { facet: `forge`, owed: 1, total: 2, danger: false },
        { facet: `ci`, owed: 1, total: 1, danger: true },
    ]);
});

it(`badges only the reader's move, toned by the worst of it, with the agents at work as its running mark`, () => {
    expect(inboxBadgeOf([], words)).toBeUndefined();
    register(`one`, sourceOf(`one`, [finding(`fixing`, { move: `agent`, severity: `danger` })]));
    expect(inboxBadgeOf(inboxRowsOf(inboxSources()), words)).toEqual({ running: `1 working` });
    register(`two`, sourceOf(`two`, [finding(`warn`, { severity: `warning` }), finding(`calm`)]));
    expect(inboxBadgeOf(inboxRowsOf(inboxSources()), words)).toEqual({ count: 2, tone: `warning`, tooltip: `2 owed`, running: `1 working` });
});
