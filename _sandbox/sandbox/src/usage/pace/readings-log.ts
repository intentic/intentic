import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openLedger } from "../../store/open-document.js";
import { opt } from "../../opt.js";
import { resetOnlyRestated } from "../drift/continuity.js";

/* EVERY READING OF AN ACCOUNT'S WINDOWS, AS A HISTORY, at <historyRoot>/usage-readings.jsonl. The snapshot store
   (account-usage.json) keeps each account's latest reading and nothing before it, and the log keeps only an account's
   change of state ("ready → spent"), so how fast a window moved under a fan-out could be read off nothing afterwards
   (2026-10-20). spend-pace.ts picks each window's pace up from it after a restart. One line per reading that moved
   something: a window's figure or its reset. A reading that only repeats the last one says nothing a rate could use, and
   neither does an unspent window whose reset stays one length ahead of every read: two dozen idle Gemini accounts wrote
   95% of the log that way, and it held four days (2026-12-24). Pruned to its newest lines past a few megabytes: it is
   weeks of history for reading back, not a ledger. */

const WindowLineSchema = z.object({
    // Window id (`plan:5h`, `3p:7d`), or a pre-group pool key on earlier lines.
    kind: z.string(),
    utilization: z.number(),
    resetsAt: z.number().optional(),
});

export const ReadingLineSchema = z.object({
    // Epoch ms the reading was taken.
    at: z.number(),
    provider: z.string(),
    // The reading's key: a Claude account id, or `${provider}:${authFile}` for a routed one.
    account: z.string(),
    windows: z.array(WindowLineSchema),
});
export type ReadingLine = z.infer<typeof ReadingLineSchema>;

export const readingsLogDocument = defineDocument({
    root: "history",
    path: "usage-readings.jsonl",
    // The history behind account-usage.json's latest readings, which carries: travels with it.
    portability: "carry",
    schema: ReadingLineSchema,
    granularity: "entries",
    boot: false,
});

// Past MAX_BYTES the log is cut to its newest KEEP_BYTES of whole lines, a megabyte under the cap, so one cut is paid
// per megabyte of new readings. (2026-11-24) It was cut to its newest 20,000 lines, which at about 255 bytes a line is
// 5.1 MB, still over the cap: every reading after that rewrote the whole file, 14-20 times a minute on rog, 98% of the
// daemon's own file writes.
const MAX_BYTES = 4_000_000;
const KEEP_BYTES = 3_000_000;

export interface ReadingsLog {
    // Appends the reading where it moved something since the account's last line; answers whether it wrote one.
    readonly append: (provider: string, account: string, usage: AccountUsage) => Promise<boolean>;
    // Every line kept, oldest first.
    readonly read: () => Promise<ReadingLine[]>;
}

const lineOf = (provider: string, account: string, usage: AccountUsage): ReadingLine => ({
    at: usage.measuredAt,
    provider,
    account,
    windows: windowsOf(usage).map((window) => ({ kind: window.id, utilization: window.utilization, ...opt("resetsAt", window.resetsAt) })),
});

// Whether a line says only what the account's last one did, at a later time.
const repeats = (last: ReadingLine, line: ReadingLine): boolean =>
    last.windows.length === line.windows.length &&
    line.windows.every((window, index) => {
        const was = last.windows[index];
        return (
            was !== undefined &&
            was.kind === window.kind &&
            was.utilization === window.utilization &&
            resetOnlyRestated(was, window, (line.at - last.at) / 1000)
        );
    });

export const fileReadingsLog = (path: string): ReadingsLog => {
    const ledger = openLedger(readingsLogDocument, path, { cap: { overBytes: MAX_BYTES, keepBytes: KEEP_BYTES } });
    // Each account's last line, as this process wrote it; a restart writes each account's first reading again.
    const lines = new Map<string, ReadingLine>();
    return {
        append: async (provider, account, usage) => {
            if (windowsOf(usage).length === 0) {
                return false;
            }
            const line = lineOf(provider, account, usage);
            const last = lines.get(account);
            if (last !== undefined && repeats(last, line)) {
                return false;
            }
            lines.set(account, line);
            await ledger.append(line);
            return true;
        },
        read: async () => ledger.read(),
    };
};
