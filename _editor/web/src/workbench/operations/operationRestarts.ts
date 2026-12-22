import { parseJsonOr } from "@intentic/base/json";
import { shallowRef } from "vue";
import { removeStoredValue, storedKeys, storedValue, storeValue } from "../../app/storage/browserStorage";
import type { RestartEnding, RestartQuiet } from "./operationFacts";

// THE RESTARTS THE LEDGER'S RUNS END IN, KEPT PAST THE RUN AND PAST THE PAGE. While a run goes, the ledger's entry says
// what its restart is. Two things outlast it. A run whose task ends at the ask leaves the restart expected until the
// sandbox answers again. And every one is mirrored to localStorage, because the container serving this page is the thing
// being replaced: a reader who reloads mid-swap needs the answer more than anyone, and their tab's memory went down
// with the daemon.

/** A restart asked for, as the surfaces that explain a silence read it. */
export interface RestartWork {
    /** Platform id of the sandbox this restarts: one box's rebuild never explains another's silence. */
    readonly sandbox: string;
    /** The key of the run it is the end of. */
    readonly id: string;
    /** Present continuous, for the tile that carries it while the work runs: "Rebuilding from your checkout". */
    readonly what: string;
    readonly quiet: RestartQuiet;
    readonly fromPress?: boolean | undefined;
    /** It cannot happen yet, so it explains no silence (RestartEnding.notYet). */
    readonly notYet?: boolean | undefined;
    /** What a follower goes on from (RestartEnding.follow): the family that filed the run parses it, and files it again. */
    readonly follow?: unknown;
    readonly startedAt: number;
}

/** A restart whose run is over. `carried`, one from before this page load: it can explain a silence but never claims
 * work is running, since nothing here is watching it, and a spinner nobody can end is worse than no spinner. */
export interface RestartLeft extends RestartWork {
    readonly carried: boolean;
}

const KEY = `intentic.restart.`;
// A tab closed mid-build leaves its key behind; past this, a record describes a restart nobody is waiting for. One a
// follower goes on from is waited for longer: a large sandbox takes over an hour to cross a home network.
const GOOD_FOR_MS = 60 * 60_000;
const FOLLOWED_GOOD_FOR_MS = 2 * GOOD_FOR_MS;

const keyOf = (work: { readonly sandbox: string; readonly id: string }): string => `${KEY}${work.sandbox}.${work.id}`;

const isQuiet = (value: unknown): value is RestartQuiet => {
    const quiet = value as Partial<RestartQuiet> | undefined;
    return typeof quiet?.title === `string` && typeof quiet.detail === `string`;
};

// Storage is shared with every version of this app that has ever run in this browser, so a record is checked rather
// than trusted: what comes back is whatever the last build wrote, or whatever somebody typed into devtools. Before the
// ledger kept them (2026-12-21) a record's id was its producer's ("recreate"), in this same shape: it reads the same.
const isWork = (value: unknown): value is RestartWork => {
    if (typeof value !== `object` || value === null) {
        return false;
    }
    const work = value as Partial<RestartWork>;
    return (
        typeof work.sandbox === `string` &&
        typeof work.id === `string` &&
        typeof work.what === `string` &&
        typeof work.startedAt === `number` &&
        isQuiet(work.quiet)
    );
};

// The record under `key`; a stale one goes, and so does a half-written or hand-edited one, which is no record at all.
const recordAt = (key: string): RestartWork | undefined => {
    const value = parseJsonOr(storedValue(key) ?? ``, undefined);
    if (isWork(value) && Date.now() - value.startedAt <= (value.follow === undefined ? GOOD_FOR_MS : FOLLOWED_GOOD_FOR_MS)) {
        return value;
    }
    removeStoredValue(key);
    return undefined;
};

const hydrate = (): readonly RestartLeft[] =>
    storedKeys(KEY).flatMap((key) => {
        const record = recordAt(key);
        if (record === undefined) {
            return [];
        }
        const { sandbox, id, what, quiet, notYet, startedAt } = record;
        return [{ sandbox, id, what, quiet, notYet, startedAt, carried: true }];
    });

