import type { DeviceBatchLine } from "@intentic/sandbox-contract/schemas/device-batches";
import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createDeviceBatches, type DeviceBatchDeps } from "./device-batches.js";

// One verb over several sandboxes on one computer, run by the daemon: each sandbox in turn, a refusal named and the rest
// gone on with, one batch per computer at a time, and each batch kept so a page that lost its stream follows it again.

const drain = async (lines: AsyncGenerator<DeviceBatchLine> | undefined): Promise<DeviceBatchLine[]> => {
    const said: DeviceBatchLine[] = [];
    for await (const line of lines ?? []) {
        said.push(line);
    }
    return said;
};

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

// A machine that answers each op with a result, refuses the slugs in `refuses` and holds `held` until released.
const machine = (refuses: ReadonlySet<string> = new Set(), held?: { slug: string; release: Promise<void> }) => {
    const sent: { id: string; flow: DeviceSandboxFlow }[] = [];
    const deps: DeviceBatchDeps = {
        selfSlug: () => `page`,
        batchId: () => `b1`,
        now: () => 1_000,
        keepEndedMs: 50,
        async *runFlow(id, flow): AsyncGenerator<DeviceFlowLine> {
            sent.push({ id, flow });
            yield { kind: `line`, text: `working on ${flow.slug}` };
            if (held?.slug === flow.slug) {
                await held.release;
            }
            if (refuses.has(flow.slug)) {
                yield { kind: `error`, message: `${flow.slug} has no such container` };
                return;
            }
            yield { kind: `result`, message: `${flow.op} ${flow.slug}: done` };
        },
    };
    return { deps, sent };
};

test(`acts on each sandbox in turn, names a refusal and goes on with the rest`, async () => {
    const { deps, sent } = machine(new Set([`b`]));
    const batches = createDeviceBatches(deps);
    const lines = await drain(batches.start({ id: `rog`, op: `stop`, slugs: [`a`, `b`, `c`] }));

    expect(sent.map(({ id, flow }) => `${id}:${flow.op}:${flow.slug}`)).toEqual([`rog:stop:a`, `rog:stop:b`, `rog:stop:c`]);
    expect(lines).toEqual([
        { kind: `begun`, batch: { batchId: `b1`, id: `rog`, op: `stop`, slugs: [`a`, `b`, `c`], startedAt: 1_000 } },
        { kind: `started`, slug: `a`, index: 0, count: 3 },
        { kind: `settled`, slug: `a`, message: `stop a: done` },
        { kind: `started`, slug: `b`, index: 1, count: 3 },
        { kind: `refused`, slug: `b`, message: `b has no such container` },
        { kind: `started`, slug: `c`, index: 2, count: 3 },
        { kind: `settled`, slug: `c`, message: `stop c: done` },
        { kind: `done`, settled: [`a`, `c`], refused: [{ slug: `b`, message: `b has no such container` }] },
    ]);
    expect(batches.running()).toEqual([]);
});

test(`never acts on the sandbox running the batch, an op that throws or ends unsaid is that sandbox's refusal`, async () => {
    const { deps } = machine();
    const batches = createDeviceBatches({
        ...deps,
        async *runFlow(_id, flow): AsyncGenerator<DeviceFlowLine> {
            if (flow.slug === `gone`) {
                throw new Error(`rog is offline`);
            }
            yield { kind: `line`, text: `and then the socket closed` };
        },
    });
    const lines = await drain(batches.start({ id: `rog`, op: `restart`, slugs: [`page`, `gone`, `quiet`] }));
    expect(lines.at(-1)).toEqual({
        kind: `done`,
        settled: [],
        refused: [
            { slug: `page`, message: `page is the sandbox running this batch, so a batch does not restart it: use its own row.` },
            { slug: `gone`, message: `rog is offline` },
            { slug: `quiet`, message: `rog stopped answering before it said how the restart went.` },
        ],
    });
});

// The batch is the daemon's, not the stream's: a reader that left, or another window, follows it from its start.
test(`goes on without anybody reading, is listed while it runs, and is followed again from its start`, async () => {
    const release = Promise.withResolvers<void>();
    const { deps, sent } = machine(new Set(), { slug: `b`, release: release.promise });
    const batches = createDeviceBatches(deps);
    const first = batches.start({ id: `rog`, op: `update`, slugs: [`a`, `b`] });
    // The reader takes the first line and goes.
    expect((await first.next()).value).toMatchObject({ kind: `begun` });
    await first.return(undefined);

    await advanceTimersByTimeAsync(0);
    expect(sent.map(({ flow }) => flow.slug)).toEqual([`a`, `b`]);
    expect(batches.running()).toEqual([{ batchId: `b1`, id: `rog`, op: `update`, slugs: [`a`, `b`], startedAt: 1_000 }]);

    const again = drain(batches.follow(`b1`));
    release.resolve();
    const lines = await again;
    expect(lines.map((line) => line.kind)).toEqual([`begun`, `started`, `settled`, `started`, `settled`, `done`]);
    expect(batches.running()).toEqual([]);
    // Kept a while after its end, for a follower whose stream dropped near it; then forgotten.
    expect((await drain(batches.follow(`b1`))).at(-1)).toMatchObject({ kind: `done` });
    jest.advanceTimersByTime(50);
    expect(batches.follow(`b1`)).toBeUndefined();
});

test(`refuses a second batch on a computer while one runs there, and not on another computer`, async () => {
    const release = Promise.withResolvers<void>();
    const { deps } = machine(new Set(), { slug: `a`, release: release.promise });
    let next = 0;
    const batches = createDeviceBatches({ ...deps, batchId: () => `b${(next += 1)}` });
    const running = drain(batches.start({ id: `rog`, op: `stop`, slugs: [`a`] }));
    expect(await drain(batches.start({ id: `rog`, op: `start`, slugs: [`c`] }))).toEqual([
        { kind: `error`, message: `rog is already running a batch (stop of 1 sandbox): it goes on to its end first.` },
    ]);
    const elsewhere = drain(batches.start({ id: `omen`, op: `start`, slugs: [`c`] }));
    release.resolve();
    expect((await running).at(-1)).toEqual({ kind: `done`, settled: [`a`], refused: [] });
    expect((await elsewhere).at(-1)).toEqual({ kind: `done`, settled: [`c`], refused: [] });
});
