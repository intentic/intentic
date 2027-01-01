import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { CLEAR_STATE_PLAN, type FakeFly, type FakeFlyExecAnswer, type FakeFlyMachine, installFakeFly } from "@intentic/testing/fly-fake";
import type { FlyMachineConfig } from "@intentic/sandbox-run/fly";
import type { Config } from "../../../config.js";
import { fakeGateRecord, fakeHostedAppLock, healthAnswer, machineAnswers, NO_HEALTH } from "../../../testing.js";
import {
    HostedImageKept,
    HostedImageSilent,
    HostedMachineBusy,
    type HostedSwitchOptions,
    pinnedImage,
    probeConfig,
    readPlanAnswer,
    ROLLBACK_WORDS,
    runningImageOf,
    startOnTrial,
    STATE_PLANNER,
    STATE_PROBE_ENV,
    switchHostedImage,
} from "./state-gate.js";
import * as timersPromisesOriginal from "node:timers/promises";

// The gate holds the app's lock throughout; the in-process one stands in for Postgres's.
jest.doMock(`../hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

/* The settles around a probe and a start are half a second of real time each in production, polled many times. */
jest.doMock("node:timers/promises", () => ({
    ...timersPromisesOriginal,
    setTimeout: async () => undefined,
}));

// SAFETY: the gate reads only the Fly token off the config.
const config = { hosted: { flyApiToken: `fly` } } as Config;
const errored = jest.fn();
// SAFETY: the gate calls only these three methods of its logger.
const logger = { info: jest.fn(), warn: jest.fn(), error: errored } as never;
const MACHINE = { appName: `intentic-sbx-a`, machineId: `m1` };

// What the machine was provisioned on, and the release it is being moved to.
const OLD = `ghcr.io/intentic/sandbox@sha256:${`a`.repeat(64)}`;
const NEW = `ghcr.io/intentic/sandbox@sha256:${`b`.repeat(64)}`;

// The config the machine holds now, with fields this platform never writes (Fly's own), which a rollback must keep.
const OLD_CONFIG = { image: OLD, env: { CONNECT_TOKEN: `t0k3n` }, mounts: [{ volume: `vol_1`, path: `/data` }], dns: { skip_registration: true } };
const target = (image = NEW): FlyMachineConfig => ({
    image,
    guest: { cpu_kind: `shared`, cpus: 2, memory_mb: 4096 },
    env: { CONNECT_TOKEN: `t0k3n`, SANDBOX_GRANT: `fresh` },
    mounts: [{ volume: `vol_1`, path: `/data` }],
    restart: { policy: `on-failure`, max_retries: 3 },
    auto_destroy: false,
});

// A registry beside Fly: `digest` is what it says a tag names, undefined a registry that cannot be reached.
const registry =
    (digest: string | undefined) =>
    (input: RequestInfo | URL): Promise<Response> =>
        digest === undefined
            ? Promise.reject(new Error(`registry unreachable: ${String(input)}`))
            : Promise.resolve(new Response(null, { status: 200, headers: { "docker-content-digest": digest } }));

const seeded = (state: `started` | `stopped`, digest?: string): FakeFly => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value), { passThrough: registry(digest) });
    fly.apps.add(MACHINE.appName);
    const at = new Date().toISOString();
    fly.machines.set(`m1`, {
        id: `m1`,
        app: MACHINE.appName,
        region: `iad`,
        state,
        config: structuredClone(OLD_CONFIG),
        createdAt: at,
        updatedAt: at,
    });
    return fly;
};
const configOf = (fly: FakeFly): object | undefined => fly.machines.get(`m1`)?.config;
const machineOf = (fly: FakeFly): FakeFlyMachine => {
    const machine = fly.machines.get(`m1`);
    if (machine === undefined) {
        throw new Error(`the fake holds no machine m1`);
    }
    return machine;
};
const stateOf = (fly: FakeFly): string | undefined => fly.machines.get(`m1`)?.state;
const planLine = (plan: Partial<typeof CLEAR_STATE_PLAN> | Record<string, boolean | string | object[]>): FakeFlyExecAnswer => ({
    exit_code: 0,
    stdout: `${JSON.stringify({ ...CLEAR_STATE_PLAN, ...plan })}\n`,
    stderr: ``,
});
// Moves the machine to `to`, running unless told otherwise; `kept` answers why it stayed on the version it had.
const change = (options: Partial<HostedSwitchOptions> = {}, to = target()): Promise<void> =>
    switchHostedImage(config, MACHINE, to, { start: true, logger, ...options });
const kept = (options: Partial<HostedSwitchOptions> = {}, to = target()): Promise<unknown> =>
    change(options, to).then(
        () => `the change took`,
        (error: unknown) => (error instanceof HostedImageKept ? { reason: error.reason, running: error.running, message: error.message } : error),
    );
const REFUSED = planLine({ ok: false, failures: [{ document: `notes/theme.json`, detail: `theme: not a colour` }] });

afterEach(() => {
    unstubAllGlobals();
    jest.clearAllMocks();
});

describe(`reading the planner's answer`, () => {
    it.each([
        [
            `a clear plan after other output`,
            { exitCode: 0, stdout: `npm notice\n${JSON.stringify(CLEAR_STATE_PLAN)}\n`, stderr: `` },
            { kind: `clear`, version: `9.9.9`, unasked: undefined },
        ],
        [`what it says of going in unasked`, { exitCode: 0, stdout: planLine({ unasked: `yes` }).stdout, stderr: `` }, { kind: `clear`, unasked: `yes` }],
        [`a step back, which nobody having asked never takes`, { exitCode: 0, stdout: planLine({ unasked: `yes`, downgrade: true }).stdout, stderr: `` }, { kind: `clear`, unasked: `downgrade` }],
        [
            `a refusal`,
            { exitCode: 0, stdout: REFUSED.stdout ?? ``, stderr: `` },
            { kind: `refused`, version: `9.9.9`, failures: [{ document: `notes/theme.json`, detail: `theme: not a colour` }] },
        ],
        // No plan to be had is not the planner's fault: an image from before it, or a plan newer than this platform reads.
        [`an image from before the engine`, { exitCode: 1, stdout: ``, stderr: `Error: Cannot find module '${STATE_PLANNER}'` }, { kind: `unknown` }],
        [`a format this does not read`, { exitCode: 0, stdout: JSON.stringify({ ...CLEAR_STATE_PLAN, plan: 2 }), stderr: `` }, { kind: `unknown` }],
        // A planner that ran and could not say the conversions would work has not said they would: broken, which refuses.
        [
            `a planner that threw`,
            { exitCode: 1, stdout: ``, stderr: `    at x\nTypeError: boom\n` },
            { kind: `broken`, reason: `the planner exited with status 1: TypeError: boom` },
        ],
        [`an empty answer`, { exitCode: 0, stdout: `\n`, stderr: `` }, { kind: `broken` }],
        [`an answer that is not JSON`, { exitCode: 0, stdout: `hello`, stderr: `` }, { kind: `broken` }],
        [`a plan that names no format`, { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: `` }, { kind: `broken` }],
        [`a plan whose ok is not a boolean`, { exitCode: 0, stdout: JSON.stringify({ plan: 1, ok: `false` }), stderr: `` }, { kind: `broken` }],
        [
            `a module of its own the planner imports and the image lacks`,
            {
                exitCode: 1,
                stdout: ``,
                stderr: `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/opt/sandbox/dist/store/newest-run.js' imported from ${STATE_PLANNER}\n`,
            },
            { kind: `broken` },
        ],
    ])(`reads %s`, (_, answer, verdict) => {
        expect(readPlanAnswer(answer)).toMatchObject(verdict);
    });
});

