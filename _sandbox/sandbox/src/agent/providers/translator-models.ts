/* WHAT EACH CREDENTIAL'S PLAN INCLUDES, as the translator registers it: the model ids it routes to that credential alone.
   Plans differ within one provider: a ChatGPT Free sign-in runs Luna, a Team one Sol and Astra too, and the
   translator turns a request for a model a credential's plan lacks away before anything goes upstream. The account rows
   carry each list (TranslatorAccount.models), and the one serviceability rule reads an account whose list lacks a model
   other accounts run as off that model's plan (plan-pools.ts serviceStates). Without it, two Free sign-ins with all their
   allowance left read ready for Sol, and a held Sol turn went round every two minutes for two hours (2026-11-19).

   A list changes only with the plan or the translator's catalog, while the rows are read on every pick, so each list is
   kept and handed out as held, and re-read in the background once it is older than MAX_AGE_MS. Only a credential with no
   list yet waits on the translator. An empty or failed read is no list: it judges nothing, and replaces no list held.

   EACH LIST IS KEPT ON DISK, AND A CREDENTIAL WITH NONE IS ASKED AGAIN WITHIN SECONDS. The translator is the daemon's
   child, started anew at every boot and slower to answer than the first reads of the rows. On 2026-12-20 the host came
   back from a sleep with the Team sign-in's allowance spent until 18:22: every list read in the boot's first second came
   back empty and was held as "no list" for the full ten minutes. With no account listing GPT-6.3-Astra the plan rule
   judged nobody off its plan (plan-pools.ts offPlan), so both Free sign-ins read as having room for it. The picker
   offered Astra as available, the held turn was re-run within a second of the boot and again after each refusal, and
   each turn was placed on a Free sign-in the translator would not route it to. Four boots in that half hour each opened
   the same ten blind minutes. Now the lists a boot starts from are the last ones the translator gave (UNREAD_RETRY_MS
   while it cannot answer), and the first answer replaces them. A list the plan has since changed costs one request
   passed over, which re-reads it (translator-gateway.ts `unrouted`).

   THE TRANSLATOR'S LISTS ARE ITS OWN TABLE OF WHAT EACH PLAN INCLUDES, NOT THE PROVIDER'S, and the two disagree. On
   2026-11-20 CLIProxyAPI 8.0.79 listed GPT-6.1-Terra and GPT-6 Chat Thinking for both ChatGPT Free sign-ins, ChatGPT
   answered every request for either on them with "The 'gpt-6.1-terra' model is not supported when using Codex with a
   ChatGPT account.", and the picker kept offering both on the strength of that list while every turn on them failed.
   So the gateway reports each such refusal here (`refused`), and the model is taken off that credential's list, whatever
   the translator says, for REFUSED_FOR_MS: long enough that a plan's refusal is believed for days, short enough that a
   plan the provider widens is tried again. Kept on disk, since the translator's table comes back unchanged with every
   restart, and so would the failed turn that taught it. */

import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { z } from "zod";
import type { JsonFile } from "../../store/json-file.js";
import { cacheFile } from "../../store/open-document.js";
import { metersGoogleModel } from "../../usage/google/model-pools.js";
import { PINNED_MODEL_ID } from "./translator-prefixes.js";

// How long a credential's list stands before the next read of the rows asks again, in the background.
const MAX_AGE_MS = 10 * 60_000;

// How soon a read that found nothing is tried again: the translator answers nothing for the seconds it takes to start.
export const UNREAD_RETRY_MS = 15_000;

// How long the provider's refusal of a model on one credential takes that model off the credential's list.
export const REFUSED_FOR_MS = 3 * 24 * 60 * 60_000;

// Each credential's refused models, with when each was refused (ms): what the file beside the credentials holds.
const RefusedModelsSchema = z.record(z.string(), z.record(z.string(), z.number()));
export type RefusedModels = Readonly<Record<string, Readonly<Record<string, number>>>>;

// Where the provider's refusals are kept: a file the daemon regrows from the next refusal when it cannot read one.
export const refusedModelsFile = (path: string): JsonFile<RefusedModels> =>
    cacheFile<RefusedModels>(path, {
        parse: (raw) => {
            const read = RefusedModelsSchema.safeParse(raw);
            return read.success ? read.data : undefined;
        },
        fallback: () => ({}),
    });

// Each credential's list as the translator last gave it: what the file beside the credentials holds.
const KnownListsSchema = z.record(z.string(), z.array(z.string()).min(1));
export type KnownLists = Readonly<Record<string, readonly string[]>>;

// Where the last lists are kept: a file the daemon regrows from the next reads when it cannot read one.
export const knownListsFile = (path: string): JsonFile<KnownLists> =>
    cacheFile<KnownLists>(path, {
        parse: (raw) => {
            const read = KnownListsSchema.safeParse(raw);
            return read.success ? read.data : undefined;
        },
        fallback: () => ({}),
    });

