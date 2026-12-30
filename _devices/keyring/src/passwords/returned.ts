import { entryNameFor, originKey, originsOfRules } from "@intentic/sandbox-contract/policy/keyring-origins";
import { liveEntries } from "./entries.js";
import type { StoredEntry, VaultDocument } from "../vault.js";

// A BACKUP'S PASSWORDS TAKEN IN (Intentic OS): what the PC's sealed backup held, on the PC it was made on or another. Nothing
// here is lost to it: a password that is newer here stays, one removed here since stays removed, and one of another account
// that happens to have the same name gets a name of its own. The settings, and which sandboxes may use what, are this PC's.

type Kept = Pick<StoredEntry, "rules">;
const accountOf = (entry: Kept): string => entry.rules.username ?? "";
const placesOf = (entry: Kept): string => originsOfRules(entry.rules).map(originKey).sort().join("\n");

/** The document with those entries in it, or the same one where it had them all. Pure. */
export const withReturned = (doc: VaultDocument, returned: VaultDocument): VaultDocument => {
    const entries = { ...doc.entries };
    let changed = false;
    for (const { shares: _shares, notFor: _notFor, ...entry } of liveEntries(returned)) {
        const named = entries[entry.name];
        const here =
            named !== undefined && (named.deleted === true || accountOf(named) === accountOf(entry))
                ? named
                : Object.values(entries).find((known) => known.deleted !== true && accountOf(known) === accountOf(entry) && placesOf(known) === placesOf(entry));
        if (here !== undefined && here.updatedAt >= entry.updatedAt) {
            continue;
        }
        const name = here?.name ?? entryNameFor(entry.rules.title ?? entry.name, entry.rules.username, (candidate) => entries[candidate] !== undefined);
        entries[name] = { ...entry, name, shares: here?.shares ?? [], revision: doc.revision + 1 };
        changed = true;
    }
    return changed ? { ...doc, entries } : doc;
};