describe(`the image a machine runs`, () => {
    it(`pins a tag to the digest it resolved to, and leaves a digest or an unresolved tag as it is`, () => {
        expect(pinnedImage(`ghcr.io/intentic/sandbox:stable`, `sha256:abc`)).toBe(`ghcr.io/intentic/sandbox@sha256:abc`);
        expect(pinnedImage(`registry:5000/sandbox`, `sha256:abc`)).toBe(`registry:5000/sandbox@sha256:abc`);
        expect(pinnedImage(OLD, `sha256:other`)).toBe(OLD);
        expect(pinnedImage(`ghcr.io/intentic/sandbox:stable`, undefined)).toBe(`ghcr.io/intentic/sandbox:stable`);
    });

    it(`reads it off Fly, or off the marker a dead gate's probe left`, async () => {
        const fly = seeded(`stopped`);
        await expect(runningImageOf(config, MACHINE)).resolves.toBe(OLD);
        machineOf(fly).config = { image: NEW, env: { [STATE_PROBE_ENV]: OLD } };
        await expect(runningImageOf(config, MACHINE)).resolves.toBe(OLD);
    });

    // Fly mounts the volume read-write with a network, so the platform's credentials stay out of the probe.
    it(`probes with the target image and volume, nothing booted, and no credentials`, () => {
        const probe = probeConfig(target(), OLD);
        expect(probe).toMatchObject({ image: NEW, mounts: [{ volume: `vol_1`, path: `/data` }], restart: { policy: `no` } });
        expect(probe.init?.entrypoint?.slice(0, 2)).toEqual([`/bin/sh`, `-c`]);
        expect(probe.env).toEqual({ [STATE_PROBE_ENV]: OLD });
    });
});

