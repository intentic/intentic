// jsdom for the import chain: the stream reader touches the app's environment and the per-origin stream budget
// at module eval.
// A container verb aimed at the sandbox relaying it kills the daemon mid-stream, so the browser sees a dead body
// rather than a result frame. Pinned here: with `severing` that IS the outcome, and a refusal the device managed
// to send is still a failure either way.
import "@intentic/testing/dom";
import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import { AsyncIteratorClass } from "@orpc/client";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";

const flow = jest.fn<SandboxRpc[`system`][`manageDeviceSandbox`]>();
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ system: { manageDeviceSandbox: flow } }) }));
// Named by useDevices for the routes it still reaches raw, none of which runs here; bun links an ESM import against
// exactly what this returns.
jest.doMock(`../../../client/sandbox/sandboxClient`, () => ({ sandboxJson: jest.fn(), sandboxRequest: jest.fn(), sandboxError: jest.fn() }));

const { DeviceFlowLostError, manageDeviceSandbox, swapServingSandbox } = await import("../../../models/sandbox/devices/useDevices");

// The daemon's frames as the typed client hands them over, one per pull. `dies` plays a container deleted out from
// under the connection carrying its own removal — Chromium's own words for a body that stops arriving — once the
// frames are out: the ordering under test is precisely "the lines arrived, then the socket went".
const streams = (frames: readonly DeviceFlowLine[], dies = false): void => {
    flow.mockImplementation(async () => {
        let at = 0;
        return new AsyncIteratorClass<DeviceFlowLine, unknown, void>(
            async () => {
                const frame = frames[at++];
                if (frame !== undefined) {
                    return { done: false, value: frame };
                }
                if (dies) {
                    throw new TypeError(`network error`);
                }
                return { done: true, value: undefined };
            },
            async () => undefined,
        );
    });
};

it(`reads a removal whose own success killed the connection as the removal landing`, async () => {
    streams([{ kind: `line`, text: `Removing intentic-sandbox-work…` }], true);
    const seen: string[] = [];
    await expect(manageDeviceSandbox(`rog`, `work`, `remove`, { severing: true, onLine: (line) => seen.push(line) })).resolves.toBe(
        `Removed "work" from this device: its container, its files and its history are gone.`,
    );
    expect(seen).toEqual([`Removing intentic-sandbox-work…`]);
});

// A reshape recreates the container, so it severs exactly like a restart does. It was left off that list on the
// reasoning that its own form warns beforehand — a different question from what a dropped stream means — and a
// raise that worked came back as "Lost contact with that device". Both the Devices row and the out-of-memory
// notice send it with `severing`, so both read the drop as the restart they asked for.
it(`reads a reshape's dropped stream as the restart it asked for, not as a failure`, async () => {
    streams([{ kind: `line`, text: `Recreating intentic-sandbox-work…` }], true);
    await expect(manageDeviceSandbox(`rog`, `work`, `reshape`, { severing: true, resources: { memoryGib: 20 } })).resolves.toBe(
        `"work" took this connection down with it, which is what reshape does from inside it. What it is now shows up once the page reconnects.`,
    );
});

// The machine's own refusal arrives as a frame before anything is severed, so it outranks the severing hint: a
// switch that is off must never read as a container that is gone.
it(`still throws the device's own refusal on a severing op`, async () => {
    streams([{ kind: `error`, message: `Refused: "Manage sandboxes on this device" is switched off for this device.` }], true);
    await expect(manageDeviceSandbox(`rog`, `work`, `remove`, { severing: true })).rejects.toThrow(
        `Refused: "Manage sandboxes on this device" is switched off for this device.`,
    );
});

// Every other row on the Devices page: a dropped stream there says nothing about what the machine did, whether the
// socket broke (the browser's words ride along) or merely closed early (nothing to quote).
it(`still reports a lost connection for an op that was not aimed at this sandbox`, async () => {
    streams([{ kind: `line`, text: `Removing intentic-sandbox-other…` }], true);
    const broke = await manageDeviceSandbox(`rog`, `other`, `remove`).catch((error: unknown) => error);
    expect(broke).toBeInstanceOf(DeviceFlowLostError);
    expect((broke as InstanceType<typeof DeviceFlowLostError>).transport).toBe(`network error`);
    expect((broke as Error).message).toBe(
        `Lost contact with that device while this was running: it may still have finished. Refresh to see where it got to. The browser said: "network error".`,
    );
    streams([{ kind: `line`, text: `Removing intentic-sandbox-other…` }]);
    const ended = await manageDeviceSandbox(`rog`, `other`, `remove`).catch((error: unknown) => error);
    expect(ended).toBeInstanceOf(DeviceFlowLostError);
    expect((ended as InstanceType<typeof DeviceFlowLostError>).transport).toBeUndefined();
});

// The machine's input is strict: a kept version rides only when set, and `severing`, which is what this browser knows
// about its own connection, never.
it(`sends the kept version a rollback goes to, and nothing in its place when there is none`, async () => {
    streams([{ kind: `result`, message: `Rolled "work" back to 1.314.0.` }]);
    await manageDeviceSandbox(`rog`, `work`, `rollback`, { severing: true, to: `1.314.0` });
    expect(flow).toHaveBeenLastCalledWith({ id: `rog`, slug: `work`, op: `rollback`, to: `1.314.0` });
    await manageDeviceSandbox(`rog`, `work`, `rollback`);
    expect(flow).toHaveBeenLastCalledWith({ id: `rog`, slug: `work`, op: `rollback` });
});

// A swap aimed at the sandbox serving the page is relayed by the daemon it replaces, so the caller needs to know which
// ending it got: the cutover (the stream dying, answered as undefined) or the device's own word (nothing was swapped
// out from under the page), with a refusal still a failure.
describe(`a swap of the sandbox serving this page`, () => {
    it(`reads the stream dying at the cutover as the swap happening`, async () => {
        streams([{ kind: `line`, text: `Starting intentic-sandbox-work on 1.316.0…` }], true);
        await expect(swapServingSandbox(`rog`, `work`, `update`)).resolves.toBeUndefined();
        streams([{ kind: `line`, text: `Starting intentic-sandbox-work on 1.316.0…` }]);
        await expect(swapServingSandbox(`rog`, `work`, `update`)).resolves.toBeUndefined();
    });

    it(`still throws the device's own refusal`, async () => {
        streams([{ kind: `error`, message: `Refused: the update's pre-flight failed on automations.json.` }], true);
        await expect(swapServingSandbox(`rog`, `work`, `update`)).rejects.toThrow(`Refused: the update's pre-flight failed on automations.json.`);
    });
});
