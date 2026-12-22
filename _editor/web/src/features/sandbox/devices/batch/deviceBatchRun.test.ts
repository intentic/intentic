// A BATCH OVER A MACHINE'S SANDBOXES IS THE SANDBOX'S, NOT THE PAGE'S. The page used to loop over the ticked rows itself,
// so a closed tab stopped the batch after the sandbox under way. The daemon runs it now (`deviceBatches`), and the run
// under the machine's list key only follows it: a dropped stream is followed again from the batch's start, a reload
// finds it again through the family's `reattach`, and how it ended is said wherever the reader is.
import type { DeviceBatch, DeviceBatchLine } from "@intentic/sandbox-contract/schemas/device-batches";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { waitFor } from "@intentic/testing/bun";
import { AsyncIteratorClass } from "@orpc/client";
import { heardRuntimeDomains, setPushedDomains } from "../../../../client/sandbox/daemon/runtimePushes";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { machineRows } from "../../../../models/sandbox/devices/deviceRows";
import { listedDevice } from "../../../../testing/listedDevice";
import { fakeSandboxRpc, type SandboxRpcStubs } from "../../../../testing/sandboxRpcFake";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { forgetOperations, operationAt, runOperation } from "../../../../workbench/operations/operations";
import { listKeyOf } from "../runners/deviceOpKeys";

// The sandbox on screen's daemon, as each test says it answers.
let daemon = fakeSandboxRpc();
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): a press runs through the plain client of the sandbox on screen; only its daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    ...realSandboxRpc,
    sandboxRpc: {
        get deviceBatches() {
            return daemon.deviceBatches;
        },
    },
}));
const { batchPressed, DEVICE_BATCH, findDeviceBatches } = await import("./deviceBatchRun");

const box = (slug: string, name: string) => ({ slug, container: `intentic-sandbox-${slug}`, name, running: true, image: `img` });
const device: Device = listedDevice({
    key: `rog`,
    label: `rog`,
    hostId: `rog`,
    online: true,
    manages: true,
    facts: { os: `Linux`, arch: `x64`, shell: `/bin/bash`, home: `/home/ada`, roots: [`/home/ada`] },
    sandboxes: [box(`work-a`, `Alpha`), box(`work-b`, `Beta`)],
});
const [machine] = machineRows([device], undefined, Date.now());
if (machine === undefined) {
    throw new Error(`no machine row`);
}
const groups = machine.groups.filter((group) => group.sandbox !== undefined);

const BATCH: DeviceBatch = { batchId: `b1`, id: `rog`, op: `stop`, slugs: [`work-a`, `work-b`], startedAt: 0 };

// A stream of `lines` as the typed client hands it over, one per pull, then, when `breaks`, the connection failing under it.
const stream = async (lines: readonly DeviceBatchLine[], breaks = false): Promise<AsyncIteratorClass<DeviceBatchLine, unknown, void>> => {
    let at = 0;
    return new AsyncIteratorClass<DeviceBatchLine, unknown, void>(
        async () => {
            const line = lines[at++];
            if (line !== undefined) {
                return { done: false, value: line };
            }
            if (breaks) {
                throw new TypeError(`network error`);
            }
            return { done: true, value: undefined };
        },
        async () => undefined,
    );
};

const WHOLE: DeviceBatchLine[] = [
    { kind: `begun`, batch: BATCH },
    { kind: `started`, slug: `work-a`, index: 0, count: 2 },
    { kind: `settled`, slug: `work-a`, message: `stopped` },
    { kind: `started`, slug: `work-b`, index: 1, count: 2 },
    { kind: `refused`, slug: `work-b`, message: `Manage sandboxes is off on rog` },
    { kind: `done`, settled: [`work-a`], refused: [{ slug: `work-b`, message: `Manage sandboxes is off on rog` }] },
];

// The same batch, both sandboxes stopped.
const ALL_STOPPED: DeviceBatchLine[] = [
    ...WHOLE.slice(0, 4),
    { kind: `settled`, slug: `work-b`, message: `stopped` },
    { kind: `done`, settled: [`work-a`, `work-b`], refused: [] },
];

const daemonWith = (stubs: SandboxRpcStubs): void => {
    daemon = fakeSandboxRpc(stubs);
};
// What a reattach is handed for the sandbox it asks.
const asked = (batches = true) => () => ({
    rpc: daemon,
    supportsRoute: (name: string) => (name.startsWith(`deviceBatches.`) ? batches : true),
    at: () => undefined,
});

beforeEach(() => {
    forgetOperations();
    while (useNotifications().receipt.value !== undefined) {
        useNotifications().dismissReceipt();
    }
});

