import { open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mapPool, serialLock } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import {
    type IntenticOsProgramUsage,
    IntenticOsCaptureNoteSchema,
    IntenticOsProgramUsageSchema,
    IntenticOsStoresSchema,
    IntenticOsUsageStepSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import type { OsUsageReport, OsUsageTaken } from "@intentic/sandbox-contract/schemas/os-usage-report";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { z } from "zod";
import { opt } from "../../opt.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openLedger } from "../../store/open-document.js";
import { hourly, mergePrograms } from "./usage-merge.js";

/* WHAT USED EACH PC, KEPT HERE (2026-12-28), so an agent can ask about last night while the PC is off. A PC on Intentic OS
   whose own setting is `send` hands its figures over (usage.routes.ts); they are kept on the history volume as
   `os-usage/<card>/<UTC day>.jsonl`, one report a line, in the file of the day its first step began. Steps stay as they
   came, 5 minutes each, for a week, then by the hour, and a day is dropped after 90 days. With 30 parts that is about 3 MB
   a day at first and 0.3 MB once shortened, so some 45 MB for a PC that is always on. */

const UsageEntrySchema = z.object({
    at: z.number().int(),
    until: z.number().int(),
    // The system's version when it answered. A step from before an update names its own.
    version: z.string(),
    steps: z.array(IntenticOsUsageStepSchema),
    programs: z.array(IntenticOsProgramUsageSchema),
    captures: z.array(IntenticOsCaptureNoteSchema),
    stores: IntenticOsStoresSchema.optional(),
});
export type UsageEntry = z.infer<typeof UsageEntrySchema>;

export const osUsageDocument = defineDocument({
    root: "history",
    path: "os-usage/<card>/<day>.jsonl",
    // Left behind with the link it came over: a PC links to the target anew, and hands over what its system still has.
    portability: "identity",
    // Many per PC, found by its card; the boot step does not look for them.
    boot: false,
    granularity: "entries",
    schema: UsageEntrySchema,
});

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
export const USAGE_KEPT_MS = 90 * DAY_MS;
const FULL_MS = 7 * DAY_MS;
// The most a day's file holds, several times what a busy PC writes, so nothing a PC sends can fill the volume.
const DAY_CAP = { overBytes: 12_000_000, keepBytes: 9_000_000 };
// A PC whose clock is this far ahead would shut out its own right figures until that moment came.
const AHEAD_MS = 10 * 60_000;
const PROGRAMS_KEPT = 25;
const PARTS_KEPT = 200;
const CAPTURES_KEPT = 20;

// A card's id as the contract holds it (schemas/internal.ts entryId), which never names a path outside.
const CARD = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

// The names a system gives its parts and programs, on one line and short whatever arrives.
const label = (text: string): string =>
    text
        .replace(/[^\p{L}\p{N} _./:+()-]/gu, " ")
        .trim()
        .slice(0, 80);

const entryOf = (report: OsUsageReport): UsageEntry | undefined => {
    const [first] = report.steps;
    const last = report.steps.at(-1);
    if (first === undefined || last === undefined) {
        return undefined;
    }
    return {
        at: first.at,
        until: last.until,
        version: label(report.version),
        steps: report.steps.map((step) => ({
            ...step,
            ...opt("version", step.version === undefined ? undefined : label(step.version)),
            machine: { ...step.machine, cards: step.machine.cards.map((card) => ({ ...card, card: label(card.card) })) },
            parts: step.parts.slice(0, PARTS_KEPT).map((part) => ({ ...part, part: label(part.part) })),
        })),
        programs: report.programs.slice(0, PROGRAMS_KEPT).map((usage) => ({ ...usage, part: label(usage.part), program: label(usage.program) })),
        captures: report.captures
            .slice(0, CAPTURES_KEPT)
            .map((capture) => ({ ...capture, ...opt("part", capture.part === undefined ? undefined : label(capture.part)) })),
        ...opt("stores", report.stores),
    };
};

// A day's reports by the hour they began in, each version apart: what an old day is shortened to.
const shortened = (entries: readonly UsageEntry[]): UsageEntry[] =>
    [...Map.groupBy(entries, (entry) => `${Math.floor(entry.at / HOUR_MS)} ${entry.version}`).values()].flatMap((same) => {
        const [first] = same;
        const last = same.at(-1);
        return first === undefined || last === undefined
            ? []
            : [
                  {
                      at: first.at,
                      until: last.until,
                      version: first.version,
                      steps: hourly(same.flatMap((entry) => entry.steps)),
                      programs: programsOf(same).slice(0, PROGRAMS_KEPT),
                      captures: same.flatMap((entry) => entry.captures).slice(0, CAPTURES_KEPT),
                      ...opt("stores", last.stores),
                  },
              ];
    });

const secondsOf = (entry: UsageEntry): number => entry.steps.reduce((total, step) => total + step.seconds, 0);

/** The programs of these reports; of one that reaches outside `within`, as much as lies inside it. */
export const programsOf = (entries: readonly UsageEntry[], within?: { readonly since: number; readonly until: number }): IntenticOsProgramUsage[] =>
    mergePrograms(
        entries.map((entry) => {
            const inside =
                within === undefined
                    ? 1
                    : (Math.min(entry.until, within.until) - Math.max(entry.at, within.since)) / Math.max(1, entry.until - entry.at);
            return { programs: entry.programs, seconds: secondsOf(entry), share: Math.min(1, Math.max(0, inside)) };
        }),
    );

/** The answer to a report, or why it is none: its clock is wrong, which the next report does not mend. */
export type UsageTaken = OsUsageTaken | { readonly refused: string };

export interface UsageStore {
    /** The end of the last step kept of this PC. */
    readonly heldUntil: (card: string) => Promise<number | undefined>;
    /** Keeps a report that starts where the kept ones end or later; one that would count a time twice is not taken. */
    readonly take: (card: string, report: OsUsageReport) => Promise<UsageTaken>;
    /** The reports that reach into this time, oldest first. */
    readonly read: (card: string, since: number, until: number) => Promise<UsageEntry[]>;
    /** From when until when there are figures of this PC. */
    readonly span: (card: string) => Promise<{ readonly since: number; readonly until: number } | undefined>;
    /** Shortens the days that are a week old and drops those past 90 days. */
    readonly sweep: () => Promise<void>;
    readonly rekey: (from: string, to: string) => Promise<void>;
    readonly forget: (card: string) => Promise<void>;
}

const EDGE_CHUNK_BYTES = 64 * 1024;
const READ_DAYS_CONCURRENCY = 8;

const parseUsageLine = (line: string): UsageEntry | undefined => {
    if (line === "") {
        return undefined;
    }
    try {
        const parsed = UsageEntrySchema.safeParse(JSON.parse(line));
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
};

// Reads only the first or last line chunk of a day's JSONL file so heldUntil() and span() don't parse multi-MB files.
// Falls back to undefined ("could not resolve from chunk") when a single line exceeds EDGE_CHUNK_BYTES.
const readEdgeFast = async (path: string, at: 0 | -1): Promise<{ readonly found: boolean; readonly entry: UsageEntry | undefined }> => {
    const handle = await open(path, "r").catch(undefinedIfMissing);
    if (handle === undefined) {
        return { found: true, entry: undefined };
    }
    try {
        const { size } = await handle.stat();
        if (size === 0) {
            return { found: true, entry: undefined };
        }
        const length = Math.min(size, EDGE_CHUNK_BYTES);
        const start = at === 0 ? 0 : size - length;
        const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(length), 0, length, start);
        const text = buffer.subarray(0, bytesRead).toString("utf8");
        const whole = length === size;
        if (at === 0) {
            const cut = whole ? text.length : text.lastIndexOf("\n");
            if (cut <= 0) {
                return { found: false, entry: undefined };
            }
            for (const line of text.slice(0, cut).split("\n")) {
                const entry = parseUsageLine(line);
                if (entry !== undefined) {
                    return { found: true, entry };
                }
            }
            return { found: whole, entry: undefined };
        }
        const firstNl = whole ? -1 : text.indexOf("\n");
        if (!whole && firstNl === -1) {
            return { found: false, entry: undefined };
        }
        const lines = text.slice(firstNl + 1).split("\n");
        for (let index = lines.length - 1; index >= 0; index -= 1) {
            const entry = parseUsageLine(lines[index] ?? "");
            if (entry !== undefined) {
                return { found: true, entry };
            }
        }
        return { found: whole, entry: undefined };
    } finally {
        await handle.close();
    }
};

export const fileUsageStore = (historyRoot: string, now: () => number = Date.now): UsageStore => {
    const root = join(historyRoot, "os-usage");
    // One write at a time over all PCs: a report is judged by what is kept, so two at once could both be taken.
    const serial = serialLock();
    // Cached per-card {since, until} (or null when empty), kept in step with take/sweep/rekey/forget.
    const spans = new Map<string, { readonly since: number; readonly until: number } | null>();
    const dirOf = (card: string): string => {
        if (!CARD.test(card)) {
            throw new Error(`"${card}" is not a computer's card`);
        }
        return join(root, card);
    };
    const dayPath = (card: string, day: string): string => join(dirOf(card), `${day}.jsonl`);
    const ledger = (card: string, day: string) => openLedger(osUsageDocument, dayPath(card, day), { cap: DAY_CAP });
    const daysOf = async (card: string): Promise<string[]> =>
        ((await readdir(dirOf(card)).catch(undefinedIfMissing)) ?? []).flatMap((name) => DAY_FILE.exec(name)?.[1] ?? []).toSorted();
    // The oldest or newest day with a report this build can read; the reports of a day are in the order of their time.
    const edge = async (card: string, days: readonly string[], at: 0 | -1): Promise<UsageEntry | undefined> => {
        for (const day of at === 0 ? days : days.toReversed()) {
            // one day at a time, since the first one read nearly always answers
            const fast = await readEdgeFast(dayPath(card, day), at);
            if (fast.found) {
                if (fast.entry !== undefined) {
                    return fast.entry;
                }
                continue;
            }
            const entry = (await ledger(card, day).read()).at(at);
            if (entry !== undefined) {
                return entry;
            }
        }
        return undefined;
    };
    const spanOf = async (card: string): Promise<{ readonly since: number; readonly until: number } | undefined> => {
        const cached = spans.get(card);
        if (cached !== undefined) {
            return cached ?? undefined;
        }
        const days = await daysOf(card);
        if (days.length === 0) {
            spans.set(card, null);
            return undefined;
        }
        const [first, last] = await Promise.all([edge(card, days, 0), edge(card, days, -1)]);
        const computed = first === undefined || last === undefined ? null : { since: first.at, until: last.until };
        spans.set(card, computed);
        return computed ?? undefined;
    };
    const heldUntil = async (card: string): Promise<number | undefined> => (await spanOf(card))?.until;
    const forget = (card: string): Promise<void> => {
        spans.delete(card);
        return rm(dirOf(card), { recursive: true, force: true });
    };

    // A day that is short already comes out as it was, and is not read or written a second time.
    const shortenDay = async (card: string, day: string): Promise<boolean> => {
        const file = ledger(card, day);
        const before = await file.read();
        const next = shortened(before);
        if (isDeepStrictEqual(before, next)) {
            return false;
        }
        // No two reports begin at one moment, so where each began says which line it is.
        const read = new Set(before.map((entry) => entry.at));
        const after = new Map(next.map((entry) => [entry.at, entry]));
        return (await file.rewrite((entry) => (read.has(entry.at) ? after.get(entry.at) : entry))) > 0;
    };

    const sweepCard = async (card: string): Promise<void> => {
        let changed = false;
        for (const day of await daysOf(card)) {
            const ended = Date.parse(`${day}T00:00:00Z`) + DAY_MS;
            // one file at a time: a sweep is in no hurry
            if (ended < now() - USAGE_KEPT_MS) {
                await rm(dayPath(card, day), { force: true });
                changed = true;
            } else if (ended < now() - FULL_MS) {
                if (await shortenDay(card, day)) {
                    changed = true;
                }
            }
        }
        if (changed) {
            spans.delete(card);
        }
    };

    return {
        heldUntil,
        take: (card, report) =>
            serial(async () => {
                const entry = entryOf(report);
                const known = await spanOf(card);
                const until = known?.until;
                if (entry === undefined) {
                    return { taken: true, ...opt("until", until) };
                }
                if (entry.until > now() + AHEAD_MS || entry.at < now() - USAGE_KEPT_MS) {
                    return {
                        refused: `the figures are of ${new Date(entry.at).toISOString()} to ${new Date(entry.until).toISOString()}, and it is ${new Date(now()).toISOString()} here`,
                    };
                }
                if (until !== undefined && entry.at < until) {
                    return { taken: false, until };
                }
                const { pruned } = await ledger(card, utcDayOf(entry.at)).append(entry);
                if (pruned) {
                    spans.delete(card);
                } else {
                    spans.set(card, { since: known === undefined ? entry.at : Math.min(known.since, entry.at), until: entry.until });
                }
                return { taken: true, until: entry.until };
            }),
        read: async (card, since, until) => {
            // A report is in the file of the day it began, and one that catches up covers up to 10 hours.
            const from = utcDayOf(since - DAY_MS);
            const to = utcDayOf(until);
            const days = (await daysOf(card)).filter((day) => day >= from && day <= to);
            const byDay = Array.from<readonly UsageEntry[]>({ length: days.length });
            await mapPool(
                days.map((day, index) => ({ day, index })),
                READ_DAYS_CONCURRENCY,
                async ({ day, index }) => {
                    byDay[index] = await ledger(card, day).read();
                },
            );
            const entries: UsageEntry[] = [];
            for (const dayEntries of byDay) {
                for (const entry of dayEntries) {
                    if (entry.until > since && entry.at < until) {
                        entries.push(entry);
                    }
                }
            }
            return entries;
        },
        span: spanOf,
        sweep: () =>
            serial(async () => {
                for (const card of (await readdir(root).catch(undefinedIfMissing)) ?? []) {
                    if (CARD.test(card)) {
                        await sweepCard(card);
                    }
                }
            }),
        rekey: (from, to) =>
            serial(async () => {
                // Asked again after a rename that failed later on, there is nothing under the old name and all of it under the new.
                if (from !== to && (await daysOf(from)).length > 0) {
                    await forget(to);
                    await rename(dirOf(from), dirOf(to));
                    spans.delete(from);
                    spans.delete(to);
                }
            }),
        forget: (card) => serial(() => forget(card)),
    };
};
