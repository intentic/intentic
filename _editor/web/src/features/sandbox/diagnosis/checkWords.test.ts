import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { checkLabel, doorChecks, remedyShown, whoFixes } from "./checkWords";

// A machine's checks in the reader's words: each named in the reader's language, who closes it said beside it, and a
// remedy only where the step is the reader's.

test(`names a check ic knows in the reader's words, and one a later ic added by its own label`, () => {
    expect(checkLabel({ id: `docker`, label: `Docker engine` })).toBe(`Container engine`);
    expect(checkLabel({ id: `gpu`, label: `GPU driver` })).toBe(`GPU driver`);
});

test(`says who closes a finding, and that one is being closed now`, () => {
    expect(whoFixes({ state: `fail`, fix: `consent` })).toBe(`needs your OK`);
    expect(whoFixes({ state: `fail`, fix: `you` })).toBe(`your step`);
    expect(whoFixes({ state: `fixing`, fix: `auto` })).toBe(`fixing now`);
    expect(whoFixes({ state: `warn`, fix: undefined })).toBeUndefined();
});

// "restart it: ic sandbox fix does this once you say yes" is the fix button's job, not a sentence to read.
test(`prints a remedy only for a step that is the reader's`, () => {
    expect(remedyShown({ fix: `consent`, remedy: `restart it: ic sandbox fix does this once you say yes.` })).toBe(false);
    expect(remedyShown({ fix: `auto`, remedy: `start it: ic sandbox fix does this by itself.` })).toBe(false);
    expect(remedyShown({ fix: `you`, remedy: `Free at least 5 GB.` })).toBe(true);
    expect(remedyShown({ fix: undefined, remedy: `Sign in at the computer.` })).toBe(true);
    expect(remedyShown({ fix: `you`, remedy: undefined })).toBe(false);
});

describe(`what a sibling sees of the machine`, () => {
    const box = (over: Partial<DeviceSandbox>): DeviceSandbox => ({ slug: `s`, container: `c`, running: true, image: `img`, ...over });
    const ids = (checks: readonly { id: string; state: string }[]): string[] => checks.map((check) => `${check.id}:${check.state}`);

    it(`proves the machine and its engine answer, since it listed the container at all`, () => {
        expect(ids(doorChecks(box({})).passed)).toEqual([`agent:ok`, `docker:ok`, `container:ok`]);
        expect(doorChecks(box({})).findings).toEqual([]);
    });

    it(`names a container that is stopped, asleep or left parked by an update, and a tunnel that is down`, () => {
        expect(doorChecks(box({ running: false })).findings).toMatchObject([{ id: `container`, state: `fail`, problem: `Stopped.` }]);
        expect(doorChecks(box({ running: false, asleep: true })).findings).toMatchObject([{ id: `container`, state: `warn` }]);
        expect(doorChecks(box({ running: false, parked: true })).findings).toMatchObject([{ id: `container`, state: `fail` }]);
        expect(ids(doorChecks(box({ tunnelRunning: false })).findings)).toEqual([`tunnel:fail`]);
    });
});
