import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { PhoneRulesFactsSchema, type PhoneSignalRow, PhoneSignalRowSchema } from "@intentic/sandbox-contract/schemas/phone-rules";
import { z } from "zod";
import { opt } from "../../opt.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument, openLedger } from "../../store/open-document.js";

// What each phone reported (docs/architecture/phone-rules.md), on the history volume: `phone-signals/<card>/signals.jsonl`,
// one signal a line as it arrived, and `heard.json`, how far this sandbox has asked and what the phone last said of itself.

export const PhoneHeardSchema = z.object({
    // The phone's own count this sandbox has read up to, in the epoch it named (a reinstall starts another).
    epoch: z.string().optional(),
    after: z.number().int().nonnegative(),
    heardAt: z.number().optional(),
    // Whether its app can hold rules, and what it said it holds, as of `heardAt`.
    supported: z.boolean().optional(),
    held: PhoneRulesFactsSchema.optional(),
    device: z.string().optional(),
    // When it was called silent, until it is heard from again.
    silentAt: z.number().optional(),
});
export type PhoneHeard = z.infer<typeof PhoneHeardSchema>;

export const phoneHeardDocument = defineDocument({
    root: "history",
    path: "phone-signals/<phone>/heard.json",
    portability: "identity",
    // One per phone, found by its card; the boot step does not look for it.
    boot: false,
    schema: PhoneHeardSchema,
});

export const phoneSignalsDocument = defineDocument({
    root: "history",
    path: "phone-signals/<phone>/signals.jsonl",
    portability: "identity",
    boot: false,
    granularity: "entries",
    schema: PhoneSignalRowSchema,
});

// About a year of a phone that reports a day's use and a few dozen rules met; a day's use is the longest line.
const MAX_BYTES = 4_000_000;
const KEEP_BYTES = 2_500_000;

// A card's id as the contract holds it (schemas/internal.ts entryId), which never names a path outside.
const CARD = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/;

export interface PhoneSignalsStore {
    readonly heard: (id: string) => Promise<PhoneHeard>;
    readonly hear: (id: string, change: (current: PhoneHeard) => PhoneHeard) => Promise<PhoneHeard>;
    readonly append: (id: string, rows: readonly PhoneSignalRow[]) => Promise<void>;
    // Newest first by the phone's clock; `before` is an exclusive cursor on it, and `next` the one for the page after.
    readonly page: (id: string, query: { readonly before?: number | undefined; readonly limit: number }) => Promise<{ readonly signals: PhoneSignalRow[]; readonly next?: number }>;
    readonly rekey: (from: string, to: string) => Promise<void>;
    readonly forget: (id: string) => Promise<void>;
}

export const filePhoneSignals = (historyRoot: string): PhoneSignalsStore => {
    const dirOf = (id: string): string => {
        if (!CARD.test(id)) {
            throw new Error(`"${id}" is not a phone's card`);
        }
        return join(historyRoot, "phone-signals", id);
    };
    const heardFile = (id: string) => openDocument(phoneHeardDocument, join(dirOf(id), "heard.json"), { fallback: (): PhoneHeard => ({ after: 0 }), mode: 0o600 });
    const ledger = (id: string) => openLedger(phoneSignalsDocument, join(dirOf(id), "signals.jsonl"), { cap: { overBytes: MAX_BYTES, keepBytes: KEEP_BYTES } });
    const forget = (id: string): Promise<void> => rm(dirOf(id), { recursive: true, force: true });
    return {
        heard: (id) => heardFile(id).read(),
        hear: (id, change) => heardFile(id).update(change),
        append: async (id, rows) => {
            for (const row of rows) {
                await ledger(id).append(row);
            }
        },
        page: async (id, { before, limit }) => {
            // Asked again after a restart cut an append short, a signal is on record twice: once is enough.
            const kept = [...new Map((await ledger(id).read()).map((row) => [row.key, row])).values()];
            const older = kept.filter((row) => before === undefined || row.at < before).toSorted((left, right) => right.at - left.at || right.seq - left.seq);
            // The cursor is a moment, so signals sharing the page's last one go with it rather than being skipped.
            const last = older[limit - 1]?.at;
            const signals = last === undefined ? older : older.filter((row, index) => index < limit || row.at === last);
            return { signals, ...opt("next", signals.length < older.length ? last : undefined) };
        },
        rekey: async (from, to) => {
            if (from !== to) {
                await forget(to);
                await rename(dirOf(from), dirOf(to)).catch(undefinedIfMissing);
            }
        },
        forget,
    };
};