/**
 * The models of a credential's list a reading of its allowance should cover: each once, its bare id, and on Google only
 * those one of its metered families names (metersGoogleModel).
 */
export const meteredModels = (provider: KeyedProvider, listed: readonly string[]): readonly { readonly id: string }[] =>
    listed.filter((id) => !PINNED_MODEL_ID.test(id) && (provider !== "gemini" || metersGoogleModel(id))).map((id) => ({ id }));

/** Every model the readings filed under `keyPrefix` say the provider retired, each once. */
export const retiredIn = (readings: Readonly<Record<string, AccountUsage>>, keyPrefix: string): string[] => [
    ...new Set(Object.entries(readings).flatMap(([key, usage]) => (key.startsWith(keyPrefix) ? (usage.retiredModels ?? []) : []))),
];

const sameList = (one: readonly string[] | undefined, other: readonly string[]): boolean =>
    one !== undefined && one.length === other.length && one.every((id, index) => id === other[index]);

export interface CredentialModels {
    // Each named credential's list, where the translator gave one: held lists at once, unread ones read first. Never
    // rejects; a credential with no list is left out.
    readonly of: (names: readonly string[]) => Promise<ReadonlyMap<string, readonly string[]>>;
    // Reads one credential's list again, now: the translator turned a request for a model away from it, so the held list
    // may be out of date.
    readonly recheck: (name: string) => void;
    // The provider refused `model` on this credential as off its plan: it leaves the credential's list until
    // REFUSED_FOR_MS has passed. Never rejects; a record that cannot be kept on disk still holds until a restart.
    readonly refused: (name: string, model: string) => Promise<void>;
    // The models the provider refused on any of these credentials that none of their lists still carries: what the
    // translator's own model listing goes on offering, on the strength of its table, that none of them can run.
    readonly withdrawn: (names: readonly string[]) => Promise<string[]>;
    // Somebody asked whether what they see still holds (a re-measure pressed), often because a plan changed: every refusal
    // on file is let go and every held list is read again on its next ask, so a model the plan now includes is offered at
    // once rather than days on. One still off the plan costs a request passed over to the next account
    // (translator-gateway.ts `offPlan`), which files it again. Answers each `credential:model` let go that still stood.
    readonly forgetRefused: () => Promise<readonly string[]>;
}

interface Held {
    // When the translator is next asked for this list (ms): MAX_AGE_MS after a read that found one, UNREAD_RETRY_MS
    // after one that found nothing, and at once for one brought back from disk.
    readonly due: number;
    readonly models: readonly string[] | undefined;
}

// Every refusal that still stands at `at`, the expired ones dropped.
const standingAt = (all: RefusedModels, at: number): RefusedModels =>
    Object.fromEntries(
        Object.entries(all).flatMap(([name, models]) => {
            const kept = Object.entries(models).filter(([, refusedAt]) => at - refusedAt < REFUSED_FOR_MS);
            return kept.length === 0 ? [] : [[name, Object.fromEntries(kept)]];
        }),
    );

// The translator's lists as held between reads: those on disk brought back under any read already made at the first ask,
// each handed out as held, and read again once due.
interface HeldLists {
    // One credential's list as held; one with none yet waits for the translator, at most once per UNREAD_RETRY_MS.
    readonly list: (name: string) => Promise<readonly string[] | undefined>;
    readonly recheck: (name: string) => void;
    // Every held list is read again on its next ask.
    readonly stale: () => Promise<void>;
}