describe(`switching a machine's image under the state gate`, () => {
    it(`asks the target's planner over the volume, then applies the target and starts it`, async () => {
        const fly = seeded(`stopped`);
        await change();
        const [exec] = fly.called(`POST`, `/machines/m1/exec`);
        expect(exec?.body).toEqual({
            command: [`/usr/local/bin/node`, STATE_PLANNER, `--workspace`, `/data/work`, `--history`, `/data/history`],
            timeout: 60,
        });
        // Probe first, then the real config: the planner ran before the new daemon could touch anything.
        expect(fly.called(`POST`, `/machines/m1`)).toHaveLength(2);
        const lastUpdate = fly.calls.findLastIndex((call) => call.method === `POST` && call.path.endsWith(`/machines/m1`));
        expect(fly.indexOf(`POST`, `/machines/m1/exec`)).toBeLessThan(lastUpdate);
        expect(configOf(fly)).toEqual(target());
        expect(stateOf(fly)).toBe(`started`);
    });

    // Fly moved the machine since its row was written: `vol_1` is being deleted, and the owner's files are on `vol_moved`.
    it.each([
        [`onto another image`, NEW],
        [`on the image it runs`, OLD],
    ])(`keeps the disk the machine mounts, probe included, %s`, async (_, image) => {
        const fly = seeded(`stopped`);
        machineOf(fly).config = { ...OLD_CONFIG, mounts: [{ volume: `vol_moved`, path: `/data` }] };
        await change({}, target(image));
        const mounted = fly.called(`POST`, `/machines/m1`).map((call) => (call.body as { config: FlyMachineConfig }).config.mounts);
        expect(new Set(mounted.map((mounts) => JSON.stringify(mounts)))).toEqual(new Set([JSON.stringify([{ volume: `vol_moved`, path: `/data` }])]));
        expect(configOf(fly)).toMatchObject({ image });
    });

    it(`leaves a stopped machine stopped when no start is asked for`, async () => {
        const fly = seeded(`stopped`);
        await change({ start: false });
        expect(configOf(fly)).toEqual(target());
        expect(stateOf(fly)).toBe(`stopped`);
    });

    it(`converts nothing on the digest the machine already runs, so it asks nothing`, async () => {
        const fly = seeded(`started`);
        await change({}, target(OLD));
        expect(fly.called(`POST`, `/machines/m1/exec`)).toEqual([]);
        expect(fly.called(`POST`, `/machines/m1`)).toHaveLength(1);
        expect(configOf(fly)).toEqual(target(OLD));
    });

    it(`refuses a target that cannot convert this sandbox's state, and puts the machine back as it was`, async () => {
        const fly = seeded(`started`);
        fly.commands.answer = () => REFUSED;
        expect(await kept()).toEqual({
            reason: `refused`,
            running: true,
            message: `intentic 9.9.9 cannot convert this sandbox's stored state, so the update was stopped before it began and the sandbox stays on the version it had (notes/theme.json: theme: not a colour)`,
        });
        // Fly's own fields survive the round trip: this is the config the machine had, not a recomposition of it.
        expect(configOf(fly)).toEqual(OLD_CONFIG);
        expect(stateOf(fly)).toBe(`started`);
    });

    it(`keeps the image but takes the new config when a refusal asks to`, async () => {
        const fly = seeded(`started`);
        fly.commands.answer = () => REFUSED;
        expect(await kept({ keepImage: true })).toMatchObject({ reason: `refused` });
        expect(configOf(fly)).toEqual({ ...target(), image: OLD });
    });

    // THE FAIL-SAFE: no plan is the update as it ran before the gate, never a machine left without one.
    it.each([
        [`the image is from before the engine`, () => ({ exit_code: 1, stdout: ``, stderr: `Error: Cannot find module '${STATE_PLANNER}'` })],
        [
            `the probe itself cannot be asked`,
            () => {
                throw new Error(`exec is down`);
            },
        ],
    ])(`switches as before the gate when %s`, async (_, plan) => {
        const fly = seeded(`stopped`);
        fly.commands.answer = machineAnswers({ plan });
        await change();
        expect(configOf(fly)).toEqual(target());
        expect(stateOf(fly)).toBe(`started`);
    });

    // A planner that crashed has not said the conversions would work: not an image to boot over this sandbox's files.
    it(`keeps the machine's version when the planner itself broke, and says so`, async () => {
        const fly = seeded(`started`);
        fly.commands.answer = machineAnswers({ plan: () => ({ exit_code: 1, stdout: ``, stderr: `TypeError: boom\n` }) });
        expect(await kept()).toEqual({
            reason: `refused`,
            running: true,
            message: `the new version could not check this sandbox's stored state (the planner exited with status 1: TypeError: boom), so the update was stopped before it began and the sandbox stays on the version it had`,
        });
        expect(configOf(fly)).toEqual(OLD_CONFIG);
        expect(stateOf(fly)).toBe(`started`);
    });

    // Its probe cannot start either (no plan, so the switch goes ahead as it always did), and then the real start fails.
    it(`puts the previous version back and starts it when the new one does not start`, async () => {
        const fly = seeded(`started`);
        fly.fail({ imageWontStart: NEW });
        expect(await kept()).toEqual({
            reason: `rolled-back`,
            running: true,
            message: expect.stringMatching(
                /^the new version did not start, so the sandbox was put back on the version it had: fly machine m1 did not start/u,
            ),
        });
        expect(configOf(fly)).toEqual(OLD_CONFIG);
        expect(stateOf(fly)).toBe(`started`);
    });

    // THE NEW VERSION IS JUDGED BY ITS DAEMON (daemon-health.test.ts), not by Fly's word that the machine started.
    it.each([
        [
            `its daemon reads failed`,
            { health: () => healthAnswer({ boot: { ready: true }, state: { journal: `failed` } }) },
            true,
            `it could not convert this sandbox's stored files, and put them back as they were`,
        ],
        [`it never checks in with the platform`, {}, false, `it did not check in with the platform within 3 minutes of starting`],
    ])(`puts the previous version back, running, when %s`, async (_, answers, checksIn, reason) => {
        const fly = seeded(`stopped`);
        fly.commands.answer = machineAnswers(answers);
        expect(await kept({ record: fakeGateRecord({}, checksIn).record })).toEqual({
            reason: `rolled-back`,
            running: true,
            message: `the new version did not come up, so the sandbox was put back on the version it had: ${reason}`,
        });
        expect(configOf(fly)).toEqual(OLD_CONFIG);
        expect(stateOf(fly)).toBe(`started`);
    });

    // A probe a dead gate left is never the config to go back to: its marker names the image, the target the rest.
    it(`goes back to the image a dead gate's probe marker names`, async () => {
        const fly = seeded(`stopped`);
        machineOf(fly).config = { ...probeConfig(target(), OLD) };
        fly.commands.answer = () => REFUSED;
        expect(await kept()).toMatchObject({ reason: `refused` });
        expect(configOf(fly)).toEqual({ ...target(), image: OLD });
        expect(stateOf(fly)).toBe(`started`);
    });

    // Fly refuses an exec in a machine that is still coming up, and that refusal would read as "no plan", which goes ahead.
    it(`waits for a probe that is still starting before asking it, so its refusal is heard`, async () => {
        const fly = seeded(`started`);
        fly.fail({ startingReads: 3 });
        fly.commands.answer = () => REFUSED;
        expect(await kept()).toMatchObject({ reason: `refused` });
        expect(configOf(fly)).toEqual(OLD_CONFIG);
    });

    // A registry that will not answer: Fly resolved the tag for the probe, and that digest is what the switch applies.
    it.each([
        [`the registry's digest`, `sha256:${`c`.repeat(64)}`, `ghcr.io/intentic/sandbox@sha256:${`c`.repeat(64)}`],
        [`the digest the probe ran when the registry cannot say`, undefined, `ghcr.io/intentic/sandbox@sha256:m1`],
    ])(`pins a target named by a tag to %s, so the probe and the switch run one image`, async (_, digest, applied) => {
        const fly = seeded(`stopped`, digest);
        await change({}, target(`ghcr.io/intentic/sandbox:stable`));
        expect(fly.called(`POST`, `/machines/m1`)[0]?.body).toMatchObject({
            config: { image: digest === undefined ? `ghcr.io/intentic/sandbox:stable` : applied },
        });
        expect(configOf(fly)).toMatchObject({ image: applied });
    });
});

