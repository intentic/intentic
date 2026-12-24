import type { AccountUsage, AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { pino } from "pino";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { AccountUsageStore } from "./account-usage.js";
import { createHeadroomService, FRESH_MS, type HeadroomReading, type HeadroomSource, type HeadroomTarget } from "./headroom.js";
import type { SpendPace } from "./pace/spend-pace.js";
import { memoryUsageParkStore, type UsageParkStore } from "./usage-parks.js";

/* WHEN A READING IS TAKEN, which is the whole of what this service decides: the readers are stood up as counting stubs. */

const silent = pino({ level: "silent" });
const NOW = 1_700_000_000_000;
// Leaves each reading as its reader placed it; what a pace adds is spend-pace.integration.test.ts's.
const UNPACED: SpendPace = { noted: async (_provider, _account, usage) => usage };

const memoryStore = (stored: Record<string, AccountUsage> = {}): { store: AccountUsageStore; recorded: Record<string, AccountUsage> } => {
    const recorded = { ...stored };
    return {
        recorded,
        store: {
            read: async () => recorded,
            record: async (id, usage) => {
                recorded[id] = usage;
            },
            markUnread: async (id, unread) => {
                const usage = recorded[id];
                if (usage === undefined) {
                    return undefined;
                }
                recorded[id] = { ...usage, unread: { ...unread, since: usage.unread?.since ?? unread.since } };
                return recorded[id];
            },
            contradict: async (id, contradicted, takenBefore) => {
                const usage = recorded[id];
                if (usage === undefined || usage.measuredAt >= takenBefore) {
                    return undefined;
                }
                recorded[id] = { ...usage, contradicted };
                return recorded[id];
            },
            clear: async (id) => {
                delete recorded[id];
            },
        },
    };
};

// The plan's week at this much use: an allowance group of one window.
const planWeek = (utilization: number): AllowanceGroup[] => [
    { id: "plan", gates: "all", windows: [{ id: "plan:7d", utilization, periodSeconds: 7 * 86_400, gates: "all" }] },
];
const WINDOWS: HeadroomReading = { groups: planWeek(40) };

// A source whose every target counts its reads and answers what it is told to.
const source = (
    targets: readonly { key: string; provider: HeadroomTarget["provider"]; minAgeMs?: number; answer?: () => Promise<HeadroomReading> }[],
) => {
    const reads: Record<string, number> = {};
    return {
        reads,
        source: {
            targets: async () =>
                targets.map((target) => ({
                    key: target.key,
                    provider: target.provider,
                    ...(target.minAgeMs === undefined ? {} : { minAgeMs: target.minAgeMs }),
                    read: async () => {
                        reads[target.key] = (reads[target.key] ?? 0) + 1;
                        return target.answer === undefined ? WINDOWS : target.answer();
                    },
                })),
        } satisfies HeadroomSource,
    };
};

test("reads every target in scope, records what it found, and announces each write", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const { store, recorded } = memoryStore();
        const { source: claude, reads } = source([
            { key: "a", provider: "claude" },
            { key: "gemini:g.json", provider: "gemini" },
        ]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });
        const announced: string[] = [];
        service.onChange((provider, account) => announced.push(`${provider}/${account}`));

        await service.refresh({ scope: { providers: ["claude"] } });
        expect(reads).toEqual({ a: 1 });
        expect(recorded["a"]).toEqual({ groups: [...WINDOWS.groups], measuredAt: NOW });
        expect(announced).toEqual(["claude/a"]);

        await service.refresh();
        // The Claude account was read a moment ago and is left alone; the Google file is due.
        expect(reads).toEqual({ a: 1, "gemini:g.json": 1 });
        expect(announced).toEqual(["claude/a", "gemini/gemini:g.json"]);
    } finally {
        jest.useRealTimers();
    }
});

