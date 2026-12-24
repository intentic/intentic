import { join } from "node:path";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { defineStep } from "../../store/evolution/state-steps.js";
import { providerRefusalsDocument } from "../provider-refusals.js";
import { type LedgerRefusal, LedgerRefusalSchema, refusalEnds } from "../refusal-ends.js";

// Two things every refusal on file has had since 2026-12-23, given to what older builds left. Its end (`until`,
// refusal-ends.ts), which each read used to work out: a refusal still without one would be forgotten at the first read,
// so an account refused an hour before the update would read ready again. And a place on the one ledger for the models a
// plan was refused (model-refusals.json, `provider:model` → refusal), which named no account: each is filed as a `plan`
// refusal naming none, so it hides the model for every account as it did, for what is left of its day.
// Runs after refusalLedgerStep, by its id, so what that one folds in is dated here too.
const RETIRED = "model-refusals.json";

const RetiredSchema = z.record(z.string(), z.object({ at: z.number(), message: z.string() }));
// Each entry is judged on its own: one this build cannot read is left exactly as it stands.
const LedgerSchema = z.record(z.string(), z.unknown());
// Loose, so the fields of an entry this build does not know are written back with it.
const EntrySchema = LedgerRefusalSchema.loose();

// The end a refusal filed by an older build would have been given. One filed in the future (a bench filed at its
// `until`, before 2026-10-21) is dated from now, as the ledger reads it (provider-refusals.ts scoped).
const endOf = (provider: string, refusal: LedgerRefusal, now: number): number => refusalEnds(provider, { ...refusal, at: Math.min(refusal.at, now) });

// A key's provider and the rest, split at the first colon: no provider's name holds one.
const providerOf = (key: string): string => key.split(":", 1)[0] ?? key;

// The retired file's entries under the scopes the ledger keys them by (provider-refusals.ts scopeOf).
const folded = (stored: z.infer<typeof RetiredSchema>): [string, LedgerRefusal][] =>
    Object.entries(stored).flatMap(([key, { at, message }]): [string, LedgerRefusal][] => {
        const provider = providerOf(key);
        const model = key.slice(provider.length + 1);
        return provider === "" || model === "" ? [] : [[`${provider}:plan::${model}`, { at, kind: "plan", message, model }]];
    });

// The ledger's entries that say no end, each with the one it is given.
const dated = (ledger: Readonly<Record<string, unknown>>, now: number): [string, LedgerRefusal][] =>
    Object.entries(ledger).flatMap(([key, raw]): [string, LedgerRefusal][] => {
        const refusal = EntrySchema.safeParse(raw).data;
        return refusal === undefined || refusal.until !== undefined ? [] : [[key, { ...refusal, until: endOf(providerOf(key), refusal, now) }]];
    });

export const refusalEndsStep = defineStep({
    id: "refusal-ledger-ends",
    describe: "writes on each refusal in the ledger when it ends, files the models a plan was refused beside them, and deletes the file those were kept in",
    plan: async ({ roots, read, kind }) => {
        const now = Date.now();
        const retiredPath = join(roots.history, RETIRED);
        const ledgerPath = join(roots.history, providerRefusalsDocument.path);
        const retired = (await kind(retiredPath)) === "file" ? await read(retiredPath) : undefined;
        const text = await read(ledgerPath);
        // A ledger that is not a record of entries is the store's to set aside (json-file.ts), never written over here:
        // the retired file then goes with nothing to file it in, at the cost of at most a day's hidden models.
        const ledger = text === undefined ? {} : LedgerSchema.safeParse(parseJsonOr(text, undefined)).data;
        const plans = retired === undefined || ledger === undefined ? [] : folded(RetiredSchema.safeParse(parseJsonOr(retired, undefined)).data ?? {});
        // What the ledger already holds for a scope is newer than the retired copy, so it wins.
        const whole = ledger === undefined ? {} : { ...Object.fromEntries(plans), ...ledger };
        const ends = dated(whole, now);
        const writes = new Map<string, string | undefined>();
        if (retired !== undefined) {
            writes.set(retiredPath, undefined);
        }
        if (ends.length > 0) {
            writes.set(ledgerPath, `${JSON.stringify({ ...whole, ...Object.fromEntries(ends) }, null, 2)}\n`);
        }
        if (writes.size === 0) {
            return undefined;
        }
        return {
            changes: [
                ...(ends.length === 0 ? [] : [`writes when it ends on ${String(ends.length)} refusal(s) in the refusal ledger`]),
                ...(retired === undefined ? [] : [`files ${String(plans.length)} model(s) a plan was refused in the refusal ledger, and deletes ${RETIRED}`]),
            ],
            writes,
        };
    },
});
