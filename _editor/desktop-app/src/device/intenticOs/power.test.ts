import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { example, GOLDEN } from "./golden.testing";
import { NEVER, waitOptionsOf } from "./power";

// When the computer rests, as System settings changes it, and the sleep nobody gets without a yes. The app is Tauri's own
// IPC mock.

const open = example(GOLDEN.powerState, 0);

let calls: [string, unknown][] = [];
let refuse: string | undefined;

beforeEach(() => {
    calls = [];
    refuse = undefined;
    mockIPC((command, args) => {
        if (command === `os_power_state`) {
            return open;
        }
        calls.push([command, args]);
        if (refuse !== undefined) {
            throw new Error(refuse);
        }
        return command === `os_power_set` ? { ...open, darkAfterMinutes: null } : null;
    });
});
afterEach(clearMocks);

let power: typeof import("./power");
let osQuestion: (typeof import("./system"))["osQuestion"];
beforeAll(async () => {
    power = await freshImport<typeof import("./power")>("./power", import.meta.url);
    ({ osQuestion } = await import("./system"));
});
beforeEach(() => power.loadPower());

it(`offers every wait, the one set now among them where it is an odd one, and never last`, () => {
    const values = (minutes: number | null): string[] => waitOptionsOf(minutes, String, `Never`).map((option) => option.value ?? ``);
    expect(values(5)).toEqual([`1`, `2`, `5`, `10`, `15`, `30`, `60`, NEVER]);
    expect(values(null)).toEqual(values(5));
    expect(values(20)).toEqual([`1`, `2`, `5`, `10`, `15`, `20`, `30`, `60`, NEVER]);
});

it(`shows what ic answers a change with, and keeps the state where it refused one`, async () => {
    await power.setDarkAfter(null);
    expect(power.power.value?.darkAfterMinutes).toBeNull();
    refuse = `This machine cannot sleep`;
    await power.setLidClosed(`sleep`);
    expect(power.power.value?.whenLidClosed).toBe(`rest`);
    expect(power.powerError.value).toContain(refuse);
});

it(`sleeps only after a yes, and says why it could not`, async () => {
    const asked = power.askToSleep();
    await waitFor(() => expect(osQuestion.value).toMatchObject({ answer: expect.any(Function) }));
    osQuestion.value?.answer(false);
    expect(await asked).toBe(false);
    expect(calls).toEqual([]);

    refuse = `An update is being written`;
    const again = power.askToSleep();
    await waitFor(() => expect(osQuestion.value).toMatchObject({ answer: expect.any(Function) }));
    osQuestion.value?.answer(true);
    expect(await again).toBe(true);
    expect(calls.map(([command]) => command)).toEqual([`os_power_sleep`]);
    expect(power.restError.value?.of).toBe(`sleep`);
    expect(power.restError.value?.reason).toContain(refuse);
});
