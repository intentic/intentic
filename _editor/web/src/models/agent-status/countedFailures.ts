import { z } from "zod";
import { storedJson, storeJson } from "../../app/storage/browserStorage";

// WHICH STANDING FAILURES THIS BROWSER ALREADY COUNTED. A card goes on saying its failure until the next turn or land, so
// a count kept by the page alone counted every one of them again on each reload and in each window: one refused
// conversation read as a failure per visit (2027-01-01). Kept in storage, and read again just before one is counted.

export interface CountedFailures {
    /** Whether `key`'s failure is one nobody here counted yet; it is from now on. */
    readonly first: (key: string, signature: string) => boolean;
    /** `key` no longer stands on a failure, so the next one counts, the same one again included. */
    readonly over: (key: string) => void;
}

const StoredSchema = z.record(z.string(), z.string());
// The newest kept: past it an old card's failure is counted once more, which costs a count and no more.
const KEPT = 300;

/** The counted failures under `storageKey`, or the page's own alone without one. */
export const countedFailures = (storageKey?: string): CountedFailures => {
    const stored = (): Map<string, string> => new Map(storageKey === undefined ? [] : Object.entries(storedJson(storageKey, StoredSchema) ?? {}));
    const store = (all: ReadonlyMap<string, string>): void => {
        if (storageKey !== undefined) {
            storeJson(storageKey, Object.fromEntries([...all].slice(-KEPT)));
        }
    };
    // read on the first card rather than on import, once the signed-in account's storage is open
    let here: Map<string, string> | undefined;
    return {
        first: (key, signature) => {
            here ??= stored();
            if (here.get(key) === signature) {
                return false;
            }
            here.set(key, signature);
            const all = stored();
            if (all.get(key) === signature) {
                return false;
            }
            // Put back last, as the newest.
            all.delete(key);
            all.set(key, signature);
            store(all);
            return true;
        },
        over: (key) => {
            here ??= stored();
            if (!here.delete(key)) {
                return;
            }
            const all = stored();
            if (all.delete(key)) {
                store(all);
            }
        },
    };
};
