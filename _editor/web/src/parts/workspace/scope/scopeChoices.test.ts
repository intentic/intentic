import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { childAgent, fleetAgent, idsOf } from "../../../testing/fleetAgent";
import { BRANCH_WINDOW, branchChoices, branchGroups, FAMILY_WINDOW, SCOPE_WINDOW, scopeGroups, switchableCopies } from "./scopeChoices";

// The scope switcher once listed every conversation that ever had a branch, flat, in roster order: forty rows of
// near-identical names with nothing to tell them apart. These pin what replaced it.

const copy = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(id, { branch: `agent/${id}`, ...over });
const child = (id: string, parent: string, over: Partial<FleetAgent> = {}): FleetAgent => childAgent(id, parent, { branch: `agent/${id}`, ...over });

// Copies in one lane, given oldest first so the switcher's own order has something to undo: f0 is the most recent.
const many = (count: number, over: Partial<FleetAgent> = {}): FleetAgent[] =>
    Array.from({ length: count }, (_, i) => copy(`f${i}`, { updatedAt: 10_000 - i, ...over })).toReversed();

type Options = Parameters<typeof scopeGroups>[1];

// Each lane with the copies it lists, each nested by the steps before its name; a family's own "Show more" is `+hidden`.
const drawn = (copies: readonly FleetAgent[], options: Partial<Options> = {}) =>
    scopeGroups(copies, { current: undefined, ...options }).map((group) => ({
        lane: group.lane,
        hidden: group.hidden,
        rows: group.rows.map((row) => (row.kind === `copy` ? `${`  `.repeat(row.depth)}${row.agent.id}` : `+${row.hidden}`)),
    }));

it(`offers conversations with a checkout of their own in this sandbox`, () => {
    expect(idsOf(switchableCopies([copy(`a`), copy(`b`, { branch: undefined }), copy(`c`, { sandboxId: `elsewhere` })]))).toEqual([`a`]);
});

// The board orders Active by when each turn started; a switcher that did the same would put the newest copy last.
it(`files copies under the board's lanes, the latest activity first in each`, () => {
    const copies = [
        copy(`done`),
        copy(`asks`, { status: `awaiting` }),
        copy(`started-first`, { status: `running`, startedAt: 1, updatedAt: 5 }),
        copy(`started-later`, { status: `running`, startedAt: 2, updatedAt: 9 }),
    ];
    expect(drawn(copies).map(({ lane, rows }) => [lane, rows])).toEqual([
        [`attention`, [`asks`]],
        [`active`, [`started-later`, `started-first`]],
        [`finished`, [`done`]],
    ]);
});

it(`folds a long lane to its latest few and the copy on screen, until that lane is unfolded`, () => {
    const copies = [...many(SCOPE_WINDOW + 30), ...many(SCOPE_WINDOW + 9, { status: `error` }).map((agent) => ({ ...agent, id: `e-${agent.id}` }))];
    const [attention, finished] = drawn(copies, { current: `f20` });
    expect([attention?.lane, attention?.hidden]).toEqual([`attention`, 9]);
    expect(finished?.rows).toEqual([...idsOf(many(SCOPE_WINDOW).toReversed()), `f20`]);
    expect(finished?.hidden).toBe(29);
    expect(drawn(copies, { unfolded: new Set([`finished`]) }).map(({ hidden }) => hidden)).toEqual([9, 0]);
});

it(`searches past the fold, by every word typed, in the title or the branch`, () => {
    const copies = [...many(SCOPE_WINDOW + 10), copy(`x9k2`, { title: `Workspace changes view`, updatedAt: 1 })];
    for (const query of [`CHANGES  workspace`, `x9k`]) {
        expect(drawn(copies, { query })).toEqual([{ lane: `finished`, hidden: 0, rows: [`x9k2`] }]);
    }
    expect(drawn(copies, { query: `nothing like it` })).toEqual([]);
});

// The board lifts a family to the lane its card stands in; the switcher files it there, dated by its latest member.
it(`lists a family under the card it rides on the board, a step in for each generation`, () => {
    const copies = [
        copy(`q`, { updatedAt: 2, status: `running`, startedAt: 1 }),
        copy(`p`, { updatedAt: 1, status: `running`, startedAt: 1 }),
        child(`c`, `p`, { updatedAt: 9 }),
        child(`g`, `c`, { updatedAt: 2 }),
        child(`orphan`, `gone`),
    ];
    expect(drawn(copies).map(({ lane, rows }) => [lane, rows])).toEqual([
        [`active`, [`p`, `  c`, `    g`, `q`]],
        [`finished`, [`orphan`]],
    ]);
});

