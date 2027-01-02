import type { Try } from "./scenarios.js";

/** What many tries of one thing came to. */
export interface Result {
    readonly runs: number;
    readonly failures: number;
    readonly p50?: number;
    readonly p95?: number;
    readonly max?: number;
    /** What the first misses were, to look into. */
    readonly misses?: readonly string[];
    /** Why it was not tried: this desktop, or this version of the code, does not do it. */
    readonly notOffered?: string;
}

/** Everything one run measured, and where. */
export interface Report {
    readonly label: string;
    readonly where: Readonly<Record<string, string>>;
    readonly results: Readonly<Record<string, Result>>;
}

const KEPT_MISSES = 3;
const hundredths = (ms: number): number => Math.round(ms * 100) / 100;

// Nearest rank: a time some try really took, never one between two.
const rank = (sorted: readonly number[], share: number): number => hundredths(sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!);

export const summarize = (tries: readonly Try[]): Result => {
    const times = tries.filter((one) => typeof one === "number").toSorted((a, b) => a - b);
    const misses = tries.filter((one) => typeof one !== "number").map(({ missed }) => missed);
    return {
        runs: tries.length,
        failures: misses.length,
        ...(times.length === 0 ? {} : { p50: rank(times, 0.5), p95: rank(times, 0.95), max: rank(times, 1) }),
        ...(misses.length === 0 ? {} : { misses: misses.slice(0, KEPT_MISSES) }),
    };
};

const shown = (result: Result | undefined): string[] => {
    if (result === undefined) {
        return ["", "", "", ""];
    }
    if (result.notOffered !== undefined) {
        return ["not offered", "", "", ""];
    }
    return [result.p50?.toFixed(2) ?? "–", result.p95?.toFixed(2) ?? "–", String(result.runs), String(result.failures)];
};

/** The report as a Markdown table, beside an earlier one of the same machine when there is one. Times are milliseconds. */
export const table = (report: Report, before: Report | undefined, abouts: Readonly<Record<string, string>>): string => {
    const columns = ["p50 ms", "p95 ms", "runs", "failures"];
    const head =
        before === undefined
            ? columns
            : [...columns.map((column) => `${column}, ${before.label}`), ...columns.map((column) => `${column}, ${report.label}`)];
    const names = [...new Set([...Object.keys(before?.results ?? {}), ...Object.keys(report.results)])];
    const rows = names.map((name) => [
        name,
        ...(before === undefined ? [] : shown(before.results[name])),
        ...shown(report.results[name]),
        abouts[name] ?? "",
    ]);
    return [["Operation", ...head, "Done when"], ["---", ...head.map(() => "---:"), "---"], ...rows]
        .map((row) => `| ${row.join(" | ")} |`)
        .join("\n");
};
