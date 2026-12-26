import type { BootReport } from "@intentic/api-contract";
import { HAND_OVER_CEILING_MS, hostedWaitView, machineStartable, type HostedWaitInput, type WaitStep } from "../hostedWait";

const MINUTE = 60_000;

// A wait with nothing known yet: every case below is this plus the facts it is about. A down reading counts as settled
// unless the case is about how long it has held.
const wait = (over: Partial<HostedWaitInput> = {}): HostedWaitInput => ({
    machine: undefined,
    boot: null,
    refusal: null,
    announced: false,
    warm: undefined,
    waitedMs: 0,
    downForMs: MINUTE,
    waking: false,
    wakeRefusal: undefined,
    ...over,
});

// `retrying` is the daemon's own account of whether the probe loop is still running; absent on an older one.
const boot = (reach: BootReport[`reach`], more: Partial<BootReport> = {}): BootReport => ({ reach, at: `2026-08-13T10:00:00.000Z`, ...more });
const up = { machine: `started`, announced: true } as const;
const wrongAddress = { announced: `old.example.dev`, expected: `sandbox-abc.sbx.test` };
const chain = (ready: boolean) => ({ boot: { ready, done: ready ? 15 : 6, total: 15, step: `Preparing the workspace repo` } });

// Where the list stands, and what the button under a failure would do; `undefined` while nothing has failed.
const reading = (over: Partial<HostedWaitInput>) => {
    const view = hostedWaitView(wait(over));
    return { step: view.steps.find((step) => step.state === `active`)?.key, action: view.failure?.action };
};

it.each<[string, Partial<HostedWaitInput>, WaitStep]>([
    [`nothing known`, {}, `machine`],
    [`a machine starting`, { machine: `starting` }, `machine`],
    [`a machine started`, { machine: `started` }, `booting`],
    [`a check-in`, up, `connecting`],
    [`a daemon testing its address`, { machine: `started`, boot: boot(`checking`) }, `connecting`],
    [`a reachable daemon whose boot chain still runs`, { ...up, boot: boot(`reachable`, chain(false)) }, `booting`],
    [`a reachable daemon`, { ...up, boot: boot(`reachable`) }, `ready`],
])(`stands on the step its sources establish: %s`, (_case, over, step) => {
    expect(reading(over)).toEqual({ step, action: undefined });
});

// The one thing a wait must not do is accuse a boot that is going fine: each of these reads as broken a moment early.
it.each<[string, Partial<HostedWaitInput>]>([
    [`an address not answering twenty seconds in`, { ...up, boot: boot(`unreachable`), waitedMs: 20_000 }],
    [`a stop a restart passes through`, { machine: `stopped`, downForMs: 30_000 }],
    [`a machine gone while a rebuild replaces it`, { machine: `gone`, downForMs: 10_000 }],
    [`a stopped machine somebody is already starting`, { machine: `stopped`, waking: true }],
    [`a start in flight however long the wait has been`, { machine: `created`, waking: true, waitedMs: 11 * MINUTE }],
    [`a machine briefly down, which cannot be running in silence`, { machine: `stopped`, downForMs: 5_000, waitedMs: 4 * MINUTE }],
    [`a minute of silence`, { machine: `started`, waitedMs: MINUTE }],
    [`a built-to-order machine nine minutes into its pull`, { machine: `created`, warm: false, waitedMs: 9 * MINUTE }],
])(`calls nothing broken over %s`, (_case, over) => {
    expect(reading(over).action).toBeUndefined();
});

it.each<[string, Partial<HostedWaitInput>, WaitStep, "none" | "remake" | "reboot"]>([
    [`an address still not answering past the daemon's window`, { ...up, boot: boot(`unreachable`), waitedMs: 6 * MINUTE }, `connecting`, `reboot`],
    [`a daemon that said it was checking and never came back`, { ...up, boot: boot(`checking`), waitedMs: 6 * MINUTE }, `connecting`, `reboot`],
    // The daemon's window and this page's are the same five minutes, but only the daemon knows when nothing can answer.
    [`a daemon that says it stopped retrying, at once`, { ...up, boot: boot(`unreachable`, { retrying: false }), waitedMs: 20_000 }, `connecting`, `reboot`],
    [`a machine that stayed stopped`, { machine: `stopped`, downForMs: 46_000 }, `machine`, `reboot`],
    [`a machine that stayed gone, whatever its daemon said last`, { machine: `gone`, announced: true, boot: boot(`reachable`) }, `machine`, `reboot`],
    [`a running machine silent for minutes`, { machine: `started`, waitedMs: 4 * MINUTE }, `booting`, `reboot`],
    [`a machine that never comes up`, { machine: `created`, warm: false, waitedMs: 11 * MINUTE }, `machine`, `reboot`],
    // The platform decided it stays down: starting it again would only be refused again.
    [`a start refused for spent hours`, { machine: `stopped`, wakeRefusal: `hours` }, `machine`, `none`],
    [`a start refused for a switched-off account, even while asked again`, { machine: `stopped`, wakeRefusal: `suspended`, waking: true }, `machine`, `none`],
    // The wrong address is baked into the machine, so a restart would bring it back.
    [`a check-in refused for its address, over a machine that looks healthy`, { machine: `started`, boot: boot(`reachable`), refusal: wrongAddress }, `connecting`, `remake`],
    [`a check-in refused for its address, over a start refused too`, { machine: `stopped`, wakeRefusal: `hours`, refusal: wrongAddress }, `connecting`, `remake`],
])(`ends the wait on %s`, (_case, over, step, action) => {
    expect(reading(over)).toEqual({ step, action });
});

// A teardown is not something a start fixes, and starting one back into it is worse than saying so.
it(`names the down states a start still fixes, and leaves a teardown to the button`, () => {
    const down = [`stopped`, `suspended`, `failed`, `gone`, `destroying`, `destroyed`, undefined] as const;
    expect(down.filter(machineStartable)).toEqual([`stopped`, `suspended`, `failed`]);
});

// What the registry watch opens the workspace on (useRegistryWatch.ts `opensWorkspace`): a sandbox proven reachable and
// converged, or one that has waited past the ceiling with nothing failed.
it.each<[string, Partial<HostedWaitInput>, { ready: boolean; overdue: boolean }]>([
    [`a bare check-in`, up, { ready: false, overdue: false }],
    [`an address still being tested`, { ...up, boot: boot(`checking`), waitedMs: HAND_OVER_CEILING_MS - 1 }, { ready: false, overdue: false }],
    [`a reachable daemon still converging`, { ...up, boot: boot(`reachable`, chain(false)) }, { ready: false, overdue: false }],
    [`a reachable daemon converged`, { ...up, boot: boot(`reachable`, chain(true)) }, { ready: true, overdue: false }],
    [`a reachable daemon too old to report its chain`, { ...up, boot: boot(`reachable`) }, { ready: true, overdue: false }],
    [`a machine reading down since the daemon spoke`, { ...up, machine: `stopped`, boot: boot(`reachable`), downForMs: 0 }, { ready: false, overdue: false }],
    [`an address still being tested past the ceiling`, { ...up, boot: boot(`checking`), waitedMs: HAND_OVER_CEILING_MS }, { ready: false, overdue: true }],
    [`a failure past the ceiling`, { ...up, boot: boot(`unreachable`, { retrying: false }), waitedMs: HAND_OVER_CEILING_MS }, { ready: false, overdue: false }],
])(`says whether the workspace may open: %s`, (_case, over, expected) => {
    const { ready, overdue } = hostedWaitView(wait(over));
    expect({ ready, overdue }).toEqual(expected);
});