// allow(module-state): the restarts asked for and not yet answered, each naming its sandbox; they outlive the page on purpose
const left = shallowRef<readonly RestartLeft[]>(hydrate());
// allow(module-state): the restarts of the runs going, by mirror key, and whether their sandbox has answered since
const going = new Map<string, { readonly sandbox: string; answered: boolean }>();

/** What the ledger tells of a run that ends in a restart. */
export interface RestartRun {
    readonly key: string;
    readonly what: string;
    readonly sandboxId: string | undefined;
    readonly endsInRestart?: RestartEnding | undefined;
}

/** The restart `run` ends in, as it stands now; undefined for one that ends in none, or in no known sandbox's. */
export const restartOf = (run: RestartRun, startedAt: number): RestartWork | undefined => {
    const ending = run.endsInRestart;
    const sandbox = ending?.sandbox ?? run.sandboxId;
    return ending === undefined || sandbox === undefined
        ? undefined
        : { sandbox, id: run.key, what: run.what, quiet: ending.quiet, fromPress: ending.fromPress, notYet: ending.notYet, follow: ending.follow, startedAt };
};

const forgetMirror = (key: string): void => {
    going.delete(key);
    left.value = left.value.filter((record) => keyOf(record) !== key);
    removeStoredValue(key);
};

/** Mirrors where `now`'s restart stands: a run began, said something else of itself (`before` as it was), or ended. */
export const mirrorRestart = (before: RestartRun | undefined, now: RestartRun, running: boolean): void => {
    const was = before === undefined ? undefined : restartOf(before, 0);
    const work = restartOf(now, Date.now());
    if (was !== undefined && (work === undefined || keyOf(work) !== keyOf(was))) {
        forgetMirror(keyOf(was));
    }
    if (work === undefined) {
        return;
    }
    const key = keyOf(work);
    if (running) {
        going.set(key, { sandbox: work.sandbox, answered: going.get(key)?.answered ?? false });
        left.value = left.value.filter((record) => keyOf(record) !== key);
        storeValue(key, JSON.stringify(work));
        return;
    }
    // Over, and its restart still to come (operationRun.ts factsAfter), unless the sandbox has answered since it began.
    const answered = going.get(key)?.answered === true;
    forgetMirror(key);
    if (!answered) {
        left.value = [...left.value, { ...work, fromPress: false, carried: false }];
        storeValue(key, JSON.stringify(work));
    }
};

/** The restarts of `sandbox` whose run is over, waiting on the sandbox to answer. */
export const restartsLeft = (sandbox: string): readonly RestartLeft[] => left.value.filter((record) => record.sandbox === sandbox);

/**
 * What a run of `sandbox` whose key starts with `scope` left for its follower to go on from (RestartEnding.follow), by a
 * page before this one: undefined where there is none, or one goes here already.
 */
export const keptFollow = (sandbox: string, scope: string): unknown =>
    storedKeys(keyOf({ sandbox, id: scope }))
        .filter((key) => !going.has(key))
        .map((key) => recordAt(key)?.follow)
        .find((follow) => follow !== undefined);

/**
 * The daemon answered, so a restart this browser was waiting on has happened: those left to the sandbox's own return,
 * and those carried over from before this page load, end here. One a run still follows is that run's to end: a sandbox
 * answers for the whole of a build, too.
 */
export const restartFinished = (sandbox: string | undefined): void => {
    if (sandbox === undefined) {
        return;
    }
    for (const run of going.values()) {
        run.answered ||= run.sandbox === sandbox;
    }
    for (const key of restartsLeft(sandbox).map(keyOf)) {
        // One kept for a follower waits for it: what finds the run again asks the sandbox first, so it answers before that.
        if (recordAt(key)?.follow === undefined) {
            removeStoredValue(key);
        }
    }
    left.value = left.value.filter((record) => record.sandbox !== sandbox);
};

/** Test seam: the restarts are module state, and a leaked one would follow one test into the next. */
export const forgetRestarts = (): void => {
    for (const key of [...going.keys(), ...left.value.map(keyOf)]) {
        removeStoredValue(key);
    }
    going.clear();
    left.value = [];
};