const createHeldLists = (params: {
    readonly read: (name: string) => Promise<readonly string[]>;
    readonly lists: JsonFile<KnownLists> | undefined;
    readonly now: () => number;
}): HeldLists => {
    const { now } = params;
    const held = new Map<string, Held>();
    const reading = new Map<string, Promise<Held>>();

    // Each list on disk is due at once, so the first ask re-reads it in the background while handing out what the
    // translator last said.
    let restored: Promise<void> | undefined;
    const restore = (): Promise<void> =>
        (restored ??= (params.lists?.read() ?? Promise.resolve<KnownLists>({}))
            .then((lists) => {
                for (const [name, models] of Object.entries(lists)) {
                    if (!held.has(name)) {
                        held.set(name, { due: Number.NEGATIVE_INFINITY, models });
                    }
                }
            })
            // allow(silent-catch): an unreadable file brings back no lists, which is where a boot started before them.
            .catch(() => undefined));
    const keep = async (name: string, models: readonly string[]): Promise<void> => {
        await params.lists
            ?.update((all) => (sameList(all[name], models) ? all : { ...all, [name]: models }))
            // allow(silent-catch): a list that cannot be kept on disk is still held; the next change of it writes again.
            .catch(() => undefined);
    };

    // The bare ids only: every model is listed a second time under the credential's own prefix, which names nothing new.
    // A read that finds nothing keeps the list already held: the translator answers nothing while it restarts, and taken
    // as the list, that dropped every plan's limits until the next read ten minutes on. It is tried again UNREAD_RETRY_MS
    // on, not MAX_AGE_MS: held as the answer for ten minutes, it left a boot with no lists for ten (2026-12-20).
    const load = (name: string): Promise<Held> => {
        const running = reading.get(name);
        if (running !== undefined) {
            return running;
        }
        const read = params
            .read(name)
            // allow(silent-catch): a list that cannot be read is no list, which judges nothing.
            .catch(() => [])
            .then(async (ids) => {
                const bare = ids.filter((id) => !PINNED_MODEL_ID.test(id));
                if (bare.length === 0) {
                    const entry: Held = { due: now() + UNREAD_RETRY_MS, models: held.get(name)?.models };
                    held.set(name, entry);
                    return entry;
                }
                const entry: Held = { due: now() + MAX_AGE_MS, models: bare };
                held.set(name, entry);
                await keep(name, bare);
                return entry;
            })
            .finally(() => reading.delete(name));
        reading.set(name, read);
        return read;
    };

    return {
        list: async (name) => {
            await restore();
            const entry = held.get(name);
            const due = entry === undefined || now() >= entry.due;
            if (due && entry?.models === undefined) {
                return (await load(name)).models;
            }
            if (due) {
                void load(name);
            }
            return entry?.models;
        },
        recheck: (name) => void load(name),
        stale: async () => {
            await restore();
            for (const [name, entry] of held) {
                held.set(name, { ...entry, due: Number.NEGATIVE_INFINITY });
            }
        },
    };
};

export const createCredentialModels = (params: {
    // The translator's model ids for one credential; empty when it cannot say.
    readonly read: (name: string) => Promise<readonly string[]>;
    // Where the provider's refusals are kept across restarts; none keeps them in memory alone.
    readonly store?: JsonFile<RefusedModels> | undefined;
    // Where the last list of each credential is kept across restarts; none starts every boot with no lists.
    readonly lists?: JsonFile<KnownLists> | undefined;
    readonly now?: () => number;
}): CredentialModels => {
    const now = params.now ?? Date.now;
    const heldLists = createHeldLists({ read: params.read, lists: params.lists, now });

    // Read from the store once, then kept here and written through.
    let refusals: Promise<RefusedModels> | undefined;
    // allow(silent-catch): an unreadable store holds no refusals, which leaves the translator's lists as they are.
    const loaded = (): Promise<RefusedModels> => (refusals ??= (params.store?.read() ?? Promise.resolve({})).catch((): RefusedModels => ({})));
    // The models refused on one credential that still stand.
    const standing = (all: RefusedModels, name: string): ReadonlySet<string> =>
        new Set(Object.entries(all[name] ?? {}).flatMap(([model, at]) => (now() - at < REFUSED_FOR_MS ? [model] : [])));
    const withoutRefused = (all: RefusedModels, name: string, models: readonly string[] | undefined): readonly string[] | undefined => {
        const refused = standing(all, name);
        return models === undefined || refused.size === 0 ? models : models.filter((model) => !refused.has(model));
    };
    const pruned = (all: RefusedModels): RefusedModels => standingAt(all, now());

    const of = async (names: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> => {
        const all = await loaded();
        const lists = await Promise.all(names.map(async (name) => [name, await heldLists.list(name)] as const));
        return new Map(
            lists.flatMap(([name, listed]) => {
                const models = withoutRefused(all, name, listed);
                return models === undefined ? [] : [[name, models] as const];
            }),
        );
    };

    return {
        of,
        recheck: heldLists.recheck,
        refused: async (name, model) => {
            // Chained onto the last, so two refusals in flight together both stand.
            const next = loaded().then((all) => pruned({ ...all, [name]: { ...all[name], [model]: now() } }));
            refusals = next;
            const kept = await next;
            // allow(silent-catch): the refusal holds in memory; the next one written carries it to disk.
            await params.store?.update(() => kept).catch(() => undefined);
        },
        withdrawn: async (names) => {
            const [all, lists] = await Promise.all([loaded(), of(names)]);
            const carried = new Set([...lists.values()].flat());
            return [...new Set(names.flatMap((name) => [...standing(all, name)]))].filter((model) => !carried.has(model));
        },
        forgetRefused: async () => {
            const [all] = await Promise.all([loaded(), heldLists.stale()]);
            const stood = pruned(all);
            refusals = Promise.resolve({});
            // allow(silent-catch): the refusals are let go in memory; a file that kept them is rewritten by the next one.
            await params.store?.update(() => ({})).catch(() => undefined);
            return Object.entries(stood).flatMap(([name, models]) => Object.keys(models).map((model) => `${name}:${model}`));
        },
    };
};
