import { join } from "node:path";
import type { UsageApprovalKind, UsageRunOutcome, UsageTriggerKind } from "@intentic/api-contract/ingress";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { Logger } from "pino";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

/* WHAT THE DAILY USAGE SUMMARY COUNTS AS IT HAPPENS (historyRoot/product-usage.json). Most of the summary is read off
   records the sandbox keeps anyway (the turn ledger, skill-uses.json, the approvals queue); this holds the rest, the
   moments that leave no record of their own: an approval given or taken back, a hook set let run, a held wake let out,
   an automation run, an extension's call to its declared routes. Per UTC day, counts only, keyed by the closed names
   below; an extension's calls are kept by its id and declared route here, and only the summary decides
   (first-party.ts) which of them may be named. It never leaves the machine except as that summary (usage-report.ts).

   `through` is the last day the reporter has dealt with, sent or withheld; days at or before it, and days past the
   week a summary may still be sent for, are dropped on every write. */

// How many days a count is kept for: a sandbox that slept or could not reach its platform sends what it missed, up to a
// week back.
export const TALLY_KEEP_DAYS = 8;
const DAY_MS = 24 * 3_600_000;

// The names counts are kept under: the moments below, nothing an owner or an agent named.
export type TallyKey =
    | `approvals.${"filed" | "approved" | "rejected"}.${UsageApprovalKind}`
    | `hookSets.${"approved" | "dismissed"}`
    | `heldWakes.${"approved" | "rejected" | "countdown"}`
    | `automations.runs.${UsageTriggerKind}.${UsageRunOutcome}`;

const TallyDaySchema = z.object({
    counts: z.record(z.string(), z.number().int().nonnegative()).default({}),
    // Extension identity (publisher.name), then the declared route its interface called, then how many times.
    extensionCalls: z.record(z.string(), z.record(z.string(), z.number().int().nonnegative())).default({}),
});
export type TallyDay = z.infer<typeof TallyDaySchema>;

// The setup the platform last took (configuration-report.ts): what it read as, and the Windows PC's memory in it, which
// is only read while that PC is connected.
const ConfigurationSentSchema = z.object({ digest: z.string(), pcMemoryGb: z.number().optional() });
export type ConfigurationSent = z.infer<typeof ConfigurationSentSchema>;

const TallySchema = z.object({
    // The last UTC day the reporter has dealt with; absent before its first pass.
    through: z.string().optional(),
    configuration: ConfigurationSentSchema.optional(),
    days: z.record(z.string(), TallyDaySchema).default({}),
});
type Tally = z.infer<typeof TallySchema>;

export const productUsageDocument = defineDocument({
    root: "history",
    path: "product-usage.json",
    // Counts of what this machine did; a restored sandbox starts its own rather than sending another's days again.
    portability: "derived",
    schema: TallySchema,
});

const tallyFile = (historyRoot: string) => openDocument(productUsageDocument, join(historyRoot, productUsageDocument.path), { fallback: (): Tally => ({ days: {} }) });

// The days still worth keeping as of `at`: newer than `through`, and inside the week a summary may still be sent for.
const pruned = (tally: Tally, at: number): Tally => {
    const oldest = utcDayOf(at - (TALLY_KEEP_DAYS - 1) * DAY_MS);
    const days = Object.fromEntries(Object.entries(tally.days).filter(([day]) => day >= oldest && (tally.through === undefined || day > tally.through)));
    return { ...tally, days };
};

const dayOf = (tally: Tally, day: string): TallyDay => tally.days[day] ?? { counts: {}, extensionCalls: {} };

/** Counts one moment on the UTC day `at` falls in. A day already dealt with or past the week keeps nothing. */
export const tallyUsage = async (historyRoot: string, key: TallyKey, at: number = Date.now()): Promise<void> => {
    if (historyRoot === "") {
        return;
    }
    const day = utcDayOf(at);
    await tallyFile(historyRoot).update((tally) => {
        const before = dayOf(tally, day);
        return pruned({ ...tally, days: { ...tally.days, [day]: { ...before, counts: { ...before.counts, [key]: (before.counts[key] ?? 0) + 1 } } } }, at);
    });
};

/** Adds a batch of one extension's route calls, already filtered to the routes its manifest declares. */
export const tallyExtensionCalls = async (historyRoot: string, extension: string, batch: Readonly<Record<string, number>>, at: number = Date.now()): Promise<void> => {
    const calls = Object.entries(batch).filter(([, count]) => Number.isInteger(count) && count > 0);
    if (historyRoot === "" || calls.length === 0) {
        return;
    }
    const day = utcDayOf(at);
    await tallyFile(historyRoot).update((tally) => {
        const before = dayOf(tally, day);
        const routes = { ...before.extensionCalls[extension] };
        for (const [route, count] of calls) {
            routes[route] = (routes[route] ?? 0) + count;
        }
        return pruned({ ...tally, days: { ...tally.days, [day]: { ...before, extensionCalls: { ...before.extensionCalls, [extension]: routes } } } }, at);
    });
};

/** Counts one moment and moves on: a count lost to a failed write is cheaper than a route held on it. */
export const noteUsage = (deps: { readonly config: { readonly historyRoot: string }; readonly logger: Pick<Logger, "warn"> }, key: TallyKey, at?: number): void => {
    void tallyUsage(deps.config.historyRoot, key, at).catch((error: Error) => deps.logger.warn({ err: error, key }, "product usage: a count was not written"));
};

export const readUsageTally = async (historyRoot: string): Promise<Tally> => tallyFile(historyRoot).read();

/** Marks every day up to `day` dealt with, dropping what was counted for them. Never moves it back. */
export const markTallyThrough = async (historyRoot: string, day: string, at: number = Date.now()): Promise<void> => {
    await tallyFile(historyRoot).update((tally) => pruned({ ...tally, through: tally.through !== undefined && tally.through > day ? tally.through : day }, at));
};

/** Keeps what the platform took of this sandbox's setup, so the same is not sent again. */
export const keepConfiguration = async (historyRoot: string, configuration: ConfigurationSent): Promise<void> => {
    await tallyFile(historyRoot).update((tally) => ({ ...tally, configuration }));
};

/** Forgets it, for a sandbox whose owner switched product analytics off. */
export const forgetConfiguration = async (historyRoot: string): Promise<void> => {
    await tallyFile(historyRoot).update(({ configuration: _configuration, ...tally }) => tally);
};
