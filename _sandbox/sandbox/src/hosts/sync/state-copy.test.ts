import type { DeviceReport } from "@intentic/sandbox-contract/schemas/devices";
import { STATE_COPY_EVERY_MS, type SyncStateCopy } from "@intentic/sandbox-contract/sync/state-copy";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createStateCopy, diskQuiet, nextTurn, type StateCopyTurn } from "./state-copy.js";

const pressure = (full: readonly [number, number, number], some = 60): string =>
    [
        `some avg10=${some}.00 avg60=${some}.00 avg300=${some}.00 total=1`,
        `full avg10=${full[0].toFixed(2)} avg60=${full[1].toFixed(2)} avg300=${full[2].toFixed(2)} total=1`,
    ].join("\n");
const QUIET = pressure([1, 2, 4]);
const BUSY = pressure([41, 30, 22]);
const MINUTE = 60_000;

describe("diskQuiet", () => {
    test("quiet is all three averages under the line, so a load that has only just ended is not quiet yet", () => {
        expect(diskQuiet(QUIET)).toBe(true);
        expect(diskQuiet(pressure([0, 0, 12]))).toBe(false);
        expect(diskQuiet(pressure([0, 11, 5]))).toBe(false);
        expect(diskQuiet(pressure([35, 6, 2]))).toBe(false);
    });

    test("tasks waiting while others still run is not pressure, and a kernel that says nothing holds nothing back", () => {
        expect(diskQuiet(pressure([1, 1, 1], 95))).toBe(true);
        expect(diskQuiet(undefined)).toBe(true);
    });
});

describe("nextTurn", () => {
    test("one copy comes due ten minutes after the last was made, not after it was offered", () => {
        const offered = nextTurn({}, { now: 1000, made: undefined, quiet: true });
        expect(offered).toEqual({ run: 1000, offered: 1000 });
        // Nobody has made it for an hour: the same one stands.
        expect(nextTurn(offered, { now: 60 * MINUTE, made: undefined, quiet: true })).toEqual(offered);
        const made = nextTurn(offered, { now: 61 * MINUTE, made: 1000, quiet: true });
        expect(made).toEqual({ run: 1000, offered: 1000, madeAt: 61 * MINUTE });
        expect(nextTurn(made, { now: 61 * MINUTE + STATE_COPY_EVERY_MS - 1, made: 1000, quiet: true })).toEqual(made);
        const next = 61 * MINUTE + STATE_COPY_EVERY_MS;
        expect(nextTurn(made, { now: next, made: 1000, quiet: true })).toEqual({ run: next, offered: next });
    });

    test("a copy that comes due while the disk is busy waits however long that lasts, and says since when", () => {
        let turn: StateCopyTurn = { run: 1000, madeAt: 1000 };
        for (let now = 1000 + STATE_COPY_EVERY_MS; now < 24 * 60 * MINUTE; now += 30_000) {
            turn = nextTurn(turn, { now, made: 1000, quiet: false });
            expect(turn.offered).toBeUndefined();
        }
        expect(turn).toEqual({ run: 1000, madeAt: 1000, waitingSince: 1000 + STATE_COPY_EVERY_MS });
        expect(nextTurn(turn, { now: 25 * 60 * MINUTE, made: 1000, quiet: true })).toEqual({ run: 25 * 60 * MINUTE, offered: 25 * 60 * MINUTE });
    });

    test("an offer nobody took is withdrawn while the disk is busy, and one already made leaves nothing waiting", () => {
        expect(nextTurn({ run: 1000, offered: 1000 }, { now: 2000, made: undefined, quiet: false })).toEqual({ run: 1000, waitingSince: 2000 });
        expect(nextTurn({ run: 1000, offered: 1000 }, { now: 2000, made: 1000, quiet: false })).toEqual({ run: 1000, madeAt: 2000 });
    });

    test("a daemon that restarted carries on from the copy the computers say they made", () => {
        expect(nextTurn({}, { now: 5 * MINUTE, made: 3 * MINUTE, quiet: true })).toEqual({ run: 3 * MINUTE, madeAt: 3 * MINUTE, offered: 3 * MINUTE });
        expect(nextTurn({}, { now: 14 * MINUTE, made: 3 * MINUTE, quiet: true })).toEqual({ run: 14 * MINUTE, offered: 14 * MINUTE });
    });

    test("a clock set back never offers a number that was used", () => {
        expect(nextTurn({}, { now: 10, made: 9000, quiet: true })).toEqual({ run: 9000, madeAt: 10, offered: 9000 });
        expect(nextTurn({ run: 9000, madeAt: -STATE_COPY_EVERY_MS }, { now: 10, made: 9000, quiet: true })).toEqual({ run: 9001, offered: 9001 });
    });
});