test("a reading within the freshness bound is not retaken, unless the caller says something happened", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const fresh: AccountUsage = { groups: [...WINDOWS.groups], measuredAt: NOW - FRESH_MS / 2 };
        const { store } = memoryStore({ a: fresh });
        const { source: claude, reads } = source([{ key: "a", provider: "claude" }]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });

        await service.refresh();
        expect(reads).toEqual({});
        // A turn settled, a plan refused: the bound is the caller's to lower.
        await service.refresh({ maxAgeMs: 0 });
        expect(reads).toEqual({ a: 1 });
        // And an account can be named on its own.
        await service.refresh({ scope: { account: "a" }, maxAgeMs: 0 });
        expect(reads).toEqual({ a: 2 });
    } finally {
        jest.useRealTimers();
    }
});

test("two triggers landing together cost one read, and a failed read leaves the last snapshot standing", async () => {
    const known: AccountUsage = { groups: planWeek(98), measuredAt: 0 };
    const { store, recorded } = memoryStore({ a: known });
    let answer = (): void => {};
    const held = new Promise<HeadroomReading>((resolve) => {
        answer = () => resolve({ groups: [] });
    });
    const { source: claude, reads } = source([{ key: "a", provider: "claude", answer: () => held }]);
    const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });

    const first = service.refresh({ maxAgeMs: 0 });
    const second = service.refresh({ maxAgeMs: 0 });
    answer();
    await Promise.all([first, second]);
    expect(reads).toEqual({ a: 1 });
    // An empty window list means "could not read", never "this account has no limits": the reading stands, marked as
    // one a re-read could not reach.
    expect(recorded["a"]).toEqual({ ...known, unread: { since: expect.any(Number), reason: "the provider gave no reading" } });
});

// More accounts than a sweep reads at once: a second trigger arriving while the first still has some queued decided
// they were due too, and read them itself. The first must not read them again once it gets there: those reads began
// after it decided. The second caller still waits for every read it counted as due.
test("two sweeps that meet read each due account once, and each waits for the reads it counted as due", async () => {
    const { store, recorded } = memoryStore();
    const releases = new Map<string, () => void>();
    // Each account's first read waits to be let go; any read after it answers at once.
    const gated = (key: string) => (): Promise<HeadroomReading> =>
        releases.has(key)
            ? Promise.resolve(WINDOWS)
            : new Promise<HeadroomReading>((resolve) => {
                  releases.set(key, () => resolve(WINDOWS));
              });
    const keys = ["a", "b", "c", "d", "e", "f"];
    const { source: claude, reads } = source(keys.map((key) => ({ key, provider: "claude" as const, answer: gated(key) })));
    const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });
    const tick = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 5));

    const first = service.refresh();
    await tick();
    expect(Object.keys(reads).toSorted()).toEqual(["a", "b", "c", "d"]);
    let secondDone = false;
    const second = service.refresh().then(() => {
        secondDone = true;
    });
    await tick();
    // The second sweep took the two the first had queued; they land before the first reaches them.
    expect(Object.keys(reads).toSorted()).toEqual(keys);
    releases.get("e")?.();
    releases.get("f")?.();
    await second;
    expect(secondDone).toBe(true);
    for (const key of ["a", "b", "c", "d"]) {
        releases.get(key)?.();
    }
    await first;
    expect(reads).toEqual(Object.fromEntries(keys.map((key) => [key, 1])));
    expect(Object.keys(recorded).toSorted()).toEqual(keys);
});

test("a target's own read budget outranks any freshness a trigger asks for, and only a watched re-measure spends it early", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const budget = FRESH_MS * 5;
        const { store } = memoryStore({ budgeted: { groups: [...WINDOWS.groups], measuredAt: NOW - FRESH_MS * 2 } });
        const { source: mixed, reads } = source([
            { key: "budgeted", provider: "claude", minAgeMs: budget },
            { key: "gemini:g.json", provider: "gemini" },
        ]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [mixed], logger: silent });

        // Both are past the service's own bound; only the one with no budget of its own is read.
        await service.refresh();
        expect(reads).toEqual({ "gemini:g.json": 1 });

        // "Something just happened" is not a person waiting: a refused turn, a settled turn and a warm-up all say zero,
        // they all recur on their own, and together they outrun any endpoint's budget. The budget wins.
        await service.refresh({ maxAgeMs: 0 });
        expect(reads).toEqual({ "gemini:g.json": 2 });

        // Someone pressed something and is watching the number, so it is taken now rather than at the endpoint's
        // convenience. The one caller allowed to spend the budget early, because there is a person per press.
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(reads).toEqual({ budgeted: 1, "gemini:g.json": 3 });
    } finally {
        jest.useRealTimers();
    }
});

