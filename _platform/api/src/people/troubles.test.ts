import { type SandboxTrouble, UNCODED } from "@intentic/api-contract/ingress";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { readProblems } from "../admin/operator-problems.js";
import { operatorTables } from "../admin/operator-problems.testing.js";
import { operatorPass } from "../admin/operator-watch.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../durations.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { machineClient, testConfig } from "../testing.js";
import { peopleAttention } from "./people-attention.js";
import { troubleHttpRoutes } from "./troubles.routes.js";

/* From a sandbox's report to what the operators' list says of it: the route, the grouping and the list together. */

const USERS = [`alice`, `bob`, `carol`].map((name) => ({ id: name, email: `${name}@customer.test`, createdAt: new Date(0) }));
const TEAM = { id: `team`, email: `owner@intentic.test`, createdAt: new Date(0) };
const boxOf = ({ id }: { id: string }) => ({ id: `sbx-${id}`, tokenDigest: sha256Hex(`tok-${id}`), ownerId: id });

const world = () => {
    const everybody = [...USERS, TEAM];
    const { prisma } = memoryDb({
        ...operatorTables(),
        user: memoryTable<{ id: string; email: string; createdAt: Date }>(everybody),
        sandbox: memoryTable(everybody.map(boxOf)),
        sandboxMember: memoryTable<{ email: string }>([]),
        trouble: memoryTable<{ sandboxId: string; id: string; ownerId: string }>([], {
            uniques: [[`sandboxId`, `id`]],
            relations: { owner: (row) => everybody.find((user) => user.id === row.ownerId) },
        }),
    });
    const config = testConfig({ admin: { emails: TEAM.email }, operator: { keyHash: sha256Hex(`k`) } });
    const call = machineClient(``, troubleHttpRoutes(prisma));
    // SAFETY: the pass logs nothing these cases reach.
    const deps = { prisma, config, logger: {} as never };
    return {
        report: (who: string, ...troubles: Partial<SandboxTrouble>[]) => call(`/sandbox/troubles`, `tok-${who}`, { troubles: troubles.map(trouble) }),
        // The list as the Inbox reads it, `after` from now.
        listed: async (after = 0) => {
            const at = Date.now() + after;
            await operatorPass(deps, false, at);
            return (await readProblems(prisma, at)).map(({ severity, title, detail }) => ({ severity, title, detail }));
        },
        panel: (after = 0) => peopleAttention(prisma, config, Date.now() + after),
    };
};

const trouble = (change: Partial<SandboxTrouble> = {}): SandboxTrouble => ({
    id: `trouble-1`,
    kind: `turn`,
    code: `workspace-broken`,
    version: `1.480.0`,
    provider: `claude`,
    runtime: `claude-code`,
    count: 1,
    firstAt: Date.now() - MINUTE_MS,
    lastAt: Date.now() - MINUTE_MS,
    ...change,
});

it(`puts one person's failure of ours on the list as urgent, naming nobody, and tells the panel who it was`, async () => {
    const { report, listed, panel } = world();
    expect((await report(`alice`, {})).status).toBe(200);
    const [problem, ...rest] = await listed();
    expect(rest).toEqual([]);
    expect(problem).toMatchObject({ severity: `danger`, title: `One person had a turn fail: workspace-broken` });
    expect(problem?.detail).toContain(`Sandbox version: 1.480.0. Provider: claude. Runtime: claude-code.`);
    expect(JSON.stringify(problem)).not.toContain(`alice`);
    expect((await panel()).find((item) => item.kind === `people-troubled`)?.detail).toContain(`alice@customer.test`);
});

it(`counts people rather than failures, and a report sent twice once`, async () => {
    const { report, listed } = world();
    await report(`alice`, { count: 40 });
    await report(`alice`, { count: 41 });
    await report(`bob`, { id: `trouble-9`, version: `1.479.0` });
    expect(await listed()).toMatchObject([{ title: `2 people had a turn fail: workspace-broken`, detail: expect.stringContaining(`42 times`) }]);
});

it(`tells failures nothing coded apart by their words`, async () => {
    const { report, listed } = world();
    await report(`alice`, { code: UNCODED, words: `fatal not a git repository` });
    await report(`bob`, { code: UNCODED, words: `the runtime exited with code 137` });
    await report(`carol`, { code: UNCODED, words: `the runtime exited with code 137` });
    expect((await listed()).map(({ title }) => title).toSorted()).toEqual([
        `2 people had a turn fail: “the runtime exited with code 137”`,
        `One person had a turn fail: “fatal not a git repository”`,
    ]);
});

it(`closes ours after a day without it`, async () => {
    const { report, listed } = world();
    await report(`alice`, {});
    expect(await listed(23 * HOUR_MS)).toHaveLength(1);
    expect(await listed(25 * HOUR_MS)).toEqual([]);
});

it(`tells of a provider's or a person's own only once they went a day without getting past it`, async () => {
    const { report, listed } = world();
    await report(`alice`, { code: `key-refused` });
    await report(`bob`, { code: `key-refused`, pastAt: Date.now() });
    await report(`carol`, { code: `rate_limit` });
    expect(await listed()).toEqual([]);
    expect(await listed(25 * HOUR_MS)).toMatchObject([{ severity: `warning`, title: `One person stopped at key-refused and did not get past it` }]);
    // A spent allowance may take a week to open again, so a day says nothing of it.
    expect(await listed(9 * DAY_MS)).toMatchObject([{ severity: `warning`, title: `One person stopped at rate_limit and did not get past it` }]);
});

it(`says a memory kill is the computer's, and a crash ours`, async () => {
    const { report, listed } = world();
    await report(`alice`, { kind: `crash`, code: `memory` });
    await report(`bob`, { kind: `crash`, code: `crashed` });
    expect(await listed()).toMatchObject([{ severity: `danger`, title: `One person had the sandbox go down: crashed` }]);
    expect((await listed(26 * HOUR_MS)).map(({ title }) => title)).toEqual([`One person ran out of memory and did not get past it`]);
});

it(`leaves the team's own accounts out`, async () => {
    const { report, listed, panel } = world();
    await report(`team`, {});
    expect(await listed()).toEqual([]);
    expect(await panel()).toEqual([]);
});

it(`refuses a sandbox it does not know, and a report with anything a person could have written`, async () => {
    const { report, listed } = world();
    expect((await report(`nobody`, {})).status).toBe(404);
    for (const written of [{ code: `could not open /work/plan.md` }, { words: `see https://acme.test` }, { provider: `endpoint/alice's box` }, { kind: `` }]) {
        expect((await report(`alice`, written)).status).toBe(400);
    }
    expect(await listed()).toEqual([]);
});

it(`dates nothing later than now, so a clock that runs ahead cannot hold a problem open`, async () => {
    const { report, listed } = world();
    await report(`alice`, { firstAt: Date.now() + 400 * DAY_MS, lastAt: Date.now() + 400 * DAY_MS });
    expect(await listed(25 * HOUR_MS)).toEqual([]);
});
