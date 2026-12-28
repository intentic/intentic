import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { t } from "@intentic/ui/i18n";
import { type RankedBy, whatUses, whoUses } from "./resourceEaters";

const GIB = 2 ** 30;
const MIB = 2 ** 20;
const nothing = { processes: 0, rssBytes: 0 };
const group = (mib: number, cpuPercent?: number) => ({ processes: 1, rssBytes: mib * MIB, ...(cpuPercent === undefined ? {} : { cpuPercent }) });

const reading = (over: Partial<SandboxMetrics>): SandboxMetrics => ({
    at: 1,
    sandbox: {
        cores: 24,
        memoryBytes: 14 * GIB,
        memoryLimitBytes: 16 * GIB,
        memoryRoom: { reservedBytes: 0, personNeedBytes: GIB, stallPercent: 0, stallLimitPercent: 20 },
        loadAverage: [0, 0, 0],
        processes: 1,
    },
    daemon: { rssBytes: 0, heapUsedBytes: 0 },
    sessions: {},
    roles: {},
    unattributed: { daemon: nothing, shared: nothing, unstamped: { ...nothing, programs: [] } },
    processTotal: nothing,
    ...over,
});
const who = (metrics: SandboxMetrics, by: RankedBy) => whoUses(t, metrics, undefined, (key) => ({ icon: `comments`, label: key }), by);

// The sandbox this list was made for: 1,055% CPU, 898% of it in one grey line under a list of sessions.
it(`ranks what no session accounts for among the sessions, by the resource picked`, () => {
    const metrics = reading({
        sessions: { build: group(3_000, 130), idle: group(200, 0.3) },
        unattributed: {
            daemon: group(1_200, 20),
            shared: group(100, 2),
            unstamped: {
                ...group(2_500, 876),
                programs: [
                    { program: `node`, processes: 4, rssBytes: 2_000 * MIB, swapBytes: 0 },
                    { program: `dockerd`, processes: 1, rssBytes: 500 * MIB, swapBytes: 0 },
                ],
            },
        },
    });
    const drawn = (by: RankedBy) =>
        who(metrics, by).rows.map(({ label, note, value, unit }) => [label, note, [value, unit].filter(Boolean).join(` `)]);
    expect(drawn(`cpu`).slice(0, 3)).toEqual([
        [`Outside any session`, `node, dockerd`, `8.8`],
        [`build`, undefined, `1.3`],
        [`Intentic itself`, undefined, `0.2`],
    ]);
    expect(drawn(`memory`)).toEqual([
        [`build`, undefined, `2.9 GiB`],
        [`Outside any session`, `node, dockerd`, `2.4 GiB`],
        [`Intentic itself`, undefined, `1.2 GiB`],
        [`idle`, undefined, `200 MiB`],
        [`Shared services`, undefined, `100 MiB`],
    ]);
});

it(`warns of a session holding a quarter of the memory there is, and only where memory is what is ranked`, () => {
    const metrics = reading({ sessions: { heavy: group(4_096, 10), light: group(4_095, 900) } });
    expect(who(metrics, `memory`).rows.map((row) => [row.key, row.warn])).toEqual([
        [`heavy`, true],
        [`light`, false],
    ]);
    expect(who(metrics, `cpu`).rows.map((row) => row.warn)).toEqual([false, false]);
});

// The list answers what is eating the box; its tail answers least, and a fold hiding a single row saves nothing.
it(`folds the tail behind a line that sums it, never a single row`, () => {
    const sessions = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`s${at + 1}`, group(2_000 - at * 100)]));
    const nine = who(reading({ sessions: sessions(9) }), `memory`);
    expect([nine.rows.length, nine.more.map((row) => row.key), nine.moreValue]).toEqual([7, [`s8`, `s9`], `2.4 GiB`]);
    expect(who(reading({ sessions: sessions(8) }), `memory`).rows).toHaveLength(8);

    const kinds = whatUses(
        t,
        reading({ roles: { toolchain: group(2_000), browser: group(1_200), other: group(60), git: group(30), terminal: group(10) } }),
        `memory`,
    );
    expect([kinds?.rows.map((row) => row.key), kinds?.moreValue]).toEqual([[`toolchain`, `browser`, `other`], `40 MiB`]);
});

it(`has no list of kinds by CPU from a daemon that measures none`, () => {
    expect(whatUses(t, reading({ roles: { toolchain: group(2_000) } }), `cpu`)).toBeUndefined();
    expect(whatUses(t, reading({ roles: { toolchain: group(2_000, 250) } }), `cpu`)?.rows.map((row) => row.value)).toEqual([`2.5`]);
});
