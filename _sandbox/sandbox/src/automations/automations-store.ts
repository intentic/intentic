import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import {
    type Automation,
    type AutomationRun,
    AutomationRunSchema,
    AutomationSchema,
    type WatchState,
    WatchStateSchema,
} from "@intentic/sandbox-contract/schemas/automations";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import { drop, fold, isJsonObject, type JsonObject, nested, transform } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument, openEntries } from "../store/open-document.js";
import type { JsonFile } from "../store/json-file.js";
import { defineStep } from "../store/evolution/state-steps.js";
import { stateRelPath } from "../state-paths.js";
import { parseJsonOr } from "@intentic/base/json";
import { holdsAt, revisionOf } from "../store/record-revision.js";

// The sandbox-owned automations manifest and the run ledger beside it; the scheduler polls the manifest, the
// /automations routes edit it.
// Two files since they answer different readers: the manifest is tracked configuration a person edits, the ledger is a
// daemon-written record that fires never touch.
// Keyed by automation id: `upsert` and `remove` alone keep the ledger holding an entry only for an id the manifest
// still has.

// Kept per automation, enough for the UI's run history without the ledger growing forever.
const RUNS_KEPT = 20;

// The joined read model every caller sees: the automation with its runs read back from the ledger, and what its check saw
// last when it has one; the split is this store's own detail.
export type AutomationRecord = Automation & { runs: AutomationRun[]; watch?: WatchState };

// How much of what a check saw is kept: enough for a release's notes or a short page to diff against next time, bounded
// so one noisy page cannot grow the file without end.
export const WATCH_VALUE_MAX = 16_000;

const RunLedgerSchema = z.record(z.string(), z.array(AutomationRunSchema));

// Until 2026-09-07 an automation named its model with three optional fields; now it names a ladder of whole pins. One
// that named a model gets a one-rung ladder of it. One that named none inherited a sandbox-wide default no conversion
// can see, and stays in the manifest, skipped and reported, for its owner to pick a model.
const modelLadder = fold("folds agent, harness and model into a one-rung models ladder", {
    from: ["agent", "harness", "model"],
    into: "models",
    applies: (entry) => typeof entry["model"] === "string" && !Object.hasOwn(entry, "models"),
    convert: ({ agent, harness, model }): ModelPin[] => [
        { provider: typeof agent === "string" ? agent : "claude", model: String(model), ...(harness === "native" || harness === "claude-code" ? { harness } : {}) },
    ],
});

// (2026-11-26) The bug intake's `issues.keyFromBrowsers` moved onto the listener trigger beside `allowedOrigins`, where
// any extension's public door reads it (a route declaring `keyFromBrowsers`); on any other trigger it means nothing, and
// goes.
export interface CarriesKeyFromBrowsers extends JsonObject {
    readonly issues: JsonObject & { readonly keyFromBrowsers?: unknown };
}
export const keyFromBrowsersOnTrigger = transform(
    "moves issues.keyFromBrowsers onto the listener trigger",
    (entry): entry is CarriesKeyFromBrowsers => isJsonObject(entry["issues"]) && Object.hasOwn(entry["issues"], "keyFromBrowsers"),
    (entry) => {
        const { keyFromBrowsers, ...issues } = entry.issues;
        const trigger = entry["trigger"];
        const moved: JsonObject = { ...entry, issues };
        if (isJsonObject(trigger) && trigger["kind"] === "listener" && keyFromBrowsers === true) {
            moved["trigger"] = { ...trigger, keyFromBrowsers: true };
        }
        return moved;
    },
);

export const automationsDocument = defineDocument({
    path: stateRelPath(".intentic/config/automations.json"),
    schema: AutomationSchema,
    granularity: "entries",
    // `issues.ingestKey` was withdrawn on 2026-09-06 (control tokens replaced it); a credential with no reader left in a
    // tracked file, so it goes.
    history: [modelLadder, ...nested("issues", [drop("ingestKey")]), keyFromBrowsersOnTrigger, ...nested("issues", [drop("keyFromBrowsers")])],
    // The relocation step below moves a webhook token into the door store.
    movedByStep: ["trigger.token"],
});
export const automationRunsDocument = defineDocument({ path: stateRelPath(".intentic/records/automation-runs.json"), schema: RunLedgerSchema });
type RunLedger = z.infer<typeof RunLedgerSchema>;
// What each watch's check saw last, keyed by automation id; daemon-written beside the run ledger, for the same reason.
export const automationWatchDocument = defineDocument({
    path: stateRelPath(".intentic/records/automation-watch.json"),
    schema: WatchStateSchema,
    granularity: "record",
});
type WatchLedger = Readonly<Record<string, WatchState>>;

