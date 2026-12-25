// A COMPUTER'S BACKUP SWITCH AND DELETE OUTLIVE ITS PAGE. Both used to keep their busy flag, answer and refusal in the
// device page: leaving it before the computer answered lost what it said, and a second window offered the same Delete
// and the same switch while the first press was still out. Each is now a ledger run under the computer
// (`devices/<machine>/backups/daily`, `devices/<machine>/backups/delete/<slug>`), as backups and restores already were.
import { appSaves } from "../../../../testing/appSaves";
import type { BackupDeleted } from "@intentic/sandbox-contract/schemas/device-backups";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { nextTick, shallowRef } from "vue";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { machineRows } from "../../../../models/sandbox/devices/deviceRows";
import { inSetup } from "../../../../testing/inSetup";
import { listedDevice } from "../../../../testing/listedDevice";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { forgetOperations } from "../../../../workbench/operations/operations";
import { useNotifications } from "../../../../workbench/notifications/notifications";

const device: Device = listedDevice({
    key: `omen`,
    label: `omen`,
    hostId: `omen`,
    online: true,
    manages: true,
    facts: { os: `Linux`, arch: `x64`, shell: `/bin/bash`, home: `/home/ada`, roots: [`/home/ada`], features: [`backup-drive`, `backup-delete`], sandboxBackups: false },
    sandboxes: [],
});
const [machine] = machineRows([device], undefined, Date.now());

// The computer's answers, given when the test says so.
let answerDelete: ((answer: BackupDeleted | Error) => void) | undefined;
let answerDaily: ((answer: Error | undefined) => void) | undefined;
const deleteHere = jest.fn(
    () =>
        new Promise<BackupDeleted>((resolve, reject) => {
            answerDelete = (answer) => (answer instanceof Error ? reject(answer) : resolve(answer));
        }),
);
const daily = jest.fn(
    () =>
        new Promise<{ message: string }>((resolve, reject) => {
            answerDaily = (answer) => (answer === undefined ? resolve({ message: `on` }) : reject(answer));
        }),
);
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the backup presses go to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({
        sandboxBackups: {
            deleteHere: () => deleteHere(),
            daily: () => daily(),
            kit: async () => ({ content: `sealed`, fileName: `omen-recovery-kit.json` }),
        },
    }),
}));
const { useDeviceBackups } = await import("./useDeviceBackups");

const stops: (() => void)[] = [];
const page = (reading = shallowRef(machine)) => {
    const { result, stop } = inSetup(() => useDeviceBackups(() => reading.value!));
    return { backups: result, stop };
};
const open = (reading = shallowRef(machine)) => {
    const mounted = page(reading);
    stops.push(mounted.stop);
    return mounted.backups;
};

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
    for (const stop of stops.splice(0)) {
        stop();
    }
    forgetOperations();
    useNotifications().dismissReceipt();
    deleteHere.mockClear();
    daily.mockClear();
});

it(`keeps a delete going after its page closed, says what it gave back on the page opened next, and holds Delete in a second window`, async () => {
    const first = page();
    void first.backups.deleteHere({ slug: `ada`, name: `Ada` });
    first.stop();

    const second = open();
    expect(second.deletes.busy.value).toBe(true);
    await second.deleteHere({ slug: `ada`, name: `Ada` });
    expect(deleteHere).toHaveBeenCalledTimes(1);

    answerDelete?.({ slug: `ada`, result: `deleted`, bytes: 2048 });
    await settle();
    expect(second.deletes.busy.value).toBe(false);
    expect(second.deletes.said.value).toContain(`Ada`);
});

it(`files a refused delete under its row, for whichever page reads it`, async () => {
    const backups = open();
    void backups.deleteHere({ slug: `ada`, name: `Ada` });
    answerDelete?.(new Error(`the backup is in use`));
    await settle();

    const other = open();
    expect(other.deletes.failure.value?.slug).toBe(`ada`);
    expect(other.deletes.failure.value?.notice.detail).toBe(`the backup is in use`);
});

it(`holds the daily switch in every view while one press is out, and sends it once`, async () => {
    const first = page();
    void first.backups.setDaily(true);
    first.stop();

    const second = open();
    expect(second.dailyRun.busy.value).toBe(true);
    expect(second.daily.value).toBe(true);
    await second.setDaily(false);
    expect(daily).toHaveBeenCalledTimes(1);

    answerDaily?.(new Error(`the agent is switched off`));
    await settle();
    expect(second.dailyRun.failure.value?.detail).toBe(`the agent is switched off`);
    // Refused: the switch reads what the computer says again.
    expect(second.daily.value).toBe(false);
});

it(`lets the computer's own reading speak again once it says what was pressed, however late that reading comes`, async () => {
    const saying = (sandboxBackups: boolean) => machineRows([{ ...device, facts: { ...device.facts!, sandboxBackups } }], undefined, Date.now())[0];
    const reading = shallowRef(saying(false));
    const backups = open(reading);
    void backups.setDaily(true);
    answerDaily?.(undefined);
    await settle();
    // The agent has not described itself again yet: the switch stays where it was pressed.
    expect(backups.daily.value).toBe(true);

    reading.value = saying(true);
    await nextTick();
    // Turned off from somewhere else since.
    reading.value = saying(false);
    await nextTick();
    expect(backups.daily.value).toBe(false);
});

it(`saves the recovery kit under the name the computer gave it, in the Android app too`, async () => {
    expect(await appSaves(() => open().saveKit(`a passphrase`))).toEqual([`omen-recovery-kit.json`]);
});
