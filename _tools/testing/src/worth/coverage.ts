import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { type Bench, runTrial } from "./trial.ts";

// WHICH TEST RUNS WHICH LINE, one test file at a time, and what each does unbroken. A line no test runs is a fault no
// test can notice, and a test that never runs a line is not asked about it, which is what makes the whole thing payable.

/** A file's lines a test ran, as `from` and `to` pairs, both included. A pair covers the lines between two reported ones. */
type Spans = readonly number[];

export interface Mapped {
    /** The test file, from its package's directory. */
    readonly file: string;
    /** What the test and everything it loads were when this was read. */
    readonly key: string;
    readonly ms: number;
    readonly slowestMs: number;
    readonly peakBytes: number;
    /** The cases that pass unbroken and sealed off, with their milliseconds: the only ones whose failure says anything. */
    readonly cases: Readonly<Record<string, number>>;
    /** The cases that fail here unbroken: they need something a sealed run has not got. */
    readonly unfit: readonly string[];
    /** By path from the repository's top. */
    readonly lines: Readonly<Record<string, Spans>>;
}

// Longer than any file a package keeps; past it the file is left out by name.
const LONGEST_MS = 120_000;
const LAST = Number.MAX_SAFE_INTEGER;

/** An lcov report as spans per file, for the files `placed` gives a path to. */
export const spansOf = (lcov: string, placed: (reported: string) => string | undefined): Record<string, Spans> => {
    const files: Record<string, number[]> = {};
    let spans: number[] | undefined;
    let whole = false;
    for (const line of lcov.split("\n")) {
        if (line.startsWith("SF:")) {
            const path = placed(line.slice(3));
            spans = undefined;
            if (path !== undefined) {
                spans = [];
                files[path] = spans;
                // Its lines are the compiled component's, not the file's: having loaded it is all there is to know.
                whole = path.endsWith(".vue");
                if (whole) {
                    spans.push(1, LAST);
                }
            }
        } else if (spans !== undefined && !whole && line.startsWith("DA:")) {
            const [at = 0, times = 0] = line.slice(3).split(",").map(Number);
            const open = spans.length % 2 === 1;
            if (times > 0 && !open) {
                spans.push(at);
            } else if (times === 0 && open) {
                spans.push(at - 1);
            }
        } else if (line === "end_of_record" && spans !== undefined) {
            if (spans.length % 2 === 1) {
                spans.push(LAST);
            }
            spans = undefined;
        }
    }
    return Object.fromEntries(Object.entries(files).filter(([, found]) => found.length > 0));
};

export const covers = (mapped: Mapped, path: string, line: number): boolean => {
    const spans = mapped.lines[path] ?? [];
    return spans.some((from, index) => index % 2 === 0 && from <= line && line <= (spans[index + 1] ?? LAST));
};

export const digest = (parts: readonly string[]): string => createHash("sha1").update(parts.join("\0")).digest("hex");

const readMapped = (path: string): Mapped | undefined => {
    try {
        return JSON.parse(readFileSync(path, "utf8")) as Mapped;
    } catch {
        // never read, or written by a run that was stopped
        return undefined;
    }
};

export const save = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    const partial = `${path}.${String(process.pid)}.partial`;
    writeFileSync(partial, text);
    renameSync(partial, path);
};

/** `file`'s map, from `store` where nothing it loads has changed since. `key` says what it loads. */
export const mapTest = async (bench: Bench, options: { file: string; key: string; top: string; store: string }): Promise<Mapped> => {
    const { file, key, top, store } = options;
    const kept = join(store, `${key}.json`);
    const known = readMapped(kept);
    if (known !== undefined) {
        return known;
    }
    const outcome = await runTrial(bench, { files: [file], coverage: true, usualMs: LONGEST_MS / 4, slowestMs: 10_000, peakBytes: 0 });
    const good = outcome.cases.filter(({ failed, skipped }) => !failed && !skipped);
    const bad = new Set(outcome.cases.filter(({ failed }) => failed).map(({ name }) => name));
    const mapped: Mapped = {
        file,
        key,
        ms: outcome.ms,
        peakBytes: outcome.peakBytes,
        slowestMs: Math.max(0, ...good.map(({ seconds }) => seconds * 1000)),
        cases: Object.fromEntries(good.filter(({ name }) => !bad.has(name)).map(({ name, seconds }) => [name, Math.round(seconds * 100_000) / 100])),
        unfit: outcome.cases.length === 0 ? [outcome.stopped ? "(the whole file: it never ended)" : "(the whole file: it did not load)"] : [...bad],
        lines: spansOf(outcome.lcov, (reported) => {
            const path = relative(top, join(bench.cwd, reported));
            return path.startsWith("..") || path.includes("node_modules/") ? undefined : path;
        }),
    };
    save(kept, JSON.stringify(mapped));
    return mapped;
};
