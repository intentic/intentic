import "@intentic/testing/dom";
import type { IntenticOsBluetooth } from "@intentic/sandbox-contract/schemas/intentic-os-bluetooth";
import { freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

// Bluetooth as a window holds it, against Tauri's own IPC mock: devices are looked for while the reader adds one and only
// then, pairing asks and is answered, and stopping it is no failure.

const keyboard = { address: `AC:DE:48:00:11:23`, name: `Keychron K3`, kind: `keyboard`, paired: false, connected: false, battery: null } as const;
const mouse = { address: `AC:DE:48:00:11:24`, name: `MX Master 3S`, kind: `mouse`, paired: true, connected: false, battery: null } as const;
const list = (...devices: IntenticOsBluetooth[`devices`]): IntenticOsBluetooth => ({ adapter: true, enabled: true, devices });

let calls: string[] = [];
let answer: (command: string, args: Record<string, unknown>) => unknown;

beforeEach(() => {
    calls = [];
    mockIPC((command, args) => {
        // SAFETY: every command here sends its arguments by name, or none.
        const given = (args ?? {}) as Record<string, unknown>;
        calls.push([command, ...Object.values(given)].join(` `));
        return command === `os_bluetooth_status` ? list(mouse) : answer(command, given);
    });
});
afterEach(() => clearMocks());

const load = async () => {
    const bluetooth = await freshImport<typeof import("./bluetooth")>("./bluetooth", import.meta.url);
    await bluetooth.loadBluetooth();
    return bluetooth;
};
const never = new Promise<never>(() => undefined);

it(`looks from the press to the reader's done, each ask after the list it has`, async () => {
    answer = (command, { seen }) => {
        if (command !== `os_bluetooth_look`) {
            return null;
        }
        return seen === null
            ? { turn: 4, bluetooth: list(mouse), looking: true }
            : seen === 4
              ? { turn: 5, bluetooth: list(mouse, keyboard), looking: true }
              : never;
    };
    const { bluetooth, adding, looking, lookForDevices, stopAdding } = await load();
    expect(calls).toEqual([`os_bluetooth_status`]);
    void lookForDevices();
    await waitFor(() => expect(bluetooth.value?.devices).toHaveLength(2));
    await waitFor(() => expect(calls.slice(1)).toEqual([`os_bluetooth_look `, `os_bluetooth_look 4`, `os_bluetooth_look 5`]));
    await stopAdding();
    expect([adding.value, looking.value]).toEqual([false, false]);
    expect(calls.slice(-2)).toEqual([`os_bluetooth_look_end`, `os_bluetooth_status`]);
    // What was near is gone from the list with it.
    expect(bluetooth.value?.devices).toEqual([mouse]);
});

it(`says once that ic stopped looking, and does not begin again by itself`, async () => {
    answer = () => ({ turn: 1, bluetooth: list(), looking: false });
    const { adding, looking, lookForDevices } = await load();
    await lookForDevices();
    expect([adding.value, looking.value]).toEqual([true, false]);
    expect(calls.filter((call) => call.startsWith(`os_bluetooth_look`))).toHaveLength(1);
});

it(`shows the code to type, and is done once the keyboard is paired`, async () => {
    const answers: ((said: unknown) => void)[] = [];
    answer = (command) => {
        switch (command) {
            case `os_bluetooth_pair`:
                return { ask: `type`, code: `042917` };
            case `os_bluetooth_pair_next`:
                return new Promise((resolve) => answers.push(resolve));
            default:
                return null;
        }
    };
    const { pairing, bluetoothError, pairDevice } = await load();
    const run = pairDevice(keyboard);
    await waitFor(() => expect(pairing.value?.ask).toEqual({ kind: `type`, code: `042917` }));
    await waitFor(() => expect(answers).toHaveLength(1));
    answers[0]?.({ device: { ...keyboard, paired: true, connected: true } });
    await run;
    expect([pairing.value, bluetoothError.value]).toEqual([undefined, undefined]);
    expect(calls).toContain(`os_bluetooth_pair_next ${keyboard.address} `);
});

it.each([
    [true, `os_bluetooth_pair_next ${keyboard.address} true`],
    [false, `os_bluetooth_pair_stop`],
])(`tells ic what the reader says of a code both should show: %s`, async (same, told) => {
    answer = (command) =>
        command === `os_bluetooth_pair` ? { ask: `compare`, code: `731508` } : command === `os_bluetooth_pair_next` ? { device: keyboard } : null;
    const { pairing, bluetoothError, pairDevice, answerPairing } = await load();
    const run = pairDevice(keyboard);
    await waitFor(() => expect(pairing.value?.ask?.kind).toBe(`compare`));
    answerPairing(same);
    await run;
    expect(calls).toContain(told);
    expect([pairing.value, bluetoothError.value]).toEqual([undefined, undefined]);
});

it(`says why a device did not pair, but not that the reader stopped it`, async () => {
    const fails: ((why: string) => void)[] = [];
    answer = (command) => (command === `os_bluetooth_pair` ? new Promise((_, reject) => fails.push(reject)) : null);
    const { pairing, bluetoothError, pairDevice, stopPairing } = await load();
    let run = pairDevice(keyboard);
    await waitFor(() => expect(fails).toHaveLength(1));
    fails[0]?.(`wrong code`);
    await run;
    expect(bluetoothError.value).toEqual({ what: `pair`, name: `Keychron K3`, reason: `wrong code` });
    run = pairDevice(keyboard);
    await waitFor(() => expect(fails).toHaveLength(2));
    await stopPairing();
    fails[1]?.(`Stopped.`);
    await run;
    expect([pairing.value, bluetoothError.value]).toEqual([undefined, undefined]);
});

it(`reads the devices again when the bar hears one come or go`, async () => {
    answer = () => null;
    const { hearBluetooth } = await load();
    hearBluetooth({ enabled: true, connected: [] });
    hearBluetooth({ enabled: true, connected: [] });
    expect(calls).toHaveLength(1);
    hearBluetooth({ enabled: true, connected: [{ name: `MX Master 3S`, kind: `mouse`, battery: null }] });
    await waitFor(() => expect(calls).toHaveLength(2));
});
