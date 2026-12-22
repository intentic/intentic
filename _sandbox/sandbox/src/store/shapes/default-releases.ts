import type { JsonValue } from "@intentic/base/json";
import { sameJson } from "@intentic/sandbox-contract/documents";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import { z } from "zod";
import type { Conversion } from "../evolution/conversions.js";
import { type DocumentSpec, documentKey } from "../evolution/documents.js";
import { type AbsentKeys, absentKeys, canonical } from "../evolution/absent-keys.js";
import { isRelease, type Release, UNRELEASED } from "./shape-releases.js";

// The defaults record (state-defaults.json, written beside state-shapes.json by `write-state-shapes.ts --freeze`): for
// each document and top-level key, what a stored unit that never wrote the key read it as (absent-keys.ts), by the
// release that first shipped it. The shape record holds types, and a changed `.default(…)` keeps the type, so without
// this a default change passed every check while changing the meaning of every existing file that left the key out.
// Released the way shapes are (shape-releases.ts): a new value is recorded `unreleased`, a later one before the next
// release replaces it, and a release whose record holds it as the key's last value stamps it. The values the tree held
// when the record began are dated by that UTC day and count as released, since a release before it may have shipped
// them. `released-defaults.test.ts` fails on a key whose value moved from its newest released one with no conversion
// keeping the old value. Pure, so the generator hands in what git knows.

const FrozenDefaultSchema = z.object({
    // Absent when the key read as nothing: a default taken away from a key that had one.
    value: z.json().optional(),
    // The release that first shipped it ("v1.440.0"), `unreleased`, or the UTC day the record began ("2026-12-03").
    since: z.string(),
});
export const DefaultsSchema = z.record(z.string(), z.record(z.string(), z.array(FrozenDefaultSchema)));

export interface FrozenDefault {
    readonly value?: JsonValue | undefined;
    readonly since: string;
}

// Document key, then top-level key, then every value it has had, oldest first.
export type Defaults = Record<string, Record<string, FrozenDefault[]>>;

const settled = (list: readonly FrozenDefault[]): FrozenDefault | undefined => list.findLast((entry) => entry.since !== UNRELEASED);

const sameEntry = (a: FrozenDefault | undefined, b: FrozenDefault): boolean => a !== undefined && sameJson(a.value, b.value);

const entryOf = (value: JsonValue | undefined, since: string): FrozenDefault => (value === undefined ? { since } : { value: canonical(value), since });

// Whether a release came after the newest value a key had shipped, so its record can say what it shipped next.
const after = (last: FrozenDefault | undefined, release: Release): boolean => {
    if (last === undefined) {
        return true;
    }
    return isRelease(last.since) ? isNewer(release.tag.slice(1), last.since.slice(1)) : release.day >= last.since;
};

// The first release after the key's newest shipped value whose record ends that key's list with this one.
const shippedIn = (
    entry: FrozenDefault,
    last: FrozenDefault | undefined,
    held: (tag: string) => readonly FrozenDefault[] | undefined,
    releases: readonly Release[],
): string | undefined => releases.find((release) => after(last, release) && sameEntry(held(release.tag)?.at(-1), entry))?.tag;

const stamped = (
    list: readonly FrozenDefault[],
    held: (tag: string) => readonly FrozenDefault[] | undefined,
    releases: readonly Release[],
): FrozenDefault[] => {
    const kept: FrozenDefault[] = [];
    for (const entry of list) {
        const tag = entry.since === UNRELEASED ? shippedIn(entry, settled(kept), held, releases) : undefined;
        kept.push(tag === undefined ? entry : { ...entry, since: tag });
    }
    return kept;
};

// A key's list once today's value is on it: whatever no release shipped goes, and today's value follows the newest
// shipped one where it differs. `seedDay` dates a key's first value instead of leaving it unreleased: only for the run
// that begins the record.
const withCurrent = (list: readonly FrozenDefault[], value: JsonValue | undefined, seedDay: string | undefined): FrozenDefault[] => {
    const shipped = list.filter((entry) => entry.since !== UNRELEASED);
    const newest = shipped.at(-1);
    if (newest === undefined ? value === undefined : sameJson(newest.value, value)) {
        return shipped;
    }
    return [...shipped, entryOf(value, newest === undefined ? (seedDay ?? UNRELEASED) : UNRELEASED)];
};

