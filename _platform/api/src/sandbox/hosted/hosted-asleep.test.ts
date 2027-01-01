import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { CLEAR_STATE_PLAN, type FakeFly, installFakeFly } from "@intentic/testing/fly-fake";
import { readProblems } from "../../admin/operator-problems.js";
import { operatorTables } from "../../admin/operator-problems.testing.js";
import type { Config } from "../../config.js";
import { HOUR_MS, MINUTE_MS } from "../../durations.js";
import { memoryDb } from "../../memory-db.testing.js";
import { fakeGateRecord, fakeHostedAppLock, testConfig, testIngressConfig } from "../../testing.js";
import { STATE_PROBE_ENV } from "./gate/state-gate.js";
import { sweepHostedAsleep } from "./hosted-asleep.js";
import * as timersPromisesOriginal from "node:timers/promises";

/* THE UPDATE A SANDBOX GETS WHILE IT SLEEPS. What a change nobody asked for does to a machine is the gate's own suite
 * (state-gate.test.ts); these hold which machines are looked at, how often, and that a look cut short is taken up again. */

jest.doMock(`./hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));
jest.doMock("node:timers/promises", () => ({ ...timersPromisesOriginal, setTimeout: async () => undefined }));

const NOW = new Date(`2027-01-02T12:00:00Z`);
const digest = (letter: string): string => `sha256:${letter.repeat(64)}`;
const OLD = `ghcr.io/intentic/sandbox@${digest(`a`)}`;
const TODAY = `ghcr.io/intentic/sandbox@${digest(`b`)}`;
const config: Config = testConfig({ ingress: testIngressConfig, hosted: { flyApiToken: `fly`, flyOrg: `org`, image: TODAY } });
const errored = jest.fn();
// SAFETY: the sweep calls only these three methods of its logger.
const logger = { info: jest.fn(), warn: jest.fn(), error: errored } as never;

const fleet = (state: string, asleepForMs: number, image = OLD): FakeFly => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value));
    fly.apps.add(`intentic-sbx-a`);
    const at = new Date(NOW.getTime() - asleepForMs).toISOString();
    fly.machines.set(`m1`, { id: `m1`, app: `intentic-sbx-a`, region: `iad`, state, config: { image, env: {}, mounts: [{ volume: `vol_1`, path: `/data` }] }, createdAt: at, updatedAt: at });
    fly.commands.answer = () => ({ exit_code: 0, stdout: JSON.stringify({ ...CLEAR_STATE_PLAN, unasked: `yes` }), stderr: `` });
    return fly;
};

// The one row of the fleet; `due` is what the query for it answers.
const rows = ({ open = false, due = true }: { readonly open?: boolean; readonly due?: boolean } = {}) => {
    const operators = memoryDb(operatorTables()).prisma;
    const gate = fakeGateRecord();
    const machine = {
        id: `h1`,
        sandboxId: `s1`,
        appName: `intentic-sbx-a`,
        machineId: `m1`,
        volumeId: `vol_1`,
        region: `iad`,
        tier: `free`,
        cpuKind: `shared`,
        cpus: 2,
        memoryMb: 4096,
        volumeGb: 10,
        skippedDigest: null,
        asleepUpdateOpen: open,
        sandbox: { token: `connect-token`, owner: { email: `owner@test.dev` } },
    };
    const findMany = jest.fn(async (_query: unknown) => [{ id: `h1`, appName: machine.appName }]);
    const findFirst = jest.fn(async (_query: unknown) => (due ? machine : null));
    const prisma = { ...gate.prisma, operatorProblem: operators.operatorProblem, hostedMachine: { ...gate.prisma.hostedMachine, findMany, findFirst } };
    return { sweep: () => sweepHostedAsleep(prisma as never, config, logger, () => NOW), row: gate.row, updates: gate.updates, findMany, problems: async () => (await readProblems(operators, NOW.getTime())).map((problem) => problem.detail) };
};
const imageOf = (fly: FakeFly): unknown => fly.machines.get(`m1`)?.config[`image`];

afterEach(() => {
    unstubAllGlobals();
    jest.clearAllMocks();
});

it(`moves a machine that has slept an hour onto today's image, leaves it asleep, and closes the look`, async () => {
    const fly = fleet(`stopped`, HOUR_MS);
    const { sweep, row, updates } = rows();
    expect(await sweep()).toEqual({ updated: 1, current: 0, kept: 0, silent: 0, awake: 0, failed: 0 });
    expect({ image: imageOf(fly), state: fly.machines.get(`m1`)?.state }).toEqual({ image: TODAY, state: `stopped` });
    expect(row).toMatchObject({ unprovenImage: TODAY, previousImage: OLD, asleepUpdateOpen: false, asleepUpdateAt: NOW });
    // Open before the machine is touched, so a look cut short is found.
    expect(updates[0]).toEqual({ asleepUpdateOpen: true });
});

it.each([
    [`somebody is at`, `started`, 5 * HOUR_MS],
    [`only just fell asleep`, `stopped`, HOUR_MS - MINUTE_MS],
    [`is suspended, its memory kept for its owner`, `suspended`, 5 * HOUR_MS],
])(`leaves a machine that %s, and asks again next pass`, async (_, state, asleepForMs) => {
    const fly = fleet(state, asleepForMs);
    const { sweep, updates } = rows();
    expect((await sweep()).awake).toBe(1);
    expect({ image: imageOf(fly), updates }).toEqual({ image: OLD, updates: [] });
});

