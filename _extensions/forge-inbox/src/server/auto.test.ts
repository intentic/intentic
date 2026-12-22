import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { aBatch, anAgent, anIssue, aPull, NOW, pullFacts } from "../item.testing.js";
import type { Item } from "../wire.js";
import { type AutoDeps, createAutoFixer, startsUnasked } from "./auto.js";
import { fixBase } from "./snapshot.js";

/* Which items the backend presses the agent press for, and what one pass starts. */

const HOUR = 60 * 60_000;
const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

// The owner's own issue, moved an hour ago: the plainest thing an agent starts on.
const mine = (over: Partial<Item> = {}): Item => anIssue({ own: true, author: `radarsu`, association: `OWNER`, updatedAt: NOW - HOUR, ...over });
const failing = (over: Partial<Item> = {}): Item => aPull({ lane: `checks`, pull: pullFacts({ checks: `failure` }), updatedAt: NOW - HOUR, ...over });

const running = (id: string): AgentSummary => ({ id, status: `running`, provider: `claude`, harness: `native`, attention: { ...NO_ATTENTION }, updatedAt: 1 });

const ON_A_RUNG = [{ id: `forge-fix`, enabled: true, on: `high` }];

interface World {
    readonly deps: AutoDeps;
    readonly pressed: string[];
    readonly logged: string[];
}

const world = (items: readonly Item[], over: Partial<AutoDeps> = {}): World => {
    const pressed: string[] = [];
    const logged: string[] = [];
    return {
        pressed,
        logged,
        deps: {
            jobs: async () => ON_A_RUNG,
            items: async () => items,
            roster: async () => [],
            archivedIds: async () => [],
            fix: async (item) => {
                pressed.push(item.id);
                return { kind: `started`, conversationId: fixBase(item.id), attempt: 1 };
            },
            now: () => NOW,
            log: (message) => logged.push(message),
            ...over,
        },
    };
};

describe(`which items start an agent without a press`, () => {
    test(`the connected account's own issue nobody is on, and a pull request whose checks fail or whose review is asked`, () => {
        expect(startsUnasked(mine())).toBe(true);
        expect(startsUnasked(failing())).toBe(true);
        expect(startsUnasked(aPull({ lane: `review`, pull: pullFacts({ reviewRequested: true }) }))).toBe(true);
    });

    test(`somebody who can already push to the repository counts as the owner's side`, () => {
        for (const association of [`OWNER`, `MEMBER`, `COLLABORATOR`]) {
            expect(startsUnasked(anIssue({ association }))).toBe(true);
        }
    });

    test(`a batch of GitHub's security alerts, about code only a writer could push`, () => {
        expect(startsUnasked(aBatch())).toBe(true);
        expect(startsUnasked(aBatch({ kind: `malware` }))).toBe(true);
        expect(startsUnasked(aBatch({ agent: anAgent(`ended`) }))).toBe(false);
    });

    // Whoever opens an issue writes part of the brief: a stranger's keeps waiting for a person's press.
    test(`a stranger's item never does, nor one whose author the forge does not place`, () => {
        for (const association of [`NONE`, `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, undefined]) {
            expect(startsUnasked(anIssue({ association }))).toBe(false);
        }
    });

    test(`nothing the press is not asked for: a green pull request, a draft's author, a failing run the Pipelines board owns, an issue already fixed`, () => {
        expect(startsUnasked(aPull())).toBe(false);
        expect(startsUnasked(aPull({ lane: `author` }))).toBe(false);
        expect(startsUnasked(aPull({ lane: `pipelines`, pull: pullFacts({ checks: `failure` }) }))).toBe(false);
        expect(startsUnasked(mine({ fixedBy: { sha: `1a2b3c4`, subject: `fix: it`, pushed: false } }))).toBe(false);
        expect(startsUnasked(mine({ lane: `others` }))).toBe(false);
    });

    // An ended attempt hands the item to the reader; an automation's wake is an agent too.
    test(`no item an agent was ever joined to, whatever became of it`, () => {
        for (const stance of [`working`, `needs-you`, `ready`, `landed`, `waiting`, `ended`] as const) {
            expect(startsUnasked(mine({ agent: anAgent(stance) }))).toBe(false);
        }
    });
});

describe(`a pass`, () => {
    test(`presses for each item that asks, newest first`, async () => {
        const { deps, pressed, logged } = world([mine({ number: 72, updatedAt: NOW - 2 * HOUR }), failing({ number: 71 }), anIssue({ number: 74 })]);
        const begun = await createAutoFixer(deps).pass();
        expect(pressed).toEqual([`intentic:pull:71`, `intentic:issue:72`]);
        expect(begun.map((item) => item.id)).toEqual(pressed);
        expect(logged).toHaveLength(2);
    });

    // The owner's switch: the job taken off the model ladder waits for a press again.
    test(`does nothing while the job is on no rung, or its extension is off`, async () => {
        for (const jobs of [[{ id: `forge-fix`, enabled: true }], [{ id: `forge-fix`, enabled: false, on: `high` }], []]) {
            const { deps, pressed } = world([mine()], { jobs: async () => jobs });
            expect(await createAutoFixer(deps).pass()).toEqual([]);
            expect(pressed).toEqual([]);
        }
    });

    test(`leaves what the round just handed the listener, and what last moved more than three days ago`, async () => {
        const { deps, pressed } = world([mine({ number: 72 }), mine({ number: 73 }), mine({ number: 75, updatedAt: NOW - 4 * 24 * HOUR })]);
        await createAutoFixer(deps).pass(new Set([`intentic:issue:73`]));
        expect(pressed).toEqual([`intentic:issue:72`]);
    });

    test(`never starts on an item an earlier attempt was filed away for`, async () => {
        const { deps, pressed } = world([mine({ number: 72 })], { archivedIds: async () => [fixBase(`intentic:issue:72`)] });
        await createAutoFixer(deps).pass();
        expect(pressed).toEqual([]);
    });

    test(`starts only as many as may run at once beside the agents already working`, async () => {
        const items = [1, 2, 3, 4].map((number) => mine({ number, updatedAt: NOW - number * HOUR }));
        const { deps, pressed } = world(items, { roster: async () => [running(fixBase(`intentic:issue:90`)), running(fixBase(`intentic:issue:91`))] });
        await createAutoFixer(deps).pass();
        expect(pressed).toEqual([`intentic:issue:1`]);
    });

    test(`stops at the day's ceiling across passes`, async () => {
        const items = Array.from({ length: 20 }, (_, index) => mine({ number: index + 1, updatedAt: NOW - (index + 1) * 60_000 }));
        const { deps, pressed } = world(items);
        const fixer = createAutoFixer(deps);
        for (let pass = 0; pass < 8; pass += 1) {
            // Nothing in the roster: each pass has the whole of what may run at once, so only the day stops it.
            await fixer.pass(new Set(pressed));
        }
        expect(pressed).toHaveLength(12);
    });

    test(`a press that finds an agent already there, or a start the sandbox refuses, is left and said`, async () => {
        const { deps, logged } = world([mine({ number: 72, updatedAt: NOW - 2 * HOUR }), mine({ number: 73 })], {
            fix: async (item) => {
                if (item.number === 73) {
                    throw new Error(`no model can serve`);
                }
                return { kind: `busy`, conversationId: fixBase(item.id), reason: `An agent is already working on this.` };
            },
        });
        expect(await createAutoFixer(deps).pass()).toEqual([]);
        expect(logged).toEqual([`could not start an agent on intentic:issue:73 without a press: no model can serve`]);
    });
});