const sortedKeys = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// Stamps what releases have shipped since the last freeze and records each current document's absent-key values. A
// document no longer current keeps its record, and a key that left the schema keeps what shipped.
export const freezeDefaults = (
    record: Defaults,
    current: ReadonlyMap<string, AbsentKeys>,
    releases: readonly Release[],
    recordAt: (tag: string) => Defaults | undefined,
    seedDay?: string,
): Defaults => {
    const frozen: Defaults = {};
    for (const [document, keys] of Object.entries(record)) {
        frozen[document] = Object.fromEntries(
            Object.entries(keys).map(([key, list]) => {
                const held = (tag: string): readonly FrozenDefault[] | undefined => {
                    const at = recordAt(tag);
                    return at === undefined ? undefined : (at[document]?.[key] ?? []);
                };
                return [key, stamped(list, held, releases)];
            }),
        );
    }
    for (const [document, keys] of current) {
        const lists = { ...frozen[document] };
        for (const [key, list] of Object.entries(lists)) {
            if (!Object.hasOwn(keys, key)) {
                lists[key] = list.filter((entry) => entry.since !== UNRELEASED);
            }
        }
        for (const [key, value] of Object.entries(keys)) {
            lists[key] = withCurrent(lists[key] ?? [], value, seedDay);
        }
        frozen[document] = Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0));
    }
    return sortedKeys(
        Object.fromEntries(
            Object.entries(frozen)
                .filter(([, keys]) => Object.keys(keys).length > 0)
                .map(([document, keys]) => [document, sortedKeys(keys)]),
        ),
    );
};

// A document's absent-key values as one line of text for the freeze's input stamp: a key with no value is spelled
// apart from a key that is not there, since the freeze treats the two differently.
export const absentKeysText = (keys: AbsentKeys): string => JSON.stringify(Object.entries(keys).map(([key, value]) => [key, value === undefined ? [] : [value]]));

// The top-level keys a conversion names. A `pinDefault` is not among them: it already decides what a missing key reads
// as (absent-keys.ts), so one that keeps the old value leaves nothing to report and one that keeps another is the change.
const namedKeys = (conversion: Conversion): readonly string[] => {
    switch (conversion.kind) {
        case "rename":
            return [conversion.from, conversion.to];
        case "drop":
        case "retype":
        case "mapValue":
            return [conversion.key];
        case "fold":
            return [...conversion.from, conversion.into];
        case "at":
            return [conversion.path.split(".")[0] ?? ""];
        case "pinDefault":
        case "transform":
        case "retireEntries":
            return [];
    }
};

export interface UnpinnedDefault {
    readonly document: string;
    readonly key: string;
    readonly was: JsonValue;
    readonly since: string;
    readonly now: JsonValue | undefined;
}

// Every key whose value moved from its newest released one with no conversion keeping the old value: a key no longer in
// the schema is the shape checks' (a `drop` or a `rename`), and one that never had a released value has nothing to keep.
// A document of choices (DocumentSpec `sparse`) is no part of this: what its file leaves out is what nobody chose, which
// a new default is meant to reach.
export const unpinnedDefaults = (documents: readonly DocumentSpec[], record: Defaults): UnpinnedDefault[] =>
    documents.flatMap((spec) => {
        const keys = absentKeys(spec);
        const lists = record[documentKey(spec)];
        if (spec.sparse || keys === undefined || lists === undefined) {
            return [];
        }
        const named = new Set(spec.history.flatMap(namedKeys));
        return Object.entries(lists).flatMap(([key, list]) => {
            const released = settled(list);
            const now = keys[key];
            if (released?.value === undefined || !Object.hasOwn(keys, key) || sameJson(released.value, now) || named.has(key)) {
                return [];
            }
            return [{ document: documentKey(spec), key, was: released.value, since: released.since, now }];
        });
    });

const spelled = (value: JsonValue | undefined): string => (value === undefined ? "nothing (no default)" : JSON.stringify(value));

export const describeUnpinned = ({ document, key, was, since, now }: UnpinnedDefault): string =>
    [
        `${document}: "${key}" reads ${spelled(was)} → ${spelled(now)} in a stored file that never wrote it (${spelled(was)} is its newest released value, since ${since}).`,
        `Add pinDefault("${key}", ${JSON.stringify(was)}) to that document's \`history\`, so a file from before keeps ${spelled(was)} and a new one gets the new default.`,
        "A conversion runs only over a file that exists: a sandbox that never wrote this file is not covered by one and reads the new default.",
        "If it must keep the old one too, write it down once in a boot step, as src/settings/earlier-defaults-step.ts does.",
    ].join(" ");
