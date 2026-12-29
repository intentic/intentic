import type { IntenticOsPartUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import type { OsUsageReport } from "@intentic/sandbox-contract/schemas/os-usage-report";

// A PC's figures as its agent hands them over, for the suites here. Not part of the build.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** An evening, on the hour. */
export const EVENING = Date.parse("2026-12-27T20:00:00Z");

const GB = 1024 ** 3;

/** What a step has beside its time; the rest is a quiet laptop on mains. */
interface Used {
    readonly parts?: readonly IntenticOsPartUsage[];
    readonly machine?: Partial<IntenticOsUsageStep["machine"]>;
    readonly seconds?: number;
    readonly asleepSeconds?: number;
}

export const step = (at: number, { parts = [], machine = {}, seconds, asleepSeconds = 0 }: Used = {}, length = 5 * MINUTE): IntenticOsUsageStep => ({
    at,
    until: at + length,
    seconds: seconds ?? length / 1000 - asleepSeconds,
    asleepSeconds,
    machine: {
        processors: 10,
        cpuMs: parts.reduce((total, part) => total + part.cpuMs, 0),
        memory: 8 * GB,
        memoryTotal: 16 * GB,
        read: 0,
        written: 0,
        received: 0,
        sent: 0,
        waited: { cpuMs: 0, memoryMs: 0, diskMs: 0 },
        wakes: 30_000,
        cards: [],
        ...machine,
    },
    parts: [...parts],
});

/** `count` steps of five minutes from `at` on, all alike. */
export const steps = (at: number, count: number, used?: Used): IntenticOsUsageStep[] =>
    Array.from({ length: count }, (_, index) => step(at + index * 5 * MINUTE, used));

export const report = (all: readonly IntenticOsUsageStep[], more: Partial<Omit<OsUsageReport, "telemetry" | "steps">> = {}): OsUsageReport => ({
    telemetry: "send",
    version: "2026.12.28.1449",
    now: all.at(-1)?.until ?? 0,
    steps: [...all],
    programs: [],
    captures: [],
    ...more,
});