const parsedJson = (text: string | undefined): unknown => {
    // An unreadable file has nothing to move; its own store reports it.
    return text === undefined ? undefined : parseJsonOr(text, undefined);
};

const canonical = (value: unknown): string => `${JSON.stringify(value, undefined, 2)}\n`;

// What an automation entry carries that lives elsewhere now: embedded run history, an event trigger's webhook token.
const carriesElsewhere = (entry: unknown): entry is JsonObject & { id: string } =>
    isJsonObject(entry) && typeof entry["id"] === "string" && (Array.isArray(entry["runs"]) || (isJsonObject(entry["trigger"]) && typeof entry["trigger"]["token"] === "string"));

// Two things the manifest once held move out of it: run history (split into the runs ledger on 2026-08-11) and an event
// trigger's webhook token (into the door store on 2026-09-06, since a credential has no place in a tracked file). A
// moved token keeps working: the fire route checks the door store for exactly the value callers were given. Neither
// ever overwrites what its new home holds, and only runs this version can read are moved, since one bad run would sink
// the whole ledger.
export const automationsRelocationStep = defineStep({
    id: "automations-runs-and-webhook-tokens",
    describe: "moves embedded run history into the runs ledger and webhook tokens into the door store",
    plan: async ({ roots, read }) => {
        const manifestPath = join(roots.workspace, automationsDocument.path);
        const manifest = parsedJson(await read(manifestPath));
        if (!Array.isArray(manifest) || !manifest.some(carriesElsewhere)) {
            return undefined;
        }
        const ledgerPath = join(roots.workspace, automationRunsDocument.path);
        const doorsPath = join(roots.workspace, stateRelPath(".intentic/secrets/doors.json"));
        const ledgerRaw = parsedJson(await read(ledgerPath));
        const doorsRaw = parsedJson(await read(doorsPath));
        const ledger: Record<string, unknown> = isJsonObject(ledgerRaw) ? { ...ledgerRaw } : {};
        const doors: JsonObject = isJsonObject(doorsRaw) ? { ...doorsRaw } : {};
        const automationDoors: Record<string, unknown> = isJsonObject(doors["automation"]) ? { ...doors["automation"] } : {};
        const moved = { runs: 0, tokens: 0 };
        const stripped = manifest.map((entry) => {
            if (!carriesElsewhere(entry)) {
                return entry;
            }
            const { runs, ...withoutRuns } = entry;
            if (Array.isArray(runs)) {
                const readable = runs.filter((run) => AutomationRunSchema.safeParse(run).success);
                const standing = Array.isArray(ledger[entry.id]) ? (ledger[entry.id] as unknown[]) : [];
                ledger[entry.id] = [...standing, ...readable].slice(0, RUNS_KEPT);
                moved.runs += 1;
            }
            const trigger = withoutRuns["trigger"];
            if (!isJsonObject(trigger) || typeof trigger["token"] !== "string") {
                return withoutRuns;
            }
            const { token, ...withoutToken } = trigger;
            automationDoors[entry.id] ??= token;
            moved.tokens += 1;
            return { ...withoutRuns, trigger: withoutToken };
        });
        const writes = new Map<string, string>([[manifestPath, canonical(stripped)]]);
        const changes: string[] = [];
        if (moved.runs > 0) {
            writes.set(ledgerPath, canonical(ledger));
            changes.push(`moves the run history of ${moved.runs} automation(s) into the runs ledger`);
        }
        if (moved.tokens > 0) {
            writes.set(doorsPath, canonical({ ...doors, automation: automationDoors }));
            changes.push(`moves ${moved.tokens} webhook token(s) into the door store, where their URLs keep working`);
        }
        return { changes, writes };
    },
});

// Runs for an id the manifest no longer has are invisible by construction: the join walks the manifest, never the
// ledger's keys.
const withRuns = (automations: readonly Automation[], runs: RunLedger, watches: WatchLedger): AutomationRecord[] =>
    automations.map((automation) => joined(automation, runs, watches));

