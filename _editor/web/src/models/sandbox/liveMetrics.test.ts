import { resetSandboxScope } from "@intentic/extension-api";
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { type ComputedRef, shallowRef } from "vue";
import type { SandboxRpc } from "../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

/* Whether the board asks at all is the whole promise of the preference: off must mean no request, so the daemon (which
 * measures only when asked) measures nothing. The query layer is stood in for, so what is pinned is what this module
 * hands it: when it may run, how often, and what it asks for. */

interface CapturedOptions {
    readonly queryKey: ComputedRef<unknown[]>;
    readonly enabled: ComputedRef<boolean>;
    readonly refetchInterval: (query: { readonly state: { readonly status: string } }) => number | false;
    readonly queryFn: () => Promise<SandboxMetrics>;
}

const captured: { options?: CapturedOptions } = {};
const data = shallowRef<SandboxMetrics | undefined>(undefined);
const reading: SandboxMetrics = {
    at: 1,
    sandbox: { cores: 4, memoryBytes: 1, memoryLimitBytes: 2, loadAverage: [0, 0, 0], processes: 3 },
    daemon: { rssBytes: 1, heapUsedBytes: 1 },
    sessions: {},
    roles: {},
};
const measure = jest.fn<SandboxRpc[`system`][`metrics`]>(async () => reading);

jest.doMock("../../client/sandbox/useSandboxQuery", () => ({
    useSandboxQuery: (options: CapturedOptions) => {
        captured.options = options;
        return { query: { data }, error: { value: undefined } };
    },
}));
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ system: { metrics: measure } }) }));

const { allProcessesOf, cardUsages, heaviestRoles, heaviestSessions, LIVE_METRICS_POLL_MS, restOf, showLiveMetrics, useLiveMetrics } = await import("./liveMetrics");
const { setDaemonRoutes } = await import("../../client/sandbox/useDaemonRoutes");
const { activeSandboxId } = await import("../../app/storage/activeSandbox");
const { UNPERSISTED } = await import("../../lib/queryPersistence");

const optionsOf = (): CapturedOptions => {
    if (captured.options === undefined) {
        throw new Error(`useLiveMetrics never reached the query layer`);
    }
    return captured.options;
};

afterEach(() => {
    showLiveMetrics.value = false;
    data.value = undefined;
    resetSandboxScope();
    measure.mockClear();
});

describe("useLiveMetrics", () => {
    it("never asks while the preference is off, and shows nothing it already had", () => {
        data.value = reading;
        const metrics = useLiveMetrics();
        expect(optionsOf().enabled.value).toBe(false);
        expect(metrics.value).toBeUndefined();
    });

    it("once on, asks every three seconds, and stops asking after a refusal", () => {
        showLiveMetrics.value = true;
        data.value = reading;
        const metrics = useLiveMetrics();
        expect(optionsOf().enabled.value).toBe(true);
        expect(metrics.value).toBe(reading);
        expect(LIVE_METRICS_POLL_MS).toBe(3_000);
        expect(optionsOf().refetchInterval({ state: { status: `success` } })).toBe(3_000);
        expect(optionsOf().refetchInterval({ state: { status: `error` } })).toBe(false);
    });

    it("turning it off stops the asking at once, without leaving the board", () => {
        showLiveMetrics.value = true;
        useLiveMetrics();
        expect(optionsOf().enabled.value).toBe(true);
        showLiveMetrics.value = false;
        expect(optionsOf().enabled.value).toBe(false);
    });

    it("does not ask a daemon that says it has no such route", () => {
        showLiveMetrics.value = true;
        setDaemonRoutes([`system.info`]);
        useLiveMetrics();
        expect(optionsOf().enabled.value).toBe(false);
        setDaemonRoutes([`system.info`, `system.metrics`]);
        expect(optionsOf().enabled.value).toBe(true);
    });

    it("reads the daemon's system.metrics, for the active sandbox", async () => {
        showLiveMetrics.value = true;
        useLiveMetrics();
        expect(await optionsOf().queryFn()).toEqual(reading);
        expect(measure.mock.calls).toEqual([[undefined, { context: {} }]]);
        // Kept in memory alone: a reading is superseded every few seconds, so a disk copy would only ever be stale.
        expect(optionsOf().queryKey.value).toEqual([`system.metrics`, UNPERSISTED, activeSandboxId]);
    });
});

describe("heaviestRoles", () => {
    it("names the kinds holding the most memory, heaviest first, and never one holding none", () => {
        expect(
            heaviestRoles(
                {
                    browser: { processes: 20, rssBytes: 300 },
                    toolchain: { processes: 4, rssBytes: 900 },
                    other: { processes: 2, rssBytes: 0 },
                    git: { processes: 1, rssBytes: 10 },
                    // Swapped out is held all the same: it counts with what is resident.
                    searchEngine: { processes: 1, rssBytes: 100, swapBytes: 300 },
                },
                3,
            ),
        ).toEqual([
            { role: `toolchain`, memoryBytes: 900 },
            { role: `searchEngine`, memoryBytes: 400 },
            { role: `browser`, memoryBytes: 300 },
        ]);
    });
});