test("honours the endpoint's own stay-away, even for a press someone is watching", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const { store } = memoryStore();
        let calls = 0;
        const { source: claude } = source([
            {
                key: "a",
                provider: "claude",
                answer: async () => {
                    calls += 1;
                    return calls === 1 ? { groups: [], retryAfterMs: 600_000 } : WINDOWS;
                },
            },
        ]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });

        await service.refresh({ maxAgeMs: 0, watched: true });
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(calls).toBe(1);
        // Reported for as long as it holds, so a screen can say why a re-measure moved nothing.
        expect(service.held()).toEqual([{ provider: "claude", account: "a", until: NOW + 600_000 }]);
        expect(await service.parked("a")).toBe(true);
        jest.setSystemTime(NOW + 600_001);
        expect(service.held()).toEqual([]);
        expect(await service.parked("a")).toBe(false);
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(calls).toBe(2);
    } finally {
        jest.useRealTimers();
    }
});

// The park is the only thing standing between a rate-limited account and a read it will be refused. Held in memory it
// lasted exactly as long as the process: every restart dropped it, the boot sweep asked the account the provider was
// refusing, and the answer was a stay-away measured from that moment — so restarting pushed the number further out of
// reach than leaving it alone would have.
test("a press a park held off reads the account once the park lifts, without another press", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const { store, recorded } = memoryStore();
        let calls = 0;
        const { source: claude } = source([
            {
                key: "a",
                provider: "claude",
                answer: async () => {
                    calls += 1;
                    return calls === 1 ? { groups: [], retryAfterMs: 600_000 } : WINDOWS;
                },
            },
        ]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });
        // The first read earns the park; an unwatched trigger while it holds owes nobody a read.
        await service.refresh({ maxAgeMs: 0 });
        await service.refresh({ maxAgeMs: 0 });
        await advanceTimersByTimeAsync(600_001);
        expect(calls).toBe(1);

        await service.refresh({ maxAgeMs: 0 });
        expect(calls).toBe(2);
        // Parked again, a press is held off, twice, and owed one read at the instant the park lifts.
        calls = 0;
        await service.park("claude", "a", 300_000);
        await service.refresh({ maxAgeMs: 0, watched: true });
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(calls).toBe(0);
        await advanceTimersByTimeAsync(299_000);
        expect(calls).toBe(0);
        await advanceTimersByTimeAsync(2_000);
        expect(calls).toBe(1);
        expect(recorded["a"]?.groups).toEqual([...WINDOWS.groups]);
    } finally {
        jest.useRealTimers();
    }
});

test("a park outlives the process that earned it, so a restart cannot spend the read it was holding off", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const parks: UsageParkStore = memoryUsageParkStore();
        const reader = (): ReturnType<typeof source> =>
            source([{ key: "a", provider: "claude", answer: async () => ({ groups: [], retryAfterMs: 3_600_000 }) }]);

        const before = reader();
        const first = createHeadroomService({ store: memoryStore().store, parks, pace: UNPACED, sources: [before.source], logger: silent });
        await first.refresh({ maxAgeMs: 0, watched: true });
        expect(before.reads).toEqual({ a: 1 });

        // Same box, new process: fresh service, fresh maps, the same park file.
        const after = reader();
        const restarted = createHeadroomService({ store: memoryStore().store, parks, pace: UNPACED, sources: [after.source], logger: silent });
        await restarted.refresh({ maxAgeMs: 0, watched: true });
        expect(after.reads).toEqual({});
        // And the new process can say what it is waiting on, without having earned the refusal itself.
        expect(restarted.held()).toEqual([{ provider: "claude", account: "a", until: NOW + 3_600_000 }]);

        // Past the instant the provider named, the next trigger asks again — a park is a wait, not a write-off.
        jest.setSystemTime(NOW + 3_600_001);
        await restarted.refresh({ maxAgeMs: 0, watched: true });
        expect(after.reads).toEqual({ a: 1 });
    } finally {
        jest.useRealTimers();
    }
});