const joined = (automation: Automation, runs: RunLedger, watches: WatchLedger): AutomationRecord => {
    const watch = ownWatch(automation, watches[automation.id]);
    return { ...automation, runs: runs[automation.id] ?? [], ...(watch === undefined ? {} : { watch }) };
};

// How many times in a row this automation has failed, counting from the newest run until one isn't an `error`.
// `interrupted` also resets the streak (a daemon death says nothing about the automation); a `carried` run, one the
// sandbox moved on or booked again by itself, neither counts nor resets it, since it has not ended yet. Bounded by
// RUNS_KEPT, since history beyond it is unknowable.
export const consecutiveFailures = (runs: readonly AutomationRun[]): number => {
    let failures = 0;
    for (const run of runs) {
        if (run.outcome === "carried") {
            continue;
        }
        if (run.outcome !== "error") {
            break;
        }
        failures += 1;
    }
    return failures;
};

/**
 * The runs with the newest of that conversation's saying what it came to, by reference where nothing changes. One the
 * sandbox had carried on has now ended, so it reads as completed rather than for ever as on its way; one already completed
 * takes a later turn's words only where that turn `worked` (ran a tool), since a late report that opens a turn of its own is
 * mostly answered with "nothing left to do", which is no news of the run.
 */
export const withWords = (runs: readonly AutomationRun[], conversationId: string, said: string, { worked }: { readonly worked: boolean }): readonly AutomationRun[] => {
    const at = runs.findIndex((run) => run.conversationId === conversationId);
    const run = runs[at];
    if (run === undefined || run.said === said) {
        return runs;
    }
    if (run.outcome === "carried") {
        // Why it had been refused is over with it; the conversation keeps that.
        const { detail: _refused, ...rest } = run;
        return runs.with(at, { ...rest, outcome: "completed", said });
    }
    return run.outcome === "completed" && (worked || run.said === undefined) ? runs.with(at, { ...run, said }) : runs;
};

export interface AutomationsStore {
    readonly list: () => Promise<AutomationRecord[]>;
    readonly get: (id: string) => Promise<AutomationRecord | undefined>;
    // Upsert by id (re-adding the same id edits its config); an edit keeps the existing run history.
    readonly upsert: (automation: Automation) => Promise<void>;
    // The same, made only while the automation is still stored at revision `base` (StaleRevision when it moved or went,
    // checked in the same update as the write; store/record-revision.ts), any when undefined. Answers the revision it is
    // stored at after (`automationRevision`).
    readonly upsertAt: (automation: Automation, base: string | undefined) => Promise<string>;
    // Atomically change one switch on the current record. `missing` when there is no such id, `unchanged` when it already
    // stood that way: a caller that tells somebody about the switch tells them only when this call moved it. A switch-off
    // the sandbox made itself for failing says so with `quarantined`, kept until the next switch-on (`switchedTo`).
    readonly setEnabled: (id: string, enabled: boolean, quarantined?: Quarantine) => Promise<SwitchOutcome>;
    // True when an automation of that id existed and was removed.
    readonly remove: (id: string) => Promise<boolean>;
    // Prepend a run (newest first), capped at RUNS_KEPT. A run for a just-removed automation is dropped.
    readonly recordRun: (id: string, run: AutomationRun) => Promise<void>;
    // What the newest run on that conversation came to, from a later turn there than the one it was recorded with
    // (`withWords`). Writes nothing where no run of it stands to be told.
    readonly recordWords: (id: string, conversationId: string, said: string, turn: { readonly worked: boolean }) => Promise<void>;
    // Replace what a watch's check saw last, given what it saw before (nothing, when that was recorded for a check the
    // automation no longer runs); dropped for an automation no longer there. The value is cut to WATCH_VALUE_MAX here,
    // so no caller can grow the file, and the state is stamped with the check it belongs to.
    readonly recordWatch: (id: string, next: (previous: WatchState | undefined) => WatchState) => Promise<void>;
    // Hears every save (an upsert, a switch that moved) once it is written; answers the unsubscribe. The scheduler's pass
    // runs on it, so a schedule saved due within the current window is armed now, not at the next beat (2026-10-20).
    readonly onSaved: (listener: () => void) => () => void;
}

