import type { AgentStatus } from "../schemas/agents.js";
import { attentionCalls } from "./board/places.js";
import { automationOf, runStackOf, stackHeads } from "./agent-stack.js";
import { NO_ATTENTION } from "./agent-lanes.js";

const SETTLED = { status: `landed`, attention: NO_ATTENTION, updatedAt: 0 } as const;
const FAILED = { status: `error` } as const;

type Over = { status?: AgentStatus; updatedAt?: number; startedAt?: number; startedBy?: string; attention?: typeof NO_ATTENTION };

const person = (id: string, over: Over = {}) => ({ id, ...SETTLED, ...over });
// One run of the automation `x-follow`, and one an extension's backend opened for a job.
const run = (id: string, over: Over = {}) => ({ ...person(id, over), origin: { automationId: `x-follow`, provider: `schedule` } });
const scan = (id: string, over: Over = {}, job = `signs`) => ({ ...person(id, over), extension: { id: `acme.city-twin`, job } });

test("an automation's run is named by its origin, else by the id the daemon minted it under", () => {
    expect(automationOf({ id: `anything`, origin: { automationId: `x-follow` } })).toBe(`x-follow`);
    // Runs a schedule fired before origins were recorded: `a-<automation>-<base36 stamp>`.
    expect(automationOf({ id: `a-x-follow-mvn5x1jtu` })).toBe(`x-follow`);
    for (const id of [`witty-harbor-pknz`, `home-1a2b3c4d5e6f7a8b`, `a-`]) {
        expect(automationOf({ id }), id).toBeUndefined();
    }
});

test("a stack is headed by its latest run, a running turn placed by its start so two at work never trade places", () => {
    const head = (...runs: ReturnType<typeof run>[]) => stackHeads(runs, automationOf).get(`x-follow`)?.id;
    expect(head(run(`r1`, { updatedAt: 100 }), run(`r2`, { updatedAt: 300 }), run(`r3`, { status: `running`, startedAt: 200, updatedAt: 900 }))).toBe(`r2`);
    expect(head(run(`old`, { status: `running`, startedAt: 100, updatedAt: 990 }), run(`new`, { status: `running`, startedAt: 200, updatedAt: 210 }))).toBe(`new`);
    expect(stackHeads([person(`p`)], automationOf).size).toBe(0);
});

test("an extension's runs stack by the extension and the job, apart from any automation of the same name", () => {
    expect(runStackOf(scan(`s1`))).toBe(runStackOf(scan(`s2`)));
    const keys = [scan(`s1`), scan(`s3`, {}, `lights`), { id: `x`, extension: { id: `acme.city-twin` } }, { id: `y`, origin: { automationId: `acme.city-twin` } }].map(runStackOf);
    expect(new Set(keys).size).toBe(4);
    // An automation's run an extension fired is the automation's.
    expect(runStackOf({ id: `x`, origin: { automationId: `nightly` }, extension: { id: `acme.city-twin` } })).toBe(`nightly`);
    expect(runStackOf({ id: `witty-harbor-pknz` })).toBeUndefined();
});

// The rail badge counts a stack as the board draws it: one card, its latest run's.
test.each([
    ["an automation's earlier failures, a later run past them", [run(`r1`, { ...FAILED, updatedAt: 100 }), run(`r2`, { updatedAt: 300 })], []],
    [
        "an automation whose latest run failed too, called once",
        [run(`r1`, { ...FAILED, updatedAt: 100 }), run(`r2`, { ...FAILED, updatedAt: 200 })],
        [{ id: `r2`, card: `r2` }],
    ],
    [
        "an earlier run still asking, through the stack's card",
        [run(`r1`, { status: `awaiting`, attention: { ...NO_ATTENTION, credential: true }, updatedAt: 100 }), run(`r2`, { updatedAt: 300 })],
        [{ id: `r1`, card: `r2` }],
    ],
    ["a person's own work, in no stack", [run(`r1`, { updatedAt: 300 }), person(`mine`, { ...FAILED, updatedAt: 100 })], [{ id: `mine`, card: `mine` }]],
    [
        "a run's own child, through its parent run's stack",
        [
            run(`r1`, { updatedAt: 100 }),
            run(`r2`, { updatedAt: 300 }),
            person(`helper`, { startedBy: `agent:r1`, status: `awaiting`, attention: { ...NO_ATTENTION, permission: true }, updatedAt: 150 }),
        ],
        [{ id: `helper`, card: `r2` }],
    ],
    // Each of an extension's runs is its own item, so a later one answers for no earlier failure.
    [
        "an extension's earlier failure, still calling through the latest run",
        [scan(`s1`, { ...FAILED, updatedAt: 100 }), scan(`s2`, { updatedAt: 300 })],
        [{ id: `s1`, card: `s2` }],
    ],
])("what calls the reader: %s", (_name, fleet, calls) => {
    expect(attentionCalls(fleet)).toEqual(calls);
});