it(`does nothing to one on today's image already, or no longer due at its turn`, async () => {
    const fly = fleet(`stopped`, 5 * HOUR_MS, TODAY);
    const current = rows();
    expect((await current.sweep()).current).toBe(1);
    expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);
    expect(current.row).toMatchObject({ asleepUpdateOpen: false, asleepUpdateAt: NOW });

    expect(await rows({ due: false }).sweep()).toEqual({ updated: 0, current: 0, kept: 0, silent: 0, awake: 0, failed: 0 });
});

// An API restart (some forty a day) in the middle of a look leaves the gate's probe: a machine with no daemon in it, which
// a wake would have to heal first.
it(`takes up a look that was cut short at once, whatever the machine is doing, and ends it on a version that runs`, async () => {
    const fly = fleet(`started`, MINUTE_MS);
    const machine = fly.machines.get(`m1`);
    if (machine === undefined) {
        throw new Error(`the fake holds no machine`);
    }
    machine.config = { image: TODAY, env: { [STATE_PROBE_ENV]: OLD }, mounts: [{ volume: `vol_1`, path: `/data` }] };
    const { sweep, row } = rows({ open: true });
    expect((await sweep()).updated).toBe(1);
    expect(fly.machines.get(`m1`)?.state).toBe(`stopped`);
    expect(fly.machines.get(`m1`)?.config).toMatchObject({ image: TODAY, env: { CONNECT_TOKEN: `connect-token` } });
    expect(row).toMatchObject({ unprovenImage: TODAY, previousImage: OLD, asleepUpdateOpen: false });
});

it(`leaves the look open where Fly failed in the middle, and closes it where Fly has no such machine`, async () => {
    const fly = fleet(`stopped`, 5 * HOUR_MS);
    fly.fail({ status: 503 });
    const failed = rows({ open: true });
    expect((await failed.sweep()).failed).toBe(1);
    expect(failed.updates).toEqual([{ asleepUpdateOpen: true }]);

    fly.fail({});
    fly.machines.delete(`m1`);
    const gone = rows();
    expect((await gone.sweep()).failed).toBe(1);
    expect(gone.row).toMatchObject({ asleepUpdateOpen: false, asleepUpdateAt: NOW });
});

it(`asks the rows only for stock machines at rest whose owner is in good standing, whoever was here last first`, async () => {
    fleet(`stopped`, 5 * HOUR_MS);
    const { sweep, findMany } = rows();
    await sweep();
    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
        where: { image: null, buildingId: null, migratingId: null, strandedAt: null, wokeAt: null, sandbox: { removedAt: null, owner: { hostedSuspendedAt: null } } },
        orderBy: [{ asleepUpdateOpen: `desc` }, { sandbox: { personSeenAt: { sort: `desc`, nulls: `last` } } }],
    });
});

it(`keeps the version when the new one says its owner wants no updates, and counts it as looked at`, async () => {
    const fly = fleet(`stopped`, 5 * HOUR_MS);
    fly.commands.answer = () => ({ exit_code: 0, stdout: JSON.stringify({ ...CLEAR_STATE_PLAN, unasked: `off` }), stderr: `` });
    const { sweep, row, problems } = rows();
    expect((await sweep()).kept).toBe(1);
    expect(imageOf(fly)).toBe(OLD);
    expect(row).toMatchObject({ unprovenImage: null, asleepUpdateOpen: false, asleepUpdateAt: NOW });
    expect(errored).not.toHaveBeenCalled();
    expect(await problems()).toEqual([]);
});

it(`tells the operators of one whose files the new version cannot convert, quoting none of them, until it can`, async () => {
    const fly = fleet(`stopped`, 5 * HOUR_MS);
    const answers = (plan: object) => () => ({ exit_code: 0, stdout: JSON.stringify({ ...CLEAR_STATE_PLAN, ...plan }), stderr: `` });
    fly.commands.answer = answers({ ok: false, failures: [{ document: `.intentic/agents.json`, detail: `Unexpected token in "ann@private.test"` }] });
    const { sweep, problems } = rows();
    expect((await sweep()).kept).toBe(1);
    expect(imageOf(fly)).toBe(OLD);
    expect(await problems()).toEqual([`intentic-sbx-a stays on the version it had: its stored files cannot be converted (.intentic/agents.json). It is asked again in a day.`]);

    fly.commands.answer = answers({ unasked: `unread` });
    await sweep();
    expect(await problems()).toEqual([`intentic-sbx-a stays on the version it had: its update settings cannot be read. It is asked again in a day.`]);

    fly.commands.answer = answers({ unasked: `yes` });
    expect((await sweep()).updated).toBe(1);
    expect(await problems()).toEqual([]);
});

// The release before the question was asked is today's for a while after the platform learns to ask it: each machine would be
// probed for nothing, and then not again for a day after the release that can answer.
it(`asks an image that cannot answer on one machine only, and counts none as looked at`, async () => {
    const fly = fleet(`stopped`, 5 * HOUR_MS);
    const answers = (unasked?: string) => () => ({ exit_code: 0, stdout: JSON.stringify({ ...CLEAR_STATE_PLAN, ...(unasked === undefined ? {} : { unasked }) }), stderr: `` });
    fly.commands.answer = answers();
    const first = rows();
    expect((await first.sweep()).silent).toBe(1);
    expect(imageOf(fly)).toBe(OLD);
    expect(first.row).toEqual(expect.objectContaining({ asleepUpdateOpen: false }));
    expect(first.updates.some((update) => `asleepUpdateAt` in update)).toBe(false);

    fly.commands.answer = answers(`yes`);
    expect(await rows().sweep()).toEqual({ updated: 0, current: 0, kept: 0, silent: 0, awake: 0, failed: 0 });
    // One cut short is still taken up: its machine is on the probe.
    expect((await rows({ open: true }).sweep()).updated).toBe(1);
});
