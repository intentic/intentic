import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { batteryOf, osStatusOf } from "./osPanel";

// The system bar's panels as they read what the app hands them: the bar's reading of the system, and the battery's level
// and state as the power panel says them.

describe(`the bar's reading`, () => {
    it(`is read from the app's event, and nothing of any other shape`, () => {
        const status: IntenticOsBarStatus = {
            network: { connected: true, kind: `ethernet`, name: null, signal: null },
            sound: null,
            power: { battery: true, percent: 80, charging: false },
            updateStaged: false,
        };
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: status }))).toEqual(status);
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: { network: `up` } }))).toBeUndefined();
        expect(osStatusOf(new Event(`intentic-os-status`))).toBeUndefined();
    });
});

describe(`the battery`, () => {
    it(`charges, sits full, runs down, or runs low at the level the bar turns amber`, () => {
        expect(batteryOf({ battery: true, percent: 54.4, charging: true })).toEqual({ percent: 54, state: `charging` });
        expect(batteryOf({ battery: true, percent: 100, charging: true })).toEqual({ percent: 100, state: `full` });
        expect(batteryOf({ battery: true, percent: 60, charging: false })).toEqual({ percent: 60, state: `onBattery` });
        expect(batteryOf({ battery: true, percent: 15, charging: false })).toEqual({ percent: 15, state: `low` });
        expect(batteryOf({ battery: true, percent: 15, charging: true })).toEqual({ percent: 15, state: `charging` });
        expect(batteryOf({ battery: true, percent: 70, charging: null })).toEqual({ percent: 70, state: `unknown` });
    });

    it(`is nothing on a machine without one, or one whose level the kernel does not say`, () => {
        expect(batteryOf({ battery: false, percent: null, charging: null })).toBeUndefined();
        expect(batteryOf({ battery: true, percent: null, charging: true })).toBeUndefined();
        expect(batteryOf(null)).toBeUndefined();
        expect(batteryOf(undefined)).toBeUndefined();
    });
});
