import { type DiskPressure, type SandboxMetrics, DiskPressureSchema, SandboxMetricsSchema } from "./metrics.js";

// A payload with every field a daemon always sends and none of the optional ones.
const baseMetrics = {
    at: 1_000_000,
    sandbox: {
        cores: 2,
        memoryBytes: 7 * 2 ** 30,
        memoryLimitBytes: 16 * 2 ** 30,
        memoryRoom: { reservedBytes: 0, personNeedBytes: 2 ** 30, stallPercent: 0, stallLimitPercent: 20 },
        loadAverage: [1.5, 1.25, 1],
        processes: 3,
    },
    daemon: { rssBytes: 300 * 2 ** 20, heapUsedBytes: 120 * 2 ** 20 },
    sessions: { "conv-a": { processes: 2, rssBytes: 400 * 2 ** 20 } },
    roles: {
        agentRuntime: { processes: 1, rssBytes: 300 * 2 ** 20 },
        terminal: { processes: 1, rssBytes: 100 * 2 ** 20 },
    },
    unattributed: {
        daemon: { processes: 1, rssBytes: 300 * 2 ** 20 },
        shared: { processes: 0, rssBytes: 0 },
        unstamped: { processes: 0, rssBytes: 0, programs: [] },
    },
    processTotal: { processes: 3, rssBytes: 700 * 2 ** 20 },
} satisfies SandboxMetrics;

test("disk-pressure readings keep old payloads valid and carry an optional host drive limit", () => {
    const reading: DiskPressure = { level: "critical", freeBytes: 18_500_000_000, totalBytes: 394_500_000_000, measuredAt: 1, using: [] };
    expect(DiskPressureSchema.parse(reading)).toEqual(reading);
    expect(
        DiskPressureSchema.parse({ ...reading, limitedBy: { drive: "C:\\", driveFreeBytes: 18_500_000_000 } }).limitedBy,
    ).toEqual({ drive: "C:\\", driveFreeBytes: 18_500_000_000 });
});

describe("the metrics memory accounting contract", () => {
    test("a payload parses unchanged without the optional breakdown or its categories", () => {
        const parsed = SandboxMetricsSchema.parse(baseMetrics);
        expect(parsed).toEqual(baseMetrics);
        expect(Object.hasOwn(parsed.sandbox, "memoryBreakdown")).toBe(false);
    });

    test("a partial new breakdown preserves zero and leaves unmeasured categories absent", () => {
        const payload = {
            ...baseMetrics,
            sandbox: {
                ...baseMetrics.sandbox,
                memoryBreakdown: { anonymousBytes: 0, inactiveFileCacheBytes: 3 * 2 ** 30 },
            },
        };
        expect(SandboxMetricsSchema.parse(payload)).toEqual(payload);
    });

    test("each category is independently optional, with no zero defaults for the others", () => {
        for (const memoryBreakdown of [
            {},
            { anonymousBytes: 0 },
            { sharedMemoryBytes: 0 },
            { countedFileCacheBytes: 0 },
            { kernelBytes: 0 },
            { inactiveFileCacheBytes: 0 },
        ]) {
            const payload = { ...baseMetrics, sandbox: { ...baseMetrics.sandbox, memoryBreakdown } };
            expect(SandboxMetricsSchema.parse(payload)).toEqual(payload);
        }
    });

    test("measured resident categories remain separate from a headline that also counts full swap", () => {
        const payload = {
            ...baseMetrics,
            sandbox: {
                ...baseMetrics.sandbox,
                memoryBytes: 16.5 * 2 ** 30,
                swapBytes: 9.5 * 2 ** 30,
                swapLimitBytes: 10 * 2 ** 30,
                swapFull: true,
                memoryBreakdown: {
                    anonymousBytes: 5 * 2 ** 30,
                    countedFileCacheBytes: 2 ** 30,
                    kernelBytes: 2 ** 30,
                    inactiveFileCacheBytes: 3 * 2 ** 30,
                },
            },
        };
        expect(SandboxMetricsSchema.parse(payload)).toEqual(payload);
    });

    test("present categories must be byte numbers, not numeric strings or non-finite values", () => {
        for (const field of ["anonymousBytes", "sharedMemoryBytes", "countedFileCacheBytes", "kernelBytes", "inactiveFileCacheBytes"]) {
            for (const invalid of ["0", null, Number.NaN, Number.POSITIVE_INFINITY]) {
                const payload = { ...baseMetrics, sandbox: { ...baseMetrics.sandbox, memoryBreakdown: { [field]: invalid } } };
                expect(SandboxMetricsSchema.safeParse(payload).success).toBe(false);
            }
        }
    });
});