/** A store's saves told to whoever listens (AutomationsStore.onSaved), for a store that has none of its own. */
export const announcingSaves = (store: Omit<AutomationsStore, "onSaved">): AutomationsStore => {
    const listeners = new Set<() => void>();
    const saved = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };
    return {
        ...store,
        upsert: async (automation) => {
            await store.upsert(automation);
            saved();
        },
        upsertAt: async (automation, base) => {
            const revision = await store.upsertAt(automation, base);
            saved();
            return revision;
        },
        setEnabled: async (id, enabled, quarantined) => {
            const outcome = await store.setEnabled(id, enabled, quarantined);
            if (outcome === "changed") {
                saved();
            }
            return outcome;
        },
        onSaved: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};

export type SwitchOutcome = "missing" | "unchanged" | "changed";

// The manifest's own part of an automation as a store hands it back: what a revision is taken over and a stale write's
// refusal carries. Its runs and what its check saw live in their own files, and moving them moves no revision.
export const manifestEntry = (record: Automation & Partial<Pick<AutomationRecord, "runs" | "watch">>): Automation => {
    const { runs: _runs, watch: _watch, ...automation } = record;
    return automation;
};

/** The revision an automation is stored at (sandbox-contract schemas/revisions.ts): of its manifest entry, its runs aside. */
export const automationRevision = (record: Automation & Partial<Pick<AutomationRecord, "runs" | "watch">>): string => revisionOf(manifestEntry(record));

export type Quarantine = NonNullable<Automation["quarantined"]>;