test("disconnecting an account lifts its park too, so a reconnect is not held off by the credential it replaced", async () => {
    const parks = memoryUsageParkStore();
    const { store } = memoryStore();
    const { source: claude } = source([{ key: "a", provider: "claude", answer: async () => ({ groups: [], retryAfterMs: 600_000 }) }]);
    const service = createHeadroomService({ store, parks, pace: UNPACED, sources: [claude], logger: silent });

    await service.refresh({ maxAgeMs: 0, watched: true });
    expect(await service.parked("a")).toBe(true);
    await service.clear("claude", "a");
    expect(await service.parked("a")).toBe(false);
    expect(await parks.read()).toEqual({});
});

test("answers a caller on time even when the endpoint is not, and the reading still lands", async () => {
    const { store, recorded } = memoryStore();
    let answer = (): void => {};
    const held = new Promise<HeadroomReading>((resolve) => {
        answer = () => resolve(WINDOWS);
    });
    const { source: claude } = source([{ key: "a", provider: "claude", answer: () => held }]);
    const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });

    await service.refresh({ withinMs: 1 });
    expect(recorded).toEqual({});
    answer();
    await service.refresh();
    expect(recorded["a"]?.groups).toEqual([...WINDOWS.groups]);
});

test("a reading handed in from elsewhere is recorded and announced like a swept one, and a clear is announced too", async () => {
    const { store, recorded } = memoryStore();
    const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [], logger: silent });
    const announced: [string, string, AccountUsage | undefined][] = [];
    service.onChange((provider, account, usage) => announced.push([provider, account, usage]));

    const usage: AccountUsage = { groups: [...WINDOWS.groups], measuredAt: 5 };
    await service.record("codex", "codex:one.json", usage);
    await service.clear("codex", "codex:one.json");
    expect(recorded).toEqual({});
    expect(announced).toEqual([
        ["codex", "codex:one.json", usage],
        ["codex", "codex:one.json", undefined],
    ]);
});

test("a watched re-measure of a whole reader asks the store to take its answer as it stands, and says what it replaced", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const before: AccountUsage = { groups: planWeek(100), measuredAt: NOW - 10 * 60_000 };
        const { store, recorded } = memoryStore({ a: before });
        const options: unknown[] = [];
        const recording: AccountUsageStore = {
            ...store,
            record: async (id, usage, given) => {
                options.push(given);
                await store.record(id, usage, given);
            },
        };
        const whole: HeadroomSource = { targets: async () => [{ key: "a", provider: "claude", whole: true, read: async () => WINDOWS }] };
        const service = createHeadroomService({ store: recording, parks: memoryUsageParkStore(), pace: UNPACED, sources: [whole], logger: silent });
        const replaced: (AccountUsage | undefined)[] = [];
        service.onChange((_provider, _account, _usage, previous) => replaced.push(previous));

        await service.refresh({ maxAgeMs: 0 });
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(options).toEqual([
            { whole: true, pressed: false },
            { whole: true, pressed: true },
        ]);
        expect(replaced).toEqual([before, { groups: [...WINDOWS.groups], measuredAt: NOW }]);
        expect(recorded["a"]?.groups).toEqual([...WINDOWS.groups]);
    } finally {
        jest.useRealTimers();
    }
});