test(`a press is one request the sandbox runs, followed again from its start when the stream drops`, async () => {
    const sent: string[] = [];
    daemonWith({
        deviceBatches: {
            start: (ask) => {
                sent.push(`start ${ask.op} ${ask.slugs.join(` `)}`);
                // The stream drops after the first sandbox was under way; the batch goes on in the sandbox.
                return stream(WHOLE.slice(0, 2), true);
            },
            follow: ({ batchId }) => {
                sent.push(`follow ${batchId}`);
                return stream(WHOLE);
            },
        },
    });
    let refetched = 0;
    const run = batchPressed({ machine, hostId: `rog`, verb: `stop`, groups, refetch: () => (refetched += 1) });
    const started = await runOperation(DEVICE_BATCH(machine.key), run);

    expect(sent).toEqual([`start stop work-a work-b`, `follow b1`]);
    expect(started.kind === `ran` && started.run.state).toBe(`failed`);
    // Half worked: named by row, in the machine's words, with what did go.
    const failure = started.kind === `ran` ? started.run.failure : undefined;
    expect(failure?.key).toBe(listKeyOf(machine.key));
    expect(failure?.notice.title).toBe(`1 sandbox didn't stop on rog.`);
    expect(failure?.notice.detail).toBe(`Beta: Manage sandboxes is off on rog · 1 sandbox stopped.`);
    expect(started.kind === `ran` && started.run.progress?.batch).toEqual({ verb: `stop`, done: 2, total: 2 });
    expect(refetched).toBe(1);
});

test(`a follow the daemon does not answer is asked again once the sandbox's feed says it is back`, async () => {
    setPushedDomains([`devices`]);
    let follows = 0;
    daemonWith({
        deviceBatches: {
            start: () => stream(WHOLE.slice(0, 2), true),
            follow: () => {
                follows += 1;
                return follows === 1 ? Promise.reject(new TypeError(`network error`)) : stream(ALL_STOPPED);
            },
        },
    });
    try {
        const run = batchPressed({ machine, hostId: `rog`, verb: `stop`, groups, refetch: () => undefined });
        const started = runOperation(DEVICE_BATCH(machine.key), run);
        // The stream broke and was followed again at once; that follow went unanswered, so nothing is asked until the
        // feed says the daemon is back.
        await waitFor(() => expect(follows).toBe(1));
        await Promise.resolve();
        expect(follows).toBe(1);
        heardRuntimeDomains([`devices`]);
        const ended = await started;
        expect(follows).toBe(2);
        expect(ended.kind === `ran` && ended.run.state).toBe(`done`);
    } finally {
        setPushedDomains(undefined);
    }
});

test(`on a sandbox with no feed, a follow the daemon does not answer ends the run as lost`, async () => {
    let follows = 0;
    daemonWith({
        deviceBatches: {
            start: () => stream(WHOLE.slice(0, 2), true),
            follow: () => {
                follows += 1;
                return Promise.reject(new TypeError(`network error`));
            },
        },
    });
    const run = batchPressed({ machine, hostId: `rog`, verb: `stop`, groups, refetch: () => undefined });
    const ended = await runOperation(DEVICE_BATCH(machine.key), run);
    expect(follows).toBe(1);
    expect(ended.kind === `ran` && ended.run.state).toBe(`failed`);
});

test(`a batch that never began is the run's failure in the sandbox's words`, async () => {
    daemonWith({
        deviceBatches: {
            start: () => stream([{ kind: `error`, message: `rog is already running a batch (update of 3 sandboxes): it goes on to its end first.` }]),
        },
    });
    const started = await runOperation(
        DEVICE_BATCH(machine.key),
        batchPressed({ machine, hostId: `rog`, verb: `restart`, groups, refetch: () => undefined }),
    );
    const failure = started.kind === `ran` ? started.run.failure : undefined;
    expect(failure?.notice.detail).toBe(`rog is already running a batch (update of 3 sandboxes): it goes on to its end first.`);
});

// After a reload, or in the window that takes over a closed one's runs: the sandbox says what is running, and each is
// filed under its machine's list key, where the device page reads it, and said as a receipt when it ends unwatched.
test(`a batch still running is found again under its machine's list key, and its end is said where the reader is`, async () => {
    daemonWith({
        deviceBatches: { running: () => Promise.resolve({ batches: [BATCH] }), follow: () => stream(ALL_STOPPED) },
        system: { devices: () => Promise.resolve({ devices: [device] }) },
    });
    const followed: Promise<unknown>[] = [];
    await findDeviceBatches(asked())({
        sandboxId: `s1`,
        signal: new AbortController().signal,
        follow: ([machineKey], options) => {
            followed.push(runOperation(DEVICE_BATCH(machineKey), options));
        },
    });
    expect(followed).toHaveLength(1);
    expect(operationAt(DEVICE_BATCH(machine.key))?.tag).toBe(`stop`);
    await Promise.all(followed);
    expect(operationAt(DEVICE_BATCH(machine.key))?.value).toEqual({ key: listKeyOf(machine.key), message: `rog: 2 sandboxes stopped.` });
    expect(useNotifications().receipt.value).toMatchObject({ title: `rog: 2 sandboxes stopped.` });
});

// compat(daemon<1.454.0): a daemon without the batch routes runs none of its own, so there is nothing to ask it.
test(`a daemon from before the batch is not asked for batches it cannot run`, async () => {
    daemonWith({});
    const follow = jest.fn();
    await findDeviceBatches(asked(false))({ sandboxId: `s1`, signal: new AbortController().signal, follow });
    expect(follow).not.toHaveBeenCalled();
});
