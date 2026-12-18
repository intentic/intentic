import {
    type AccountUsage,
    AccountUsageSchema,
    type LegacyUsageWindow,
    LegacyUsageWindowSchema,
    type UsageContradiction,
    type UsageUnread,
} from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { bindingWindow, legacyUsage, type ModelRef, usageAt } from "@intentic/sandbox-contract/models/plan-pools";
import { z } from "zod";
import { at, type JsonObject, pinDefault, transform } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { jsonFile } from "../store/json-file.js";
import { continueReading } from "./drift/continuity.js";

// Latest plan-limit snapshot per account, any provider, at <historyRoot>/account-usage.json: one shape (allowance
// `groups`+`measuredAt`) regardless of which reader filled it (Claude's turn stream, or the translator's pull).
// Persisted so a page load doesn't owe a round trip; distinct from usage-store.ts, which counts spend, not headroom.

const StoredUsageSchema = z.record(z.string(), AccountUsageSchema);

// (2026-12-17) A reading was one flat list of pools keyed by each endpoint's own word until allowance groups; one
// written then is placed in groups the way today's readers place the same answer (legacyUsage), so the first reading
// after the upgrade matches its windows by id. One that already has groups only loses the flat list. A single step
// rather than this and a `drop("windows")`: the shape checks (write-state-shapes.ts) read a drop after a transform as
// Omit over its output's index signature, which loses the groups and the stamp the transform declares.
interface FlatReading extends JsonObject {
    readonly windows: readonly JsonObject[];
}
const flatPoolsIntoGroups = transform(
    "places a flat list of pools in allowance groups",
    (record): record is FlatReading => Array.isArray(record["windows"]),
    (record): JsonObject & Pick<AccountUsage, "measuredAt" | "groups"> => {
        const { windows, ...facts } = record;
        const measuredAt = z.number().safeParse(facts["measuredAt"]).data ?? 0;
        // Groups already there are the reading's own; the flat list beside them is only dropped.
        const kept = AccountUsageSchema.shape.groups.safeParse(facts["groups"]).data;
        if (kept !== undefined) {
            return { ...facts, measuredAt, groups: kept };
        }
        // A pool that does not read as one is left out, never the reading.
        const pools = windows.flatMap((window): LegacyUsageWindow[] => {
            const pool = LegacyUsageWindowSchema.safeParse(window).data;
            return pool === undefined ? [] : [pool];
        });
        return { ...facts, measuredAt, groups: legacyUsage({ windows: pools, measuredAt }).groups };
    },
);

export const accountUsageDocument = defineDocument({
    root: "history",
    path: "account-usage.json",
    portability: "carry",
    schema: AccountUsageSchema,
    granularity: "record",
    // A window measured before gates existed applied to every model.
    history: [at("windows.*", pinDefault("gates", "all")), flatPoolsIntoGroups],
});

// The store keys a routed account by `${provider}:${file}` and a native one by its id; over the wire and on a refusal an
// account is always named the way its provider's list names it, since that is what a caller has in hand to match against.
export const listedAccount = (provider: string, key: string): string => (key.startsWith(`${provider}:`) ? key.slice(provider.length + 1) : key);

export interface AccountUsageStore {
    // Every account's snapshot, keyed by account; a window already reset is kept as lapsed (usageAt), and an
    // account with no window still current is absent rather than measured-and-empty.
    readonly read: () => Promise<Record<string, AccountUsage>>;
    // `whole`: the reader vouches this reading names every pool the account has, so a pool the last one named and this
    // one does not is kept, marked missing (drift/continuity.ts), rather than dropped without a word. `pressed`: a whole
    // reading somebody asked for and is watching, taken as the provider's answer now, so such a pool is let go instead.
    readonly record: (account: string, usage: AccountUsage, options?: { readonly whole?: boolean; readonly pressed?: boolean }) => Promise<void>;
    // Says a re-read failed on the snapshot it failed to replace, in one write: a read-then-record would put back a
    // reading a turn's stream landed in between. Keeps the first failure's `since` while failures run on. Answers the
    // snapshot as written, or undefined when there is none to mark (nothing on screen for the failure to date).
    readonly markUnread: (account: string, unread: UsageUnread) => Promise<AccountUsage | undefined>;
    // Says a turn on `contradiction.model` was answered against this reading (AccountUsage.contradicted), in one write,
    // and only on a reading taken before `takenBefore`, when the answered request went out: a later one is the
    // provider's later word. Answers the snapshot as written, or undefined when nothing was marked.
    readonly contradict: (account: string, contradiction: UsageContradiction, takenBefore: number) => Promise<AccountUsage | undefined>;
    readonly clear: (account: string) => Promise<void>;
}

// Reset of the window that refused the turn: the fullest window this model spends (bindingWindow), scoped to the model
// since a separately metered window (e.g. Opus at 100%) must not name its reset over a refused Sonnet turn.
export const accountLimitReset = async (store: AccountUsageStore, account: string | undefined, model: ModelRef | undefined): Promise<number | undefined> => {
    if (account === undefined) {
        return undefined;
    }
    return bindingWindow((await store.read())[account], model)?.resetsAt;
};

export const fileAccountUsageStore = (path: string): AccountUsageStore => {
    // File is the authority, not a cached copy: two writers (a Claude stream, the translator's pull) need read-through
    // so a fresh snapshot is never served stale; the atomic swap stops concurrent writes from tearing the file.
    const file = jsonFile<Record<string, AccountUsage>>(path, {
        parse: (raw) => StoredUsageSchema.safeParse(raw).data,
        fallback: () => ({}),
        document: accountUsageDocument,
    });

    return {
        read: async () => {
            const now = Date.now();
            // Utilization only climbs within a window, so a reading is a valid floor until `resetsAt` (or, with none
            // published, its own length). Past it the pool is kept as lapsed at the floor of 0, not dropped: dropping it
            // is how an account whose re-reads kept failing lost its five-hour row within hours while the weekly stayed.
            return Object.fromEntries(Object.entries(await file.read()).flatMap(([id, usage]) => {
                const current = usageAt(usage, now);
                return current === undefined ? [] : [[id, current]];
            }));
        },
        record: async (account, usage, options) => {
            const whole = options?.whole === true;
            await file.update((current) => ({ ...current, [account]: continueReading(current[account], usage, whole, Date.now(), whole && options?.pressed !== true) }));
        },
        markUnread: async (account, unread) => {
            let marked: AccountUsage | undefined;
            await file.update((current) => {
                const usage = current[account];
                if (usage === undefined) {
                    return current;
                }
                marked = { ...usage, unread: { ...unread, since: usage.unread?.since ?? unread.since } };
                return { ...current, [account]: marked };
            });
            return marked === undefined ? undefined : usageAt(marked, Date.now());
        },
        contradict: async (account, contradiction, takenBefore) => {
            let marked: AccountUsage | undefined;
            await file.update((current) => {
                const usage = current[account];
                if (usage === undefined || usage.measuredAt >= takenBefore) {
                    return current;
                }
                marked = { ...usage, contradicted: contradiction };
                return { ...current, [account]: marked };
            });
            return marked === undefined ? undefined : usageAt(marked, Date.now());
        },
        clear: async (account) => {
            await file.update((current) => {
                if (!(account in current)) {
                    return current;
                }
                const { [account]: _dropped, ...rest } = current;
                return rest;
            });
        },
    };
};