// A card says what its conversation and every subagent under it hold, whichever card each is drawn on; the panel lists
// only the cards no other counts, so each process is in one row, and those rows and the rest are every process.
describe("subagents roll up into the card that spawned them", () => {
    // p spawned c (riding p's card) and r (standing as its own card: it owes a land); r spawned g (riding r's card) and
    // w, a run's step on the run's card. q stands apart. All figures are resident + swapped.
    const sessions: SandboxMetrics[`sessions`] = {
        p: { processes: 2, rssBytes: 100, cpuPercent: 1 },
        c: { processes: 3, rssBytes: 200, swapBytes: 50, cpuPercent: 10 },
        r: { processes: 1, rssBytes: 400, cpuPercent: 20 },
        g: { processes: 4, rssBytes: 800 },
        w: { processes: 1, rssBytes: 1_000, cpuPercent: 5 },
        q: { processes: 1, rssBytes: 7 },
    };
    const cards = new Map([
        [`c`, `p`],
        [`g`, `r`],
        [`w`, `run:1`],
    ]);
    const spawners = new Map([
        [`c`, `p`],
        [`r`, `p`],
        [`g`, `r`],
        [`w`, `r`],
        [`run:1`, `r`],
    ]);
    const cardOf = (id: string): string => cards.get(id) ?? id;
    const spawnParentOf = (key: string): string | undefined => spawners.get(key);

    it("counts each card's own work apart from its subagents', and every subagent in the card that spawned it", () => {
        const usage = cardUsages(sessions, cardOf, spawnParentOf);
        expect(usage.get(`run:1`)).toEqual({ memoryBytes: 1_000, cpuPercent: 5, processes: 1, own: { memoryBytes: 1_000, cpuPercent: 5, processes: 1 }, subagents: 0, parent: `r` });
        expect(usage.get(`r`)).toEqual({
            memoryBytes: 2_200,
            cpuPercent: 25,
            processes: 6,
            own: { memoryBytes: 400, cpuPercent: 20, processes: 1 },
            // g rides r's card; the run's step w counts through the run's card.
            subagents: 2,
            parent: `p`,
        });
        expect(usage.get(`p`)).toEqual({
            memoryBytes: 2_550,
            cpuPercent: 36,
            processes: 11,
            own: { memoryBytes: 100, cpuPercent: 1, processes: 2 },
            subagents: 4,
            parent: undefined,
        });
        expect(usage.get(`q`)?.subagents).toBe(0);
    });

    it("lists only the cards no other counts, so each process is in one row", () => {
        const rows = heaviestSessions(cardUsages(sessions, cardOf, spawnParentOf));
        expect(rows.map((row) => [row.id, row.memoryBytes])).toEqual([
            [`p`, 2_550],
            [`q`, 7],
        ]);
        const every = Object.values(sessions).reduce((sum, session) => sum + session.rssBytes + (session.swapBytes ?? 0), 0);
        expect(rows.reduce((sum, row) => sum + row.memoryBytes, 0)).toBe(every);
    });

    it("gives a spawner holding nothing of its own a card that says what its subagents hold", () => {
        const usage = cardUsages({ c: { processes: 1, rssBytes: 30 } }, (id) => id, (key) => (key === `c` ? `p` : undefined));
        expect(usage.get(`p`)).toEqual({ memoryBytes: 30, cpuPercent: undefined, processes: 1, own: { memoryBytes: 0, cpuPercent: undefined, processes: 0 }, subagents: 1, parent: undefined });
        expect(heaviestSessions(usage).map((row) => row.id)).toEqual([`p`]);
    });

    it("ends a spawn loop at the card that closes it rather than counting forever", () => {
        const usage = cardUsages(
            { a: { processes: 1, rssBytes: 1 }, b: { processes: 1, rssBytes: 2 } },
            (id) => id,
            (key) => (key === `a` ? `b` : key === `b` ? `a` : undefined),
        );
        expect(heaviestSessions(usage).map((row) => [row.id, row.memoryBytes])).toEqual([[`b`, 3]]);
    });

    // The promise the panel makes: its rows, what no card counts and the line under them agree to the byte.
    it("the listed cards and the rest add up to every process", () => {
        const metrics: SandboxMetrics = {
            ...reading,
            sessions,
            unattributed: {
                daemon: { processes: 1, rssBytes: 300, swapBytes: 20, cpuPercent: 2 },
                shared: { processes: 3, rssBytes: 900, swapBytes: 0, cpuPercent: 1 },
                unstamped: { processes: 2, rssBytes: 600, swapBytes: 100, programs: [{ program: `tsgo`, processes: 2, rssBytes: 600, swapBytes: 100 }] },
                hidden: { processes: 1, rssBytes: 10, swapBytes: 0 },
            },
            processTotal: { processes: 19, rssBytes: 4_317, swapBytes: 170, cpuPercent: 39 },
        };
        const rest = restOf(metrics);
        const total = allProcessesOf(metrics);
        if (rest === undefined || total === undefined) {
            throw new Error(`a reading that splits itself has a rest and a total`);
        }
        const rows = heaviestSessions(cardUsages(metrics.sessions, cardOf, spawnParentOf));
        expect(rest).toMatchObject({ memoryBytes: 1_930, processes: 7, cpuPercent: 3, unstamped: { programs: [{ program: `tsgo`, memoryBytes: 700 }] } });
        expect(rows.reduce((sum, row) => sum + row.memoryBytes, rest.memoryBytes)).toBe(total.memoryBytes);
        expect(rows.reduce((sum, row) => sum + row.processes, rest.processes)).toBe(total.processes);
        expect(rows.reduce((sum, row) => sum + (row.cpuPercent ?? 0), rest.cpuPercent ?? 0)).toBe(total.cpuPercent ?? Number.NaN);
    });

    it("says nothing of a rest or a total a daemon that does not split its reading never sent", () => {
        expect([restOf(reading), allProcessesOf(reading)]).toEqual([undefined, undefined]);
    });
});