/* ONE CHANGE AT A TIME. A second gate on the same machine would replace the first one's probe under its exec, whose
 * failure reads as "no plan" and goes ahead: the first gate's refusal would be lost. */
describe(`two changes to one machine`, () => {
    // Runs `second` from inside the first change's probe, which then refuses.
    const during = async (second: () => Promise<unknown>) => {
        const fly = seeded(`started`);
        const execs: number[] = [];
        let other: Promise<unknown> | undefined;
        fly.commands.answer = () => {
            execs.push(fly.calls.length);
            other ??= second();
            return REFUSED;
        };
        expect(await kept()).toMatchObject({ reason: `refused` });
        const answered = await other;
        expect(configOf(fly)).toEqual(OLD_CONFIG);
        expect(stateOf(fly)).toBe(`started`);
        return { fly, execs, answered };
    };

    it.each([
        [`change that will not wait`, () => kept({ busy: `refuse` })],
        [
            `start of an image on trial`,
            () =>
                startOnTrial(config, MACHINE, { record: fakeGateRecord({ unprovenImage: NEW, previousImage: OLD }).record }).catch(
                    (error: unknown) => error,
                ),
        ],
    ])(`refuses a second %s while the first is mid-probe, and the first's refusal stands`, async (_, second) => {
        const { execs, answered } = await during(second);
        expect(answered).toBeInstanceOf(HostedMachineBusy);
        expect(execs).toHaveLength(1);
    });

    it(`runs a second change that waits after the first, never inside it`, async () => {
        const { fly, execs, answered } = await during(() => kept());
        expect(answered).toMatchObject({ reason: `refused` });
        // Between the two execs: the first gate putting the machine back, then the second one's probe.
        const writes = fly.calls.slice(execs[0], execs[1]).filter((call) => call.method === `POST` && call.path.endsWith(`/machines/m1`));
        expect(writes.map((call) => call.body)).toMatchObject([{ config: { image: OLD } }, { config: { image: NEW } }]);
    });
});

