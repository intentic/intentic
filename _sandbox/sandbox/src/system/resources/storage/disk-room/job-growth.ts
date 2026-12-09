import { join } from "node:path";
import { z } from "zod";
import { defineDocument } from "../../../../store/evolution/documents.js";
import { openDocument } from "../../../../store/open-document.js";

/* WHAT EACH KIND OF JOB GREW THIS DISK BY, the last few times (2026-12-08). A runner admits a job only where what it is
   expected to grow fits the room its host leaves (disk-room.ts), so it needs that figure before the job writes a byte.
   The parent's guess is the size of one tree it was told of; the runner sees every job end and measures what it left:
   - `tree`: a new offload tree of the repo, checkout and build outputs together, measured after its run
     (runners/offload/offload-trees.ts);
   - `tree-run`: what one run grew a tree the repo already had (its size after the run less its size before);
   - `checkout`: what a delegated conversation's checkout of the repo holds after a turn on this runner, its builds'
     outputs included (runners/runner-service.ts), which is what a new checkout of it grows to.
   A job is expected to grow by a high percentile of the recent ones of its kind and repo, so one cheap run does not hide a
   heavy one; a repo never seen here falls back to the caller's cautious default. Kept on /history, a few figures per
   repo and kind, the repos used longest ago going first. */

export const GROWTH_KINDS = ["tree", "tree-run", "checkout"] as const;
export type GrowthKind = (typeof GROWTH_KINDS)[number];

// The recent observations a figure is read from, and the share of them it covers.
const KEPT = 12;
const PERCENTILE = 0.9;
const MAX_ENTRIES = 200;

const EntrySchema = z.object({
    kind: z.enum(GROWTH_KINDS),
    repo: z.string(),
    // Bytes, oldest first.
    sizes: z.array(z.number().int().nonnegative()),
    lastAt: z.number(),
});
const FileSchema = z.object({ entries: z.array(EntrySchema).default([]) });
type Entry = z.infer<typeof EntrySchema>;

export const jobGrowthDocument = defineDocument({
    root: "history",
    path: "runner-growth.json",
    // What jobs grew on this machine's disk; another machine learns its own in a few runs.
    portability: "derived",
    schema: FileSchema,
});

/** The value at or above `share` of `values` by nearest rank; undefined for none. Pure. */
export const percentile = (values: readonly number[], share: number = PERCENTILE): number | undefined => {
    if (values.length === 0) {
        return undefined;
    }
    const sorted = values.toSorted((left, right) => left - right);
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))];
};

export interface GrowthBook {
    /** What a job of this kind on this repo is expected to grow, from its recent runs here; undefined for one never seen. */
    readonly expected: (kind: GrowthKind, repo: string) => Promise<number | undefined>;
    /** Keeps what one job grew. */
    readonly record: (kind: GrowthKind, repo: string, bytes: number) => Promise<void>;
}

/** Folds one observation into the entries. Pure. */
export const withObservation = (entries: readonly Entry[], kind: GrowthKind, repo: string, bytes: number, at: number): Entry[] => {
    const previous = entries.find((entry) => entry.kind === kind && entry.repo === repo);
    const next: Entry = { kind, repo, sizes: [...(previous?.sizes ?? []), Math.max(0, Math.round(bytes))].slice(-KEPT), lastAt: at };
    return [next, ...entries.filter((entry) => entry !== previous)].toSorted((left, right) => right.lastAt - left.lastAt).slice(0, MAX_ENTRIES);
};

export const fileGrowthBook = (historyRoot: string, now: () => number = Date.now): GrowthBook => {
    // An unreadable book relearns in a few runs; the document layer keeps the old file before replacing it.
    const file = openDocument(jobGrowthDocument, join(historyRoot, jobGrowthDocument.path), { fallback: () => ({ entries: [] }) });
    return {
        expected: async (kind, repo) => percentile((await file.read()).entries.find((entry) => entry.kind === kind && entry.repo === repo)?.sizes ?? []),
        record: async (kind, repo, bytes) => {
            await file.update((current) => ({ entries: withObservation(current.entries, kind, repo, bytes, now()) }));
        },
    };
};

// One book per history volume, shared by everything that sizes or measures a job on it.
const books = new Map<string, GrowthBook>();
export const growthBookAt = (historyRoot: string): GrowthBook => {
    let book = books.get(historyRoot);
    if (book === undefined) {
        book = fileGrowthBook(historyRoot);
        books.set(historyRoot, book);
    }
    return book;
};
