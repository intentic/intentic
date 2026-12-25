import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { doorChecks } from "./checkWords";

describe(`what a sibling sees of the machine`, () => {
    const box = (over: Partial<DeviceSandbox>): DeviceSandbox => ({ slug: `s`, container: `c`, running: true, image: `img`, ...over });
    const ids = (checks: readonly { id: string; state: string }[]): string[] => checks.map((check) => `${check.id}:${check.state}`);

    it(`names a container that is stopped, asleep or left parked by an update, and a tunnel that is down`, () => {
        expect(doorChecks(box({ running: false })).findings).toMatchObject([{ id: `container`, state: `fail`, problem: `Stopped.` }]);
        expect(doorChecks(box({ running: false, asleep: true })).findings).toMatchObject([{ id: `container`, state: `warn` }]);
        expect(doorChecks(box({ running: false, parked: true })).findings).toMatchObject([{ id: `container`, state: `fail` }]);
        expect(ids(doorChecks(box({ tunnelRunning: false })).findings)).toEqual([`tunnel:fail`]);
    });
});