/* A ROLLBACK THAT FAILS IS LOUD: an error line naming the machine and both images, and the row stamped so hosted health
 * reports it. */
it(`logs a rollback that fails with the machine and both versions, and records it on the machine's row`, async () => {
    seeded(`started`).fail({ machineWontStart: true });
    const { record, updates } = fakeGateRecord();
    expect(await kept({ record })).toMatchObject({ reason: `rolled-back`, running: false });
    expect(errored).toHaveBeenCalledWith(
        expect.objectContaining({ app: MACHINE.appName, machineId: `m1`, previousImage: OLD, targetImage: NEW }),
        expect.stringContaining(`putting the previous version back failed`),
    );
    // Stranded, not moved: the row keeps no way back to a version the machine is not on either.
    expect(updates).toEqual([{ strandedAt: expect.any(Date), strandedDetail: expect.stringContaining(`moving ${OLD} to ${NEW}`) }]);
});

/* WHAT THE ROW KEEPS. A change that took leaves the version it replaced as the way back; one the gate could not judge is
 * on trial, and its next start is judged; a version put back is what the row names again. */
describe(`what the machine's row keeps`, () => {
    const STANDING = { probationSince: new Date(0), probationStrikes: 2, skippedDigest: `sha256:${`e`.repeat(64)}` };

    // Proven, the new image is on probation from the moment its daemon came up (hosted-probation.ts). The watch's own way
    // back is not: it has no earlier version, and two failing ones would be sent to each other for ever.
    it.each([
        [`keeps the version a change replaced as the way back`, {}, { unprovenImage: null, probationSince: expect.any(Date) }],
        [`puts no probation on a change that asks for none`, { probation: false }, { unprovenImage: null, probationSince: null }],
        [`puts a change applied to a stopped machine on trial`, { start: false }, { unprovenImage: NEW, probationSince: null }],
    ])(`%s, and ends what stood for the image replaced`, async (_, options, fields) => {
        const fly = seeded(`stopped`);
        fly.commands.answer = machineAnswers({});
        const { record, row } = fakeGateRecord(STANDING);
        await change({ ...options, record });
        expect(row).toMatchObject({ previousImage: OLD, previousEnvironmentHash: null, skippedDigest: null, probationStrikes: 0, ...fields });
        expect(row.probationSince).not.toEqual(STANDING.probationSince);
    });

    it(`writes the target's overlay facts beside the image, and keeps the recipe the replaced overlay carried`, async () => {
        const overlay = `registry.fly.io/intentic-sbx-a@sha256:${`c`.repeat(64)}`;
        const fly = seeded(`stopped`);
        machineOf(fly).config = { ...OLD_CONFIG, image: overlay };
        fly.commands.answer = machineAnswers({});
        const { record, row } = fakeGateRecord({ image: overlay, environmentHash: `h-old`, baseImage: `ghcr.io/intentic/sandbox:stable` });
        await change({
            record,
            facts: { environmentHash: `h-new`, baseImage: `ghcr.io/intentic/sandbox:stable`, baseDigest: `sha256:${`d`.repeat(64)}` },
        });
        expect(row).toMatchObject({
            image: NEW,
            environmentHash: `h-new`,
            baseDigest: `sha256:${`d`.repeat(64)}`,
            previousImage: overlay,
            previousEnvironmentHash: `h-old`,
            unprovenImage: null,
        });
    });

    /* A STOP FROM OUTSIDE IS NOT A VERDICT. The daemon's own idle-stop, or an operator's stop, mid-wait: the version is
     * neither kept as proven nor rolled back and restarted, but left on trial for whatever starts it next. */
    it(`leaves the version on trial, stopped, when the machine is stopped while its daemon is waited for`, async () => {
        const fly = seeded(`stopped`);
        fly.commands.answer = machineAnswers({
            health: (_asked, machine) => {
                machine.state = `stopped`;
                machine.exit = { exitCode: 0 };
                return NO_HEALTH;
            },
        });
        const { record, row } = fakeGateRecord();
        await change({ record });
        expect(configOf(fly)).toEqual(target());
        expect(stateOf(fly)).toBe(`stopped`);
        expect(row).toMatchObject({ previousImage: OLD, unprovenImage: NEW });
    });
});

