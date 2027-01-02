/* WHAT CAME OF EACH OPERATION, over its runs: the middle one, the one in twenty that is slower than the rest, and those
   that did not do what they are for. */

export interface Run {
    readonly ms: number;
    /** What was sent to the model: the answer as it crosses the wire, and about how many tokens the model pays for it. */
    readonly bytes: number;
    readonly tokens: number;
    /** What was wrong with it, where it did not do what it is for. */
    readonly failed?: string | undefined;
}

export interface Reading {
    readonly runs: number;
    readonly failures: number;
    readonly p50: number;
    readonly p95: number;
    readonly bytes: number;
    readonly tokens: number;
    /** The first of what went wrong. */
    readonly why?: string | undefined;
}

/** The value `share` of them are no larger than, by the nearest rank; 0 of none. */
export const percentile = (values: readonly number[], share: number): number => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0;
};

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** Times are of the runs that worked: one that failed at once would make the operation look quick. */
export const readingOf = (runs: readonly Run[]): Reading => {
    const worked = runs.filter(({ failed }) => failed === undefined);
    const of = (pick: (run: Run) => number, share: number): number => percentile(worked.map(pick), share);
    return {
        runs: runs.length,
        failures: runs.length - worked.length,
        p50: tenth(of(({ ms }) => ms, 0.5)),
        p95: tenth(of(({ ms }) => ms, 0.95)),
        bytes: Math.round(of(({ bytes }) => bytes, 0.5)),
        tokens: Math.round(of(({ tokens }) => tokens, 0.5)),
        why: runs.find(({ failed }) => failed !== undefined)?.failed,
    };
};

const width = (rows: readonly (readonly string[])[], column: number): number => Math.max(...rows.map((row) => row[column]?.length ?? 0));

/** The readings as a table, beside those of an earlier run where there is one. */
export const tableOf = (now: Readonly<Record<string, Reading>>, before: Readonly<Record<string, Reading>> | undefined): string => {
    const head = ["operation", ...(before === undefined ? [] : ["p50 before", "p95 before"]), "p50 ms", "p95 ms", "runs", "failed", "KB", "tokens"];
    const rows = Object.entries(now).map(([name, { p50, p95, runs, failures, bytes, tokens, why }]) => {
        const earlier = before?.[name];
        const then = before === undefined ? [] : earlier === undefined ? ["-", "-"] : [String(earlier.p50), String(earlier.p95)];
        return [name, ...then, String(p50), String(p95), String(runs), String(failures), (bytes / 1024).toFixed(0), String(tokens), ...(why === undefined ? [] : [why])];
    });
    const all = [head, ...rows];
    return all.map((row) => row.map((cell, at) => (at === 0 ? cell.padEnd(width(all, 0)) : at < head.length ? cell.padStart(width(all, at)) : cell)).join("  ")).join("\n");
};
