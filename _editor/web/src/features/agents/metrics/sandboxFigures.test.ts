import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { inSetup } from "../../../testing/inSetup";
import { useSandboxReadout } from "./sandboxFigures";

const GIB = 2 ** 30;
const MIB = 2 ** 20;
type Sandbox = SandboxMetrics[`sandbox`];
type Room = Sandbox[`memoryRoom`];

// The daemon's verdict on memory for a person's turn: this much free against the gibibyte it needs.
const room = (freeGib: number, over: Partial<Room> = {}): Room => ({
    freeBytes: freeGib * GIB,
    reservedBytes: 0,
    personNeedBytes: GIB,
    stallPercent: 0,
    stallLimitPercent: 20,
    ...over,
});
const nothing = { processes: 0, rssBytes: 0 };
const readoutOf = (sandbox: Partial<Sandbox> = {}, over: Partial<SandboxMetrics> = {}) => {
    const metrics: SandboxMetrics = {
        at: 1,
        windowMs: 3_000,
        sandbox: {
            cpuPercent: 23.4,
            cores: 16,
            memoryBytes: 5.5 * GIB,
            memoryLimitBytes: 16 * GIB,
            diskBytes: 400 * GIB,
            diskTotalBytes: 1_000 * GIB,
            loadAverage: [1.5, 1.25, 1],
            processes: 104,
            memoryRoom: room(8),
            ...sandbox,
        },
        daemon: { rssBytes: 412 * MIB, heapUsedBytes: 100 * MIB },
        sessions: {},
        roles: {},
        unattributed: { daemon: nothing, shared: nothing, unstamped: { ...nothing, programs: [] } },
        processTotal: nothing,
        ...over,
    };
    const { result, stop } = inSetup(() => useSandboxReadout(() => metrics));
    const readout = result.value;
    stop();
    return readout;
};

// The gate's own thresholds, which arrive with the reading: a gauge that warned at another point would call a turn held
// that the daemon admits, or stay quiet over one it holds.
it.each<[string, Room, boolean]>([
    [`exactly the room a turn needs`, room(1), false],
    [`a byte under it`, room(1 - 1 / GIB), true],
    [`a stall just under its limit`, room(8, { stallPercent: 19.9 }), false],
    [`a stall at its limit`, room(8, { stallPercent: 20 }), true],
    // A sandbox paging hard flickers under the ten-second limit; the minute's average is what holds the turn then.
    [`the minute's stall at its own limit`, room(8, { stallPercent: 17, stallSustainedPercent: 10, stallSustainedLimitPercent: 10 }), true],
    [`a minute's stall from a daemon that sends no limit for it`, room(8, { stallPercent: 17, stallSustainedPercent: 50 }), false],
    [`nothing measured`, room(8, { freeBytes: undefined }), false],
])(`warns of memory at %s only where the daemon would hold a person's turn`, (_what, memoryRoom, warns) => {
    // A nearly full gauge on a large box still has room, so fullness alone is no warning.
    const memory = readoutOf({ memoryRoom, memoryBytes: 15.5 * GIB }).gauges.find((gauge) => gauge.key === `memory`);
    expect(memory?.warn).toBe(warns);
});

it(`folds every warning about one resource into it, worst resource first`, () => {
    const strains = (sandbox: Partial<Sandbox>, eventLoopPercent = 0): string[] =>
        readoutOf(sandbox, { daemon: { rssBytes: 0, heapUsedBytes: 0, eventLoopPercent } }).strains.map(({ label, value, notes }) => [label, value, ...notes].join(` `));
    expect(
        strains({ memoryBytes: 15 * GIB, memoryRoom: room(0.5), swapBytes: 2 * GIB, swapLimitBytes: 2 * GIB, swapFull: true, pressure: { cpu: 12, memory: 30, io: 15 } }, 95),
    ).toEqual([`Memory 15 / 16 GiB swap full 30% stalled`, `Disk 400 / 1,000 GiB 15% stalled`, `CPU 23% 12% stalled`, `Daemon event loop 95%`]);
    // Work merely queuing is no strain, nor is swap in use while it is not full.
    expect(strains({ swapBytes: GIB, pressure: { cpu: 2, memory: 0, io: 5 } })).toEqual([]);
});

it(`says a figure it was not given as unknown, never as zero`, () => {
    const older = readoutOf({ cpuPercent: undefined, diskBytes: undefined, memoryBytes: 900 * MIB });
    expect(older.gauges.map((gauge) => [gauge.key, gauge.value, gauge.fraction === undefined])).toEqual([
        [`cpu`, `–`, true],
        [`memory`, `900 MiB / 16 GiB`, false],
    ]);
    expect(older.memoryRows).toEqual([]);
    expect(readoutOf({ memoryBreakdown: { anonymousBytes: 0, kernelBytes: GIB / 2 } }).memoryRows.map((row) => [row.key, row.value])).toEqual([
        [`anonymousBytes`, `0 B`],
        [`kernelBytes`, `512 MiB`],
    ]);
});

// The list answers where the memory went; its tail answers least, and a fold hiding a single row saves nothing.
it(`folds the tail of its lists behind a line that sums it, never a single row`, () => {
    const sessions = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`s${at + 1}`, { processes: 2, rssBytes: (700 - at * 100) * MIB }]));
    const seven = readoutOf({}, { sessions: sessions(7) });
    expect([seven.sessions.map((row) => row.key), seven.smallSessionsBytes]).toEqual([[`s1`, `s2`, `s3`, `s4`, `s5`], 300 * MIB]);
    expect(readoutOf({}, { sessions: sessions(6) }).sessions).toHaveLength(6);

    const kind = (mib: number) => ({ processes: 1, rssBytes: mib * MIB });
    const kinds = readoutOf({}, { roles: { toolchain: kind(2_000), browser: kind(1_200), other: kind(60), git: kind(30), terminal: kind(10) } });
    expect([kinds.roles.map((row) => row.key), kinds.smallRolesBytes]).toEqual([[`toolchain`, `browser`, `other`], 40 * MIB]);
    expect(readoutOf({}, { roles: { toolchain: kind(2_000), browser: kind(1_200), searchEngine: kind(800), git: kind(30) } }).smallRoles).toEqual([]);
});