it(`folds a big family to its latest few, keeps the copy on screen, and opens on its own press`, () => {
    const copies = [copy(`p`), ...Array.from({ length: FAMILY_WINDOW + 10 }, (_, i) => child(`c${i}`, `p`, { updatedAt: 100 - i }))];
    expect(drawn(copies)[0]?.rows).toEqual([`p`, `  c0`, `  c1`, `  c2`, `+10`]);
    expect(drawn(copies, { current: `c12` })[0]?.rows).toEqual([`p`, `  c0`, `  c1`, `  c2`, `  c12`, `+9`]);
    expect(drawn(copies, { opened: new Set([`p`]) })[0]?.rows).toHaveLength(FAMILY_WINDOW + 11);
});

it(`nests a search's matches under a card that matched too, and lists the rest as cards`, () => {
    const copies = [
        copy(`p`, { title: `Login parent`, updatedAt: 3 }),
        child(`c`, `p`, { title: `Login child`, updatedAt: 2 }),
        child(`d`, `p`, { title: `Other`, updatedAt: 2 }),
        child(`e`, `d`, { title: `Login grandchild`, updatedAt: 1 }),
    ];
    expect(drawn(copies, { query: `login` })[0]?.rows).toEqual([`p`, `  c`, `e`]);
});

describe(`the branches the switcher offers`, () => {
    const local = (name: string, at: number, current = false) => ({ name, current, at });
    const seen = (remote: string, branch: string, at: number) => ({ remote, branch, at });

    it(`lists a repository's other branches newest first, leaving out its main lines and the agents' own`, () => {
        const listing = {
            branches: [local(`hotfix`, 50, true), local(`main`, 45), local(`feature/login`, 40), local(`agent/c-1`, 90), local(`release`, 60)],
            remotes: [],
        };
        expect(branchChoices(`root`, listing, `main`).map((choice) => choice.branch)).toEqual([`release`, `feature/login`]);
    });

    // The daemon makes a local branch from origin's tip only, so one no other place holds is nothing to view or start from.
    it(`folds a remote copy into its local branch, and offers a remote-only one from origin alone`, () => {
        const listing = {
            branches: [local(`main`, 50, true), local(`feature/login`, 40)],
            remotes: [
                seen(`origin`, `main`, 50),
                seen(`origin`, `HEAD`, 50),
                seen(`origin`, `feature/login`, 45),
                seen(`origin`, `fix/typo`, 70),
                seen(`fork`, `fix/typo`, 20),
                seen(`upstream`, `topic`, 60),
            ],
        };
        expect(branchChoices(`web`, listing)).toEqual([
            { repo: `web`, branch: `fix/typo`, at: 70, remote: `origin` },
            { repo: `web`, branch: `feature/login`, at: 40 },
        ]);
    });

    it(`groups by repository in the order given, folds each to its newest few and the branch on screen, and searches past the fold`, () => {
        const last = `b${BRANCH_WINDOW + 2}`;
        const choices = [
            ...Array.from({ length: BRANCH_WINDOW + 3 }, (_, i) => ({ repo: `root`, branch: `b${i}`, at: 100 - i })),
            { repo: `apps/web`, branch: `login`, at: 1 },
        ];
        const groups = (options: Partial<Parameters<typeof branchGroups>[1]>) =>
            branchGroups(choices, { current: undefined, ...options }).map((group) => [
                group.repo,
                group.branches.length,
                group.branches.at(-1)?.branch,
                group.hidden,
            ]);
        expect(groups({ current: { repo: `root`, branch: last } })).toEqual([
            [`root`, BRANCH_WINDOW + 1, last, 2],
            [`apps/web`, 1, `login`, 0],
        ]);
        expect(groups({ unfolded: new Set([`root`]) })[0]?.[3]).toBe(0);
        expect(groups({ query: last })).toEqual([[`root`, 1, last, 0]]);
        expect(groups({ query: `web log` })).toEqual([[`apps/web`, 1, `login`, 0]]);
    });
});
