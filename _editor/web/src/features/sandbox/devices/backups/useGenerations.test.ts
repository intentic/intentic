// ONE GENERATION PUT BACK, AND THE COPY OUTSIDE, FROM A COMPUTER'S PAGE. A restore over the sandbox serving the page ends
// the very answer it is told through: once it had begun, that is the restore going on without the page, never a failure
// said to somebody whose files are being written at that moment.
import type { SandboxBackupLine } from "@intentic/sandbox-contract/schemas/device-backups";
import { AsyncIteratorClass } from "@orpc/client";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { machineRows } from "../../../../models/sandbox/devices/deviceRows";
import { inSetup } from "../../../../testing/inSetup";
import { computer, facts, NOW } from "../../../../testing/machines";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { forgetOperations } from "../../../../workbench/operations/operations";

const [machine] = machineRows([computer(`rog`, { facts: facts({ features: [`backup-drive`, `backup-generations`] }) })], undefined, NOW);

// What each stream says, then whether it ends or breaks.
let lines: SandboxBackupLine[] = [];
let breaks = false;
const streamed = (): AsyncIteratorClass<SandboxBackupLine, unknown, void> => {
    const [said, lost] = [[...lines], breaks];
    return new AsyncIteratorClass<SandboxBackupLine, unknown, void>(
        async () => {
            const line = said.shift();
            if (line !== undefined) {
                return { done: false, value: line };
            }
            if (lost) {
                throw new TypeError(`the connection was lost`);
            }
            return { done: true, value: undefined };
        },
        async () => undefined,
    );
};
const restoreInto = jest.fn(async (_input: object) => streamed());
const restoreFiles = jest.fn(async (_input: object) => streamed());
const copyOutside = jest.fn(async (_input: object) => streamed());
const setOutside = jest.fn(async (input: { place: string }): Promise<{ place: string | null }> => {
    if (input.place === `/home/ada/copies`) {
        throw new Error(`/home/ada/copies is on this computer's own disk`);
    }
    return { place: input.place === `` ? null : input.place };
});
const check = jest.fn(async () => ({ slug: `ada`, result: `postponed`, found: [], reason: `this computer was busy` }));
const realSandboxRpc = { ...actualSandboxRpc };
// the presses go to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({ sandboxBackups: { restoreInto, restoreFiles, copyOutside, setOutside, check } }),
}));
const { useDeviceBackups } = await import("./useDeviceBackups");

const stops: (() => void)[] = [];
const open = () => {
    const { result, stop } = inSetup(() => useDeviceBackups(() => machine!));
    stops.push(stop);
    return result;
};
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
const pick = { slug: `ada`, name: `Ada`, from: `here`, generation: { id: `ab12cd34`, at: NOW }, moment: `December 24, 2026, 03:12` } as const;

afterEach(() => {
    for (const stop of stops.splice(0)) {
        stop();
    }
    forgetOperations();
    useNotifications().dismissReceipt();
    lines = [];
    breaks = false;
    for (const fake of [restoreInto, restoreFiles, copyOutside, setOutside, check]) {
        fake.mockClear();
    }
});

it(`puts one date into a folder, and says which folder it made`, async () => {
    lines = [
        { kind: `progress`, slug: `ada`, phase: `restoring` },
        { kind: `sandbox`, slug: `ada`, result: `done`, folder: `/tmp/ada-ab12cd34` },
    ];
    const { generations, restores } = open();
    generations.intoFolder(pick, `/tmp`);
    await settle();
    expect(restoreFiles).toHaveBeenCalledWith({ hostId: `rog`, slug: `ada`, from: `here`, snapshot: `ab12cd34`, to: `/tmp` });
    expect(restores.progress.value?.states[`ada`]).toMatchObject({ result: `done`, into: `/tmp/ada-ab12cd34` });
});

it(`takes a stream lost while the page's own sandbox is written over as the restore going on`, async () => {
    lines = [{ kind: `progress`, slug: `ada`, phase: `restoring` }];
    breaks = true;
    const { generations, restores } = open();
    generations.intoSandbox(pick, true);
    await settle();
    expect(restores.operation.value?.state).toBe(`done`);
    expect(restores.progress.value).toMatchObject({ away: true });
    expect(restores.progress.value?.states[`ada`]?.result).toBeUndefined();
});

it(`says a failure where it is one: another sandbox's stream lost, a refusal, or nothing begun`, async () => {
    const outcome = async (own: boolean, said: SandboxBackupLine[], lost: boolean) => {
        lines = said;
        breaks = lost;
        const { generations, restores } = open();
        generations.intoSandbox(pick, own);
        await settle();
        const state = restores.progress.value?.states[`ada`];
        forgetOperations();
        return [state?.result, state?.reason];
    };
    const begun: SandboxBackupLine = { kind: `progress`, slug: `ada`, phase: `restoring` };
    expect(await outcome(false, [begun], true)).toEqual([`failed`, `the connection was lost`]);
    expect(await outcome(true, [begun, { kind: `error`, message: `rog is not connected` }], false)).toEqual([`failed`, `rog is not connected`]);
    expect(await outcome(true, [], true)).toEqual([`failed`, `the connection was lost`]);
});

it(`says a place that is refused, and takes "not needed" as an answer`, async () => {
    const { generations } = open();
    expect(await generations.setOutside(`/home/ada/copies`, false)).toBe(false);
    expect(generations.outsideRun.failure.value?.detail).toContain(`own disk`);
    expect(await generations.setOutside(`/home/ada/copies-synced`, true)).toBe(true);
    expect(setOutside).toHaveBeenLastCalledWith({ hostId: `rog`, place: `/home/ada/copies-synced`, synced: true });
    expect(await generations.setOutside(``, false)).toBe(true);
    expect(generations.outsideRun.value.value).toBeNull();
});

it(`copies outside as the section's own backup, so a second one waits`, async () => {
    lines = [{ kind: `sandbox`, slug: `ada`, result: `done` }, { kind: `done`, ok: 1, failed: 0 }];
    const { generations, backups } = open();
    generations.copyOutside(`/mnt/nas`, [{ slug: `ada`, name: `Ada` }]);
    expect(backups.busy.value).toBe(true);
    generations.copyOutside(`/mnt/nas`, [{ slug: `ada`, name: `Ada` }]);
    await settle();
    expect(copyOutside).toHaveBeenCalledTimes(1);
    expect(backups.progress.value?.folder).toBe(`/mnt/nas`);
});

it(`hands back what a look came to, a busy computer's reason among them`, async () => {
    const { generations } = open();
    await generations.check({ slug: `ada`, name: `Ada` });
    expect(generations.checks.value(`ada`)).toMatchObject({ result: `postponed`, reason: `this computer was busy` });
    expect(generations.checks.busy(`ada`)).toBe(false);
});