// The machine already moved to the new version.
const onNew = (state: `started` | `stopped`) => {
    const fly = seeded(state);
    machineOf(fly).config = { ...target() };
    return fly;
};

/* AN IMAGE ON TRIAL IS JUDGED BY ITS NEXT START: the wake after a rebuild applied while the machine slept, or a restart
 * that keeps its digest. It goes back to the kept version when its daemon does not come up. */
describe(`an image on trial`, () => {
    it(`is kept once a start sees its daemon come up, and the way back stays the version before it`, async () => {
        const fly = onNew(`stopped`);
        fly.commands.answer = machineAnswers({});
        const { record, updates } = fakeGateRecord({ unprovenImage: NEW, previousImage: OLD });
        await startOnTrial(config, MACHINE, { record, logger });
        expect(stateOf(fly)).toBe(`started`);
        // Proven now, so on probation from now.
        expect(updates).toEqual([
            { previousImage: OLD, previousEnvironmentHash: null, unprovenImage: null, probationSince: expect.any(Date), probationStrikes: 0 },
        ]);
    });

    it(`goes back to the kept version, composed around this machine's config, when its daemon does not come up`, async () => {
        const fly = onNew(`stopped`);
        fly.commands.answer = machineAnswers({ health: () => healthAnswer({ state: { journal: `failed` } }) });
        const { record, row } = fakeGateRecord({ image: NEW, environmentHash: `h-new`, unprovenImage: NEW, previousImage: OLD });
        const compose = (image: string, environmentHash: string | null): FlyMachineConfig => ({
            ...target(image),
            env: { COMPOSED: environmentHash ?? `stock` },
        });
        await expect(startOnTrial(config, MACHINE, { record, compose, logger })).rejects.toMatchObject({ reason: `rolled-back`, running: true });
        expect(configOf(fly)).toEqual(compose(OLD, null));
        expect(stateOf(fly)).toBe(`started`);
        // The row names the version it runs again, and keeps nothing before it.
        expect(row).toMatchObject({ image: null, environmentHash: null, previousImage: null, unprovenImage: null });
    });

    it(`goes back on the disk the machine mounts, not the one its row still names`, async () => {
        const fly = onNew(`stopped`);
        machineOf(fly).config = { ...machineOf(fly).config, mounts: [{ volume: `vol_moved`, path: `/data` }] };
        fly.commands.answer = machineAnswers({ health: () => healthAnswer({ state: { journal: `failed` } }) });
        const { record } = fakeGateRecord({ image: NEW, unprovenImage: NEW, previousImage: OLD });
        await expect(startOnTrial(config, MACHINE, { record, compose: target, logger })).rejects.toMatchObject({ reason: `rolled-back` });
        expect(configOf(fly)).toMatchObject({ image: OLD, mounts: [{ volume: `vol_moved`, path: `/data` }] });
    });

    it(`is judged when a change keeps its digest, and put back like any other`, async () => {
        const fly = onNew(`started`);
        fly.commands.answer = machineAnswers({ health: () => NO_HEALTH });
        const { record } = fakeGateRecord({ unprovenImage: NEW, previousImage: OLD });
        expect(await kept({ record })).toMatchObject({ reason: `rolled-back` });
        // Its own digest converts nothing: no planner was asked.
        expect(fly.called(`POST`, `/machines/m1/exec`).filter((call) => JSON.stringify(call.body).includes(STATE_PLANNER))).toEqual([]);
        expect(machineOf(fly).config).toMatchObject({ image: OLD });
    });

    it(`is simply started once no longer on trial`, async () => {
        const fly = onNew(`stopped`);
        const { record, updates } = fakeGateRecord({ previousImage: OLD });
        await startOnTrial(config, MACHINE, { record, logger });
        expect(stateOf(fly)).toBe(`started`);
        expect(fly.called(`POST`, `/machines/m1/exec`)).toEqual([]);
        expect(updates).toEqual([]);
    });
});

