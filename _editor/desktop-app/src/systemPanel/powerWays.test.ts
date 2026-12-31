import type { OsRunEnd } from "../desktopOs";
import { BOOTED, example, GOLDEN, STAGED } from "../device/intenticOs/golden.testing";
import { startRun } from "../device/intenticOs/systemCard";
import { powerStandingOf, powerWaysOf, restartIntoOf } from "./powerWays";

// The power's panel on every kind of machine: a laptop, a PC that cannot sleep, one whose power could not be read, an update
// waiting, and this computer on its way down or not getting there.

const end = (more: Partial<OsRunEnd>): OsRunEnd => ({
    verb: `reboot`,
    apply: true,
    outcome: `done`,
    code: 0,
    timedOut: false,
    reason: null,
    log: null,
    ran: true,
    ...more,
});

it(`restarts and turns off every machine, puts to sleep only one that can, and the screen off where ic says its power`, () => {
    expect(powerWaysOf(example(GOLDEN.powerState, 0))).toEqual([`rest`, `sleep`, `restart`, `shutdown`]);
    expect(powerWaysOf(example(GOLDEN.powerState, 2))).toEqual([`rest`, `restart`, `shutdown`]);
    expect(powerWaysOf(undefined)).toEqual([`restart`, `shutdown`]);
});

it(`restarts into what waits, by ic's word once it has said and by the bar's until then`, () => {
    expect([restartIntoOf(undefined, false), restartIntoOf(undefined, true)]).toEqual([undefined, `update`]);
    expect([restartIntoOf(BOOTED, true), restartIntoOf(STAGED, false)]).toEqual([undefined, `update`]);
    expect(restartIntoOf({ ...BOOTED, rollbackQueued: true, rebootRequired: true }, false)).toBe(`rollback`);
});

it(`says what goes down while it does, and nothing of a change that takes nothing down`, () => {
    expect(powerStandingOf(startRun(`reboot`, true), undefined, undefined)).toEqual({ kind: `going`, key: `desktop.os.running.reboot` });
    expect(powerStandingOf(startRun(`update`, true), undefined, undefined)?.key).toBe(`desktop.os.running.updateApply`);
    expect(powerStandingOf(startRun(`shutdown`, true), undefined, undefined)?.key).toBe(`desktop.os.running.shutdown`);
    expect(powerStandingOf(startRun(`update`, false), undefined, undefined)).toBeUndefined();
    expect(powerStandingOf(undefined, end({ verb: `channel`, apply: false }), undefined)).toBeUndefined();
});

it(`keeps saying it goes down once ic has begun it, and why it did not`, () => {
    expect(powerStandingOf(undefined, end({}), undefined)).toEqual({ kind: `going`, key: `desktop.os.restarting` });
    expect(powerStandingOf(undefined, end({ verb: `shutdown` }), undefined)).toEqual({ kind: `going`, key: `desktop.os.running.shutdown` });
    expect(powerStandingOf(undefined, end({ verb: `shutdown`, outcome: `failed`, code: 1, reason: `held by an update` }), undefined)).toEqual({
        kind: `failed`,
        key: `desktop.os.didntFinish.shutdown`,
        reason: `held by an update`,
    });
    expect(powerStandingOf(undefined, end({ outcome: `busy`, ran: false, reason: `the update runs` }), undefined)).toEqual({
        kind: `failed`,
        key: `desktop.os.busy`,
        reason: undefined,
    });
    expect(powerStandingOf(undefined, end({ outcome: `failed`, timedOut: true }), undefined)?.key).toBe(`desktop.os.timedOut`);
    expect(powerStandingOf(undefined, undefined, `ic is missing`)).toEqual({ kind: `failed`, key: `desktop.os.didntStart`, reason: `ic is missing` });
    expect(powerStandingOf(undefined, undefined, undefined)).toBeUndefined();
});