// The record as it is kept with its switch at `enabled`. Switched on, it carries no quarantine mark, whoever switched it
// back and by whichever door (the switch, a save): the mark means "the sandbox stopped this", which a switch-on ends.
// Switched off, it keeps the mark given, else the one it had.
export const switchedTo = (automation: Automation, enabled: boolean, quarantined = automation.quarantined): Automation => {
    const { quarantined: _mark, ...rest } = automation;
    return enabled || quarantined === undefined ? { ...rest, enabled } : { ...rest, enabled, quarantined };
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

// Which check a watch state was recorded for. Edit a watch to read another page or another repository and what the old
// check saw says nothing about the new one: compared against it, the first check of the new one would read as a change.
const watchConditionOf = (automation: Pick<Automation, "guard" | "source">): string =>
    sha256(JSON.stringify({ guard: automation.guard ?? null, source: automation.source ?? null })).slice(0, 16);

// The digest a watch compares by: of the whole value, since the value itself is kept only up to WATCH_VALUE_MAX.
export const watchDigest = (value: string): string => sha256(value);

// Whether a check saw what the watch saw last time. By digest, so a value longer than the bound compares whole; a state
// written before digests were kept compares its value, as it always did.
export const sawSame = (previous: WatchState | undefined, value: string): boolean =>
    previous?.digest !== undefined ? previous.digest === watchDigest(value) : previous?.value === value;

// The state as this automation reads it: one recorded for a check it no longer runs is no state at all. A state from
// before conditions were recorded is taken as its own.
const ownWatch = (automation: Pick<Automation, "guard" | "source">, state: WatchState | undefined): WatchState | undefined =>
    state === undefined || state.condition === undefined || state.condition === watchConditionOf(automation) ? state : undefined;

const bounded = (state: WatchState): WatchState =>
    state.value === undefined || state.value.length <= WATCH_VALUE_MAX ? state : { ...state, value: state.value.slice(0, WATCH_VALUE_MAX) };

// Three JSON file stores, used in production at <workspace>/.intentic/config/automations.json and its runs and watch
// siblings; the watch ledger sits beside the runs ledger unless named.
export const fileAutomationsStore = (
    path: string,
    runsPath: string,
    watchPath = join(dirname(runsPath), "automation-watch.json"),
): AutomationsStore => announcingSaves(automationFiles(path, runsPath, watchPath));

// The entries less one id's, unchanged by reference when it held none, so clearing what is not there writes nothing.
const without = <T>(entries: Readonly<Record<string, T>>, id: string): Readonly<Record<string, T>> => {
    if (entries[id] === undefined) {
        return entries;
    }
    const { [id]: _gone, ...rest } = entries;
    return rest;
};

// Writes an automation whole, refused when `base` names a revision of it that is no longer stored (record-revision.ts);
// answers the revision it is stored at now. A new automation starts with no history even if its id was used before;
// this only fires in the gap `remove` can't close, a run recorded against an id mid-removal.
const writingAt =
    (file: JsonFile<Automation[]>, forget: (id: string) => Promise<void>) =>
    async (automation: Automation, base: string | undefined): Promise<string> => {
        let existed = false;
        let revision = "";
        await file.update((automations) => {
            const current = automations.find((record) => record.id === automation.id);
            holdsAt(current, base);
            existed = current !== undefined;
            const written = switchedTo(automation, automation.enabled);
            revision = automationRevision(AutomationSchema.safeParse(written).data ?? written);
            return [...automations.filter((record) => record.id !== automation.id), written];
        });
        if (!existed) {
            await forget(automation.id);
        }
        return revision;
    };

const automationFiles = (path: string, runsPath: string, watchPath: string): Omit<AutomationsStore, "onSaved"> => {
    // One entry at a time: a single automation this build cannot read is skipped and kept, never the whole manifest.
    const file = openEntries(automationsDocument, path);
    // Unreadable runs fall back to no history rather than reading as an absent manifest, which would silently stop
    // every automation.
    // Rebuild unreadable run history only from the next recorded run.
    const ledger = openDocument(automationRunsDocument, runsPath, { fallback: (): RunLedger => ({}) });
    // Unreadable reads as never checked: the next check records a baseline again rather than stopping the watch.
    const watches = openDocument(automationWatchDocument, watchPath, { fallback: (): Record<string, WatchState> => ({}) });
    // What an id's runs and its watch left behind, cleared.
    const forget = async (id: string): Promise<void> => {
        await ledger.update((runs) => without(runs, id));
        await watches.update((current) => without(current, id));
    };
    const upsertAt = writingAt(file, forget);
    return {
        list: async () => withRuns(await file.read(), await ledger.read(), await watches.read()),
        get: async (id) => {
            const automation = (await file.read()).find((record) => record.id === id);
            return automation === undefined ? undefined : joined(automation, await ledger.read(), await watches.read());
        },
        upsert: async (automation) => {
            await upsertAt(automation, undefined);
        },
        upsertAt,
        setEnabled: async (id, enabled, quarantined) => {
            let outcome: SwitchOutcome = "missing";
            await file.update((automations) => {
                const existing = automations.find((automation) => automation.id === id);
                if (existing === undefined) {
                    return automations;
                }
                if (existing.enabled === enabled) {
                    outcome = "unchanged";
                    return automations;
                }
                outcome = "changed";
                return automations.map((automation) => (automation.id === id ? switchedTo(automation, enabled, quarantined) : automation));
            });
            return outcome;
        },
        remove: async (id) => {
            let removed = false;
            await file.update((automations) => {
                const next = automations.filter((automation) => automation.id !== id);
                removed = next.length !== automations.length;
                // Unchanged by reference when nothing matched, so removing an absent id writes nothing.
                return removed ? next : automations;
            });
            // The manifest goes first: a crash between the two writes leaves an orphan history nothing can see.
            // The other order would leave a live automation whose past had already been erased.
            if (removed) {
                await forget(id);
            }
            return removed;
        },
        recordRun: async (id, run) => {
            // A run for a just-removed automation is dropped, and writes nothing.
            // Checked against the manifest, since that's what decides an automation exists; the ledger can't answer it.
            if (!(await file.read()).some((automation) => automation.id === id)) {
                return;
            }
            await ledger.update((runs) => ({ ...runs, [id]: [run, ...(runs[id] ?? [])].slice(0, RUNS_KEPT) }));
        },
        recordWords: async (id, conversationId, said, turn) => {
            await ledger.update((runs) => {
                const mine = runs[id] ?? [];
                const next = withWords(mine, conversationId, said, turn);
                return next === mine ? runs : { ...runs, [id]: [...next] };
            });
        },
        recordWatch: async (id, next) => {
            const automation = (await file.read()).find((record) => record.id === id);
            if (automation === undefined) {
                return;
            }
            // Stamped with the check it was recorded for, so an edit to another check starts the watch over.
            await watches.update((current) => ({
                ...current,
                [id]: bounded({ ...next(ownWatch(automation, current[id])), condition: watchConditionOf(automation) }),
            }));
        },
    };
};
