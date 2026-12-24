import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type FakeFly, type FakeFlyExecAnswer, installFakeFly } from "@intentic/testing/fly-fake";
import type { Config } from "../../../config.js";
import { healthAnswer, machineAnswers, NO_HEALTH } from "../../../testing.js";
import {
    awaitDaemon,
    baselineOf,
    crashLoopRestartsOf,
    type DaemonBaseline,
    HEALTH_POLL_MS,
    JOURNAL_BUDGET_MS,
    READY_BUDGET_MS,
    readDaemonHealth,
} from "./daemon-health.js";
import * as timersPromisesOriginal from "node:timers/promises";

/* The poll's pause is two seconds of real time in production; the wait is bounded by a count of looks as well. */
jest.doMock("node:timers/promises", () => ({ ...timersPromisesOriginal, setTimeout: async () => undefined }));

// SAFETY: the wait reads only the Fly token off the config.
const config = { hosted: { flyApiToken: `fly` } } as Config;
const MACHINE = { appName: `intentic-sbx-a`, machineId: `m1` };

const started = (answers: Parameters<typeof machineAnswers>[0] = {}): FakeFly => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value));
    fly.apps.add(MACHINE.appName);
    const at = new Date().toISOString();
    fly.machines.set(`m1`, { id: `m1`, app: MACHINE.appName, region: `iad`, state: `started`, config: {}, createdAt: at, updatedAt: at });
    fly.commands.answer = machineAnswers(answers);
    return fly;
};
// A start this wait saw begin, so a check-in is waited for.
const FRESH: DaemonBaseline = { read: true, exitedAt: undefined, running: false };
const wait = (checkedIn?: () => Promise<boolean>, baseline = FRESH) => awaitDaemon(config, MACHINE, baseline, checkedIn);

const vitals = (node: string, restarts: number): string => JSON.stringify({ node, lagMs: null, restarts, uptimeS: 41, pressure: null });
const says = (stdout: string): FakeFlyExecAnswer => ({ exit_code: 0, stdout, stderr: `` });

afterEach(() => {
    unstubAllGlobals();
});

// A daemon older than the boot report, and one older than the conversion engine, answer ready and closed; a field of an
// unexpected shape is a field that is not there, never a reason to drop the whole answer.
it.each([
    [
        { boot: { ready: true }, state: { journal: `none`, engine: 3 } },
        { ready: true, journal: `closed` },
    ],
    [
        { boot: { ready: false }, state: { journal: `open` } },
        { ready: false, journal: `open` },
    ],
    [
        { boot: { ready: true }, state: { journal: `failed` } },
        { ready: true, journal: `failed` },
    ],
    [{ ok: true }, { ready: true, journal: `closed` }],
    [{ ready: false }, { ready: false, journal: `closed` }],
    [
        { boot: `yes`, state: { journal: 7 } },
        { ready: true, journal: `closed` },
    ],
    [[1, 2], undefined],
])(`reads /health %j as %j`, (body, answer) => {
    expect<unknown>(readDaemonHealth(JSON.stringify(body))).toEqual(answer);
});

it.each([
    [vitals(`restarting`, 3), 3],
    [vitals(`restarting`, 2), undefined],
    // Restarted and up again: it recovered.
    [vitals(`up`, 5), undefined],
    [`<html>not found</html>`, undefined],
    [JSON.stringify({ restarts: 3 }), undefined],
])(`reads netd's vitals %s as a crash loop of %s`, (stdout, restarts) => {
    expect(crashLoopRestartsOf(stdout)).toBe(restarts);
});