describe("createStateCopy", () => {
    beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => jest.useRealTimers());

    const sandbox = () => {
        const said: SyncStateCopy[] = [];
        const world = { stateCopy: false, unreadable: false, disk: QUIET, reads: 0, made: undefined as number | undefined, listener: () => {}, changed: 0 };
        const copy = createStateCopy({
            load: async () => ({ settings: { stateCopy: world.stateCopy }, unreadable: world.unreadable }),
            reports: async () => [{ pairings: [{ stateCopy: { wanted: true, run: world.made } }, {}] }] as unknown as DeviceReport[],
            read: async () => {
                world.reads += 1;
                return world.disk;
            },
            say: (word) => void said.push(word),
            changed: () => void (world.changed += 1),
            warn: (error) => {
                throw error;
            },
            now: Date.now,
        });
        const start = (): (() => void) =>
            copy.start((listener) => {
                world.listener = listener;
                return () => {};
            });
        const set = async (change: Partial<typeof world>): Promise<void> => {
            Object.assign(world, change);
            world.listener();
            await advanceTimersByTimeAsync(0);
        };
        return { world, copy, start, said, set, last: () => said.at(-1) };
    };

    test("a sandbox nobody turned it on for says so, and its disk is never looked at", async () => {
        const { world, start, said } = sandbox();
        start();
        await advanceTimersByTimeAsync(60 * MINUTE);
        expect(said).toEqual([{ wanted: false }]);
        expect(world.reads).toBe(0);
    });

    test("turned on, a copy is offered at once on a quiet disk; turned off, it is taken back and the looking ends", async () => {
        const { world, start, set, last } = sandbox();
        start();
        await set({ stateCopy: true });
        expect(last()).toEqual({ wanted: true, run: 1_000_000 });
        await set({ stateCopy: false });
        expect(last()).toEqual({ wanted: false });
        const looked = world.reads;
        await advanceTimersByTimeAsync(60 * MINUTE);
        expect(world.reads).toBe(looked);
    });

    test("turned on over a busy disk, nothing is offered until it has been quiet, and the page hears of the wait and its end", async () => {
        const { world, copy, start, set, last } = sandbox();
        start();
        await set({ stateCopy: true, disk: BUSY });
        expect(last()).toEqual({ wanted: true });
        expect(copy.status()).toEqual({ waitingSince: 1_000_000 });
        await advanceTimersByTimeAsync(6 * 60 * MINUTE);
        expect(last()).toEqual({ wanted: true });
        expect(world.changed).toBe(1);
        world.disk = QUIET;
        await advanceTimersByTimeAsync(30_000);
        expect(last()).toEqual({ wanted: true, run: 1_000_000 + 6 * 60 * MINUTE + 30_000 });
        expect(copy.status()).toEqual({});
        expect(world.changed).toBe(2);
    });

    test("one number per ten minutes once a computer makes each", async () => {
        const { world, start, said, set } = sandbox();
        start();
        await set({ stateCopy: true });
        for (let look = 0; look < 120; look += 1) {
            world.made = said.at(-1)?.run;
            await advanceTimersByTimeAsync(30_000);
        }
        // An hour of looks every half a minute.
        expect(new Set(said.map(({ run }) => run)).size - 1).toBe(6);
    });

    test("a daemon starting with it on waits for the computers' reports before it offers one", async () => {
        const { world, start, said, last } = sandbox();
        world.stateCopy = true;
        start();
        await advanceTimersByTimeAsync(30_000);
        expect(said).toEqual([{ wanted: true }]);
        world.made = 990_000;
        await advanceTimersByTimeAsync(30_000);
        expect(last()).toEqual({ wanted: true, run: 990_000 });
    });

    test("a settings file nobody can read turns nothing off", async () => {
        const { start, set, last } = sandbox();
        start();
        await set({ stateCopy: true });
        await set({ stateCopy: false, unreadable: true });
        expect(last()).toMatchObject({ wanted: true });
    });
});
