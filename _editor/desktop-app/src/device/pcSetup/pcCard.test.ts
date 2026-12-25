import type { LocalCheckRow, LocalFirstTask, LocalPcCheck } from "@intentic/web/local-host";
import { carriesMove, checksPassed, minutesLeft, pcCardPhase, type PcCardInput, pcSteps, unmetRows } from "./pcCard";

// What This computer's card for this PC says, from what the app last said about the PC, its setup, who is signed in,
// whether a sandbox runs here already, and the first task.

const row = (id: string, state: LocalCheckRow[`state`]): LocalCheckRow => ({ id, state, label: id, detail: undefined, admin: false });
const check = (state: LocalPcCheck[`state`], rows: readonly LocalCheckRow[] = []): LocalPcCheck => ({
    state,
    rows,
    machine: `Windows 11, 16 GB memory`,
    restart: true,
    admin: true,
    downloadBytes: 3_000_000_000,
    minutes: 20,
    engine: `intentic`,
});
const task = (state: LocalFirstTask[`state`]): LocalFirstTask => ({ folder: `C:\\code\\shop`, text: `Fix the tests`, queuedAt: 1, state, reason: undefined });
const running = { state: `running`, step: undefined, percent: 62 } as const;

// Each row over a first launch on Windows: the check says this PC needs its setup, nobody is signed in, nothing pressed.
const FIRST_LAUNCH: PcCardInput = { os: `windows`, check: check(`needsSetup`), setup: { state: `idle` }, signedIn: false, hostsSandboxes: false, firstTask: undefined };
const READY = { check: check(`ready`) };

it.each<[string, Partial<PcCardInput>, ReturnType<typeof pcCardPhase>]>([
    [`a first launch`, {}, `needsSetup`],
    [`a setup off Windows`, { os: `linux`, setup: running }, `hidden`],
    // The setup's own state is newer than the check made before it.
    [`a setup under way`, { check: check(`cantRun`), setup: running }, `settingUp`],
    [`a setup waiting for a restart`, { check: undefined, setup: { state: `waiting`, for: `restart` } }, `restart`],
    [`a setup waiting for Windows' permission`, { setup: { state: `waiting`, for: `admin` } }, `admin`],
    [`a setup waiting for a sign-out`, { ...READY, setup: { state: `waiting`, for: `signOut` } }, `signOut`],
    [`a setup that failed`, { check: check(`unknown`), setup: { state: `failed`, reason: `boom` } }, `setupFailed`],
    [`a finished setup`, { setup: { state: `ready` } }, `hidden`],
    [`no check yet`, { check: undefined }, `checking`],
    // A sandbox running here shows the PC was ready for one.
    [`a check under way on a PC with sandboxes`, { check: check(`checking`), hostsSandboxes: true }, `hidden`],
    [`a check that could not read this PC`, { check: check(`unknown`) }, `checkUnknown`],
    [`a PC that cannot run agents`, { check: check(`cantRun`), hostsSandboxes: true }, `cantRun`],
    [`a ready PC`, READY, `hidden`],
    [`a first task waiting on the sign-in`, { ...READY, firstTask: task(`queued`) }, `signIn`],
    // Nothing heard of who is signed in yet is not "signed out".
    [`nothing heard of the sign-in`, { ...READY, signedIn: undefined }, `hidden`],
    [`a first task signed in for`, { ...READY, signedIn: true, firstTask: task(`queued`) }, `hidden`],
    [`a first task that failed to start`, { ...READY, signedIn: true, firstTask: task(`failed`) }, `firstTaskFailed`],
])(`says of %s`, (_, input, phase) => {
    expect(pcCardPhase({ ...FIRST_LAUNCH, ...input })).toBe(phase);
});

it(`counts what is met and lists only what is still to do, with the minutes a running setup has left`, () => {
    const rows = [row(`memory`, `met`), row(`wsl`, `ours`), row(`virtualization`, `met`), row(`disk-space`, `yours`), row(`slat`, `blocked`)];
    expect(unmetRows(check(`needsSetup`, rows)).map((each) => each.id)).toEqual([`wsl`, `disk-space`, `slat`]);
    expect([checksPassed(check(`needsSetup`, rows)), checksPassed(check(`needsSetup`))]).toEqual([{ met: 2, total: 5 }, undefined]);
    expect([running, { ...running, percent: 100 }, { state: `idle` } as const].map((setup) => minutesLeft(check(`needsSetup`), setup))).toEqual([8, undefined, undefined]);
});

// One press is the next at any time: this PC's setup, the sign-in while the PC's setup runs or is done, then the task.
it.each<[Parameters<typeof pcSteps>, ReturnType<typeof pcSteps>]>([
    [[`needsSetup`, true, `none`], { pc: `current`, account: `todo`, task: `locked` }],
    [[`settingUp`, true, `none`], { pc: `running`, account: `current`, task: `locked` }],
    [[`signIn`, true, `none`], { pc: `done`, account: `current`, task: `locked` }],
    [[`restart`, true, `none`], { pc: `attention`, account: `todo`, task: `locked` }],
    [[`setupFailed`, true, `none`], { pc: `failed`, account: `todo`, task: `locked` }],
    [[`needsSetup`, false, `none`], { pc: `current`, account: `done`, task: `todo` }],
    [[`settingUp`, false, `none`], { pc: `running`, account: `done`, task: `current` }],
    [[`needsSetup`, true, `draft`], { pc: `current`, account: `todo`, task: `current` }],
    [[`signIn`, true, `failed`], { pc: `done`, account: `current`, task: `failed` }],
    [[`firstTaskFailed`, false, `failed`], { pc: `done`, account: `done`, task: `failed` }],
])(`stands the three steps for %j`, (at, steps) => {
    expect(pcSteps(...at)).toEqual(steps);
});

it(`tells the engine's move while its own setup makes it, so the engine card stands back`, () => {
    const moving = check(`needsSetup`, [row(`engine`, `ours`), row(`engine-move`, `ours`)]);
    const moved = check(`needsSetup`, [row(`engine`, `ours`), row(`engine-move`, `met`)]);
    expect([carriesMove(`restart`, moving), carriesMove(`restart`, moved)]).toEqual([true, false]);
    // A setup under way is changing the engine whatever the check before it said; a ready PC's card is not about it.
    expect([carriesMove(`settingUp`, undefined), carriesMove(`signIn`, moving)]).toEqual([true, false]);
});