describe(`waiting for the daemon`, () => {
    it(`waits through the conversion and for the check-in, then reads up`, async () => {
        const answers = [
            NO_HEALTH,
            healthAnswer({ boot: { ready: false }, state: { journal: `none` } }),
            healthAnswer({ boot: { ready: true }, state: { journal: `open` } }),
        ];
        let asks = 0;
        started({
            health: (asked) => {
                asks = asked + 1;
                return answers[asked] ?? healthAnswer({ boot: { ready: true } });
            },
        });
        const checkIns = [false, false, false, false, true];
        await expect(wait(async () => checkIns.shift() ?? true)).resolves.toEqual({ kind: `up`, slow: false });
        expect(checkIns).toEqual([]);
        expect(asks).toBe(5);
    });

    // A machine that was already running booted before this wait began: its check-in happened before it, not after.
    it(`waits for no check-in from a machine that was already running`, async () => {
        started();
        await expect(wait(async () => false, await baselineOf(config, MACHINE))).resolves.toEqual({ kind: `up`, slow: false });
    });

    // Fly restarts a crashed process (on-failure), so the machine can read started while its version keeps falling over.
    it.each([
        [`exits`, { exitCode: 1 }, `it exited with status 1 as it started`],
        [`runs out of memory`, { exitCode: 137, oomKilled: true }, `it ran out of memory as it started`],
    ])(`reads a daemon that %s as down, even while Fly restarts it`, async (_, exit, reason) => {
        started({
            health: (asked, machine) => {
                machine.exit = exit;
                return asked === 0 ? NO_HEALTH : healthAnswer({ boot: { ready: true } });
            },
        });
        await expect(wait()).resolves.toEqual({ kind: `down`, reason });
    });

    // With no baseline an exit cannot be told from an earlier one, so none is read as this start's.
    it(`reads no exit as this start's when the machine could not be read before it`, async () => {
        const fly = started({ health: () => healthAnswer({ boot: { ready: true } }) });
        Object.assign(fly.machines.get(`m1`) ?? {}, { exit: { exitCode: 1 } });
        await expect(wait(undefined, { ...FRESH, read: false })).resolves.toEqual({ kind: `up`, slow: false });
    });

    // Fly restarts a running machine to apply a config: a clean stop the machine came back from is no verdict at all.
    it(`waits through a clean stop the machine came back from, and ends on one it stays down after`, async () => {
        started({
            health: (asked, machine) => {
                machine.exit = { exitCode: 0 };
                return asked === 0 ? NO_HEALTH : healthAnswer({ boot: { ready: true } });
            },
        });
        await expect(wait()).resolves.toEqual({ kind: `up`, slow: false });
        started({
            health: (_asked, machine) => {
                Object.assign(machine, { exit: { exitCode: 0 }, state: `stopped` });
                return NO_HEALTH;
            },
        });
        await expect(wait()).resolves.toMatchObject({ kind: `interrupted` });
        started({
            health: (_asked, machine) => {
                machine.state = `stopped`;
                return NO_HEALTH;
            },
        });
        await expect(wait()).resolves.toEqual({ kind: `down`, reason: `its machine reads stopped before the new version was ready` });
    });

    it.each([
        [`never answers`, () => NO_HEALTH, READY_BUDGET_MS, `its daemon did not answer within 3 minutes of starting`],
        [
            `never commits its journal`,
            () => healthAnswer({ boot: { ready: false }, state: { journal: `open` } }),
            JOURNAL_BUDGET_MS,
            `it was still converting this sandbox's stored files after 10 minutes`,
        ],
    ])(`gives up on a daemon that %s once its budget is spent`, async (_, health, budget, reason) => {
        let asks = 0;
        started({
            health: () => {
                asks += 1;
                return health();
            },
        });
        await expect(wait()).resolves.toEqual({ kind: `down`, reason });
        expect(asks).toBe(budget / HEALTH_POLL_MS);
    });

    it(`keeps a daemon still booting when the budget ends with its journal never open, unless it never checked in`, async () => {
        started({ health: () => healthAnswer({ boot: { ready: false }, state: { journal: `none` } }) });
        await expect(wait()).resolves.toEqual({ kind: `up`, slow: true });
        await expect(wait(async () => false)).resolves.toEqual({
            kind: `down`,
            reason: `it did not check in with the platform within 3 minutes of starting`,
        });
    });

    // netd is PID 1: a daemon that crashes on every start never exits the machine. One that dies before it names netd's
    // ports leaves netd listening on nothing, and its file is netd's word then.
    it.each([[`vitals`], [`vitalsFile`]])(`goes back at the first look netd's %s says the daemon keeps crashing`, async (source) => {
        const fly = started({ health: () => NO_HEALTH, [source]: () => says(vitals(`restarting`, 4)) });
        await expect(wait()).resolves.toEqual({ kind: `down`, reason: `its daemon kept crashing: netd restarted it 4 times in ten minutes` });
        expect(fly.called(`POST`, `/machines/m1/exec`)).toHaveLength(source === `vitals` ? 2 : 3);
    });
});