/* THE OWNER'S ROLLBACK is a change like any other, told in its own words, and pressing it twice goes forward again. */
describe(`going back`, () => {
    const back = { ...target(), image: OLD };

    it(`names a refused rollback as a rollback`, async () => {
        seeded(`started`).commands.answer = () => REFUSED;
        expect(await kept({ words: ROLLBACK_WORDS })).toMatchObject({
            message: expect.stringContaining(`so the rollback was stopped before it began`),
        });
    });

    // Also when the image left was still on trial: it is the way forward, never seen healthy or not.
    it.each([[null], [NEW]])(
        `keeps the version it left as the way forward, and the digest it was asked to skip (on trial: %s)`,
        async (unprovenImage) => {
            onNew(`stopped`).commands.answer = machineAnswers({});
            const { record, row } = fakeGateRecord({ unprovenImage, previousImage: OLD });
            const skip = `sha256:${`b`.repeat(64)}`;
            await change({ record, skip, words: ROLLBACK_WORDS }, back);
            expect(row).toMatchObject({ previousImage: NEW, skippedDigest: skip, unprovenImage: null });
        },
    );

    // The version before an image on trial is both what the rollback moves to and the "last good" one: when it does not
    // come up, the machine goes back to the image it held, not onto the version that just failed (2026-10 bug hunt).
    it(`puts the image it held back when the version before an image on trial does not come up`, async () => {
        const fly = onNew(`stopped`);
        fly.commands.answer = machineAnswers({
            health: (_asked, machine) =>
                machine.config[`image`] === OLD ? NO_HEALTH : healthAnswer({ boot: { ready: true }, state: { journal: `none` } }),
        });
        const { record, row } = fakeGateRecord({ unprovenImage: NEW, previousImage: OLD });
        expect(await kept({ record, words: ROLLBACK_WORDS }, back)).toMatchObject({
            reason: `rolled-back`,
            running: true,
            message: expect.stringMatching(/^the earlier version did not come up/u),
        });
        expect(machineOf(fly)).toMatchObject({ state: `started`, config: { image: NEW } });
        // Nothing was learned about either version: the way back and the trial stand as they were.
        expect(row).toMatchObject({ previousImage: OLD, unprovenImage: NEW });
    });
});

