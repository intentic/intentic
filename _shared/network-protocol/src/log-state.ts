import type { NetworkRecord } from "./records.js";
import type { CheckedEntry } from "./log-verify.js";

/* WHAT A LOG SAYS NOW: each key's record after every put and del in order, which is what a profile page, a post's
   current text or "does this author still like that" reads. History stays in the log; this is the view over it. */

export interface CurrentRecord {
    readonly key: string;
    // The entry that set it, and when the log took it.
    readonly seq: number;
    readonly at: string;
    readonly record: NetworkRecord;
}

export const currentRecords = (entries: readonly CheckedEntry[]): ReadonlyMap<string, CurrentRecord> => {
    const current = new Map<string, CurrentRecord>();
    for (const { entry } of entries.toSorted((a, b) => a.seq - b.seq)) {
        if (entry === undefined) {
            continue;
        }
        if (entry.op === "del" || entry.record === undefined) {
            current.delete(entry.key);
        } else {
            current.set(entry.key, { key: entry.key, seq: entry.seq, at: entry.at, record: entry.record });
        }
    }
    return current;
};