// A read that gives no pools is a read that failed: it never retires the last snapshot, which it marks unread instead.
test("a read that gives no pools keeps the last snapshot", async () => {
    const { store, recorded } = memoryStore();
    let answer: HeadroomReading = WINDOWS;
    const { source: cursor } = source([{ key: "a", provider: "cursor", answer: async () => answer }]);
    const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [cursor], logger: silent });
    const announced: (AccountUsage | undefined)[] = [];
    service.onChange((_provider, _account, usage) => announced.push(usage));

    await service.refresh({ maxAgeMs: 0 });
    expect(recorded["a"]?.groups).toEqual([...WINDOWS.groups]);

    answer = { groups: [] };
    await service.refresh({ maxAgeMs: 0 });
    expect(recorded["a"]?.groups).toEqual([...WINDOWS.groups]);
    expect(announced).toEqual([
        expect.objectContaining({ groups: WINDOWS.groups }),
        expect.objectContaining({ groups: WINDOWS.groups, unread: expect.objectContaining({ reason: "the provider gave no reading" }) }),
    ]);
});

// The rail printed "1h ago" over thirty accounts read a minute ago because four Google accounts had started answering
// "Verify your account to continue." and the reader turned that into nothing: no mark, no log, only an age that grew.
// Every earlier fix named one more way a read could fail; this pins the rule that covers all of them, including the ones
// nobody has met yet: any failed attempt is stamped on the snapshot it failed to replace, with the reader's words.
test("any failed re-read is marked on the snapshot with the provider's words, once, until a read lands", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const last: AccountUsage = { groups: [...WINDOWS.groups], measuredAt: NOW - 90 * 60_000 };
        const { store, recorded } = memoryStore({ "gemini:g.json": last, "codex:c.json": last });
        let google: HeadroomReading = { groups: [], failure: "Verify your account to continue." };
        const { source: routed } = source([
            { key: "gemini:g.json", provider: "gemini", answer: async () => google },
            // A reader that says nothing about why is marked all the same: the words are optional, the mark is not.
            { key: "codex:c.json", provider: "codex", answer: async () => ({ groups: [] }) },
        ]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [routed], logger: silent });
        const announced: string[] = [];
        service.onChange((_provider, account, usage) => announced.push(`${account}:${usage?.unread?.reason ?? "read"}`));

        await service.refresh({ maxAgeMs: 0 });
        expect(recorded["gemini:g.json"]).toEqual({ ...last, unread: { since: NOW, reason: "Verify your account to continue." } });
        expect(recorded["codex:c.json"]?.unread).toEqual({ since: NOW, reason: "the provider gave no reading" });

        // Failing again keeps when it started, and does not redraw every open window each sweep.
        jest.setSystemTime(NOW + FRESH_MS);
        await service.refresh({ maxAgeMs: 0 });
        expect(recorded["gemini:g.json"]?.unread?.since).toBe(NOW);
        expect(announced.toSorted()).toEqual(["codex:c.json:the provider gave no reading", "gemini:g.json:Verify your account to continue."]);

        // A reading that lands is the only thing that clears it (asked for by someone watching, past the failure's backoff).
        google = WINDOWS;
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(recorded["gemini:g.json"]).toEqual({ groups: [...WINDOWS.groups], measuredAt: NOW + FRESH_MS });
        expect(announced.at(-1)).toBe("gemini:g.json:read");
    } finally {
        jest.useRealTimers();
    }
});

test("a rate-limit park is marked on the snapshot too, so no screen has to learn about parks to leave it out", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const { store, recorded } = memoryStore({ a: { groups: [...WINDOWS.groups], measuredAt: NOW - 60 * 60_000 } });
        const { source: claude } = source([{ key: "a", provider: "claude", answer: async () => ({ groups: [], retryAfterMs: 600_000 }) }]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger: silent });

        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(recorded["a"]?.unread).toEqual({ since: NOW, reason: "the provider is rate-limiting reads" });
    } finally {
        jest.useRealTimers();
    }
});