// (2027-01-01) The update of a sleeping sandbox (hosted-asleep.ts): nobody pressed anything, so only a yes of the target's own
// planner puts it in, and anything short of one leaves the machine exactly as it slept.
describe(`a change nobody asked for`, () => {
    const unasked = (options: Partial<HostedSwitchOptions> = {}) => kept({ start: false, unasked: true, busy: `refuse`, ...options });

    it(`goes in on the target's yes and is left asleep, on trial, with the old version kept to go back to`, async () => {
        const fly = seeded(`stopped`);
        fly.commands.answer = () => planLine({ unasked: `yes` });
        const { record, row } = fakeGateRecord();
        await expect(unasked({ record })).resolves.toBe(`the change took`);
        expect(configOf(fly)).toEqual(target());
        expect(stateOf(fly)).toBe(`stopped`);
        expect(row).toMatchObject({ unprovenImage: NEW, previousImage: OLD, probationSince: null });
    });

    it.each([
        [`the owner turned updates off`, () => planLine({ unasked: `off` }), /sleeps: off/, false],
        [`the version cannot say, being from before it was asked`, () => planLine({}), /does not say/, true],
        [`there is no planner to ask`, () => ({ exit_code: 1, stdout: ``, stderr: `Error: Cannot find module '${STATE_PLANNER}'` }), /predates/, true],
        [`its files would not convert`, () => REFUSED, /not a colour/, false],
    ])(`stays as it slept when %s`, async (_, answer, why, silent) => {
        const fly = seeded(`stopped`);
        fly.commands.answer = answer;
        const { record, updates } = fakeGateRecord();
        const error: unknown = await change({ start: false, unasked: true, busy: `refuse`, record }).catch((thrown: unknown) => thrown);
        expect(error).toMatchObject({ reason: `refused`, running: false, message: expect.stringMatching(why) });
        // Said of the image, not of this machine: the sweep asks it of no other.
        expect(error instanceof HostedImageSilent).toBe(silent);
        expect(configOf(fly)).toEqual(OLD_CONFIG);
        expect(stateOf(fly)).toBe(`stopped`);
        expect(updates).toEqual([]);
    });

    it(`touches no machine that runs, and takes up the probe a dead gate left running`, async () => {
        const fly = seeded(`started`);
        await expect(unasked()).resolves.toBeInstanceOf(HostedMachineBusy);
        expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);

        machineOf(fly).config = { image: NEW, env: { [STATE_PROBE_ENV]: OLD }, mounts: OLD_CONFIG.mounts };
        fly.commands.answer = () => planLine({ unasked: `off` });
        await expect(unasked()).resolves.toMatchObject({ reason: `refused`, running: false });
        expect(configOf(fly)).toEqual({ ...target(), image: OLD });
        expect(stateOf(fly)).toBe(`stopped`);
    });
});