// An organisation refusing OAuth, then the rate limit that answer earns: the reason changed on every retry, so both
// lines were written for days.
test("an account flapping between two refusals writes each one once per outage, and its recovery once", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const lines: { reason?: string; message: string }[] = [];
        const logger = pino({ level: "info", messageKey: "message" }, { write: (line: string) => lines.push(JSON.parse(line)) });
        const { store } = memoryStore({ a: { groups: [...WINDOWS.groups], measuredAt: 0 } });
        // Ten minutes apart: a refusal, the other, the first again, the other again, a reading, the first once more.
        const refused = (failure: string): HeadroomReading => ({ groups: [], failure });
        const answers = [refused("OAuth is not allowed"), refused("rate-limited"), refused("OAuth is not allowed"), refused("rate-limited"), WINDOWS];
        const { source: claude } = source([{ key: "a", provider: "claude", answer: async () => answers.shift() ?? refused("OAuth is not allowed") }]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [claude], logger });
        for (let pass = 0; pass < 6; pass += 1) {
            jest.setSystemTime(NOW + pass * 10 * 60_000);
            // Watched, so every pass reads past the backoff and only the log's own rule is under test.
            await service.refresh({ maxAgeMs: 0, watched: true });
        }
        // The last refusal came back within the hour after the reading: the same outage, already said.
        expect(lines.map((line) => line.reason ?? line.message)).toEqual([
            "OAuth is not allowed",
            "rate-limited",
            "headroom: this account's plan limits can be read again",
        ]);
    } finally {
        jest.useRealTimers();
    }
});

test("a failing account's background reads back off, doubling, while a watched re-measure still reads it", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    const draw = jest.spyOn(Math, "random").mockReturnValue(0.5);
    try {
        const { store } = memoryStore({ a: { groups: [...WINDOWS.groups], measuredAt: 0 } });
        const readOffsets: number[] = [];
        const { source: codex } = source([
            {
                key: "a",
                provider: "codex",
                answer: async () => {
                    readOffsets.push(Date.now() - NOW);
                    return { groups: [], failure: "the read failed" };
                },
            },
        ]);
        const service = createHeadroomService({ store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [codex], logger: silent });
        // Midpoint draws on the first three rungs give waits of 90, 150 and 270 seconds.
        for (let pass = 0; pass < 20; pass += 1) {
            jest.setSystemTime(NOW + pass * 30_000);
            await service.refresh({ maxAgeMs: 0 });
        }
        const backgroundReads = [0, 90_000, 240_000, 510_000];
        expect(readOffsets).toEqual(backgroundReads);
        await service.refresh({ maxAgeMs: 0, watched: true });
        expect(readOffsets).toEqual([...backgroundReads, 570_000]);
    } finally {
        draw.mockRestore();
        jest.useRealTimers();
    }
});

// A sandbox holding no account to read wakes for none: the floor is armed by a sweep that lists one (a sign-in's own read,
// a turn's, a screen's) and let go by one that lists none.
test("the idle floor runs only while a sweep lists an account to read", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    try {
        const held: string[] = [];
        const counts = { listings: 0, reads: 0 };
        const accounts: HeadroomSource = {
            targets: async () => {
                counts.listings += 1;
                return held.map((key) => ({
                    key,
                    provider: "claude" as const,
                    read: async () => {
                        counts.reads += 1;
                        return WINDOWS;
                    },
                }));
            },
        };
        const service = createHeadroomService({ store: memoryStore().store, parks: memoryUsageParkStore(), pace: UNPACED, sources: [accounts], logger: silent });
        const stop = service.start(15 * 60_000);
        await advanceTimersByTimeAsync(60 * 60_000);
        // The boot sweep listed nothing, and nothing followed it.
        expect(counts).toEqual({ listings: 1, reads: 0 });

        held.push("a");
        await service.refresh();
        expect(counts).toEqual({ listings: 2, reads: 1 });
        await advanceTimersByTimeAsync(15 * 60_000);
        expect(counts).toEqual({ listings: 3, reads: 2 });

        // The account went: the next floor sweep lists none and lets the floor go.
        held.length = 0;
        await advanceTimersByTimeAsync(15 * 60_000);
        expect(counts).toEqual({ listings: 4, reads: 2 });
        await advanceTimersByTimeAsync(60 * 60_000);
        expect(counts).toEqual({ listings: 4, reads: 2 });
        stop();
    } finally {
        jest.useRealTimers();
    }
});
