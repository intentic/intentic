import type { BrowserDownload } from "@intentic/sandbox-contract/schemas/browser-tools";
import { opt } from "../../opt.js";

// What a browser profile has downloaded, as its download list shows it: one record per file, with where it came from,
// how far it got and where it is in the workspace. In memory; the files themselves are the lasting part, and where each
// came from is written down as it lands (workspace/downloads/landing.ts), so a fresh daemon lists them again.

export interface DownloadRecord {
    readonly id: string;
    // The profile it belongs to (a window's `server`): `_own` for the person's own window, an account's owner otherwise.
    readonly profile: string;
    name: string;
    readonly url: string;
    // The title of the page it was started from, which often says what the file's own name does not; undefined where none did.
    page?: string | undefined;
    state: BrowserDownload["state"];
    receivedBytes: number;
    totalBytes: number | undefined;
    readonly startedAt: number;
    finishedAt: number | undefined;
    // Where the finished file is; undefined until it is one.
    file: string | undefined;
    // Why it failed, where there is more to say than that it did.
    failure: string | undefined;
}

// How many of a profile's downloads a window's state carries: the list's first screen, not the profile's whole history.
export const LISTED_DOWNLOADS = 20;

// The record as the wire has it.
export const wireDownload = (record: DownloadRecord): BrowserDownload => ({
    id: record.id,
    name: record.name,
    url: record.url,
    state: record.state,
    receivedBytes: record.receivedBytes,
    ...opt("totalBytes", record.totalBytes),
    startedAt: record.startedAt,
    ...opt("finishedAt", record.finishedAt),
});

export interface DownloadTracker {
    readonly add: (record: DownloadRecord) => void;
    readonly get: (id: string) => DownloadRecord | undefined;
    // Changes one record in place and tells the profile's windows.
    readonly update: (id: string, change: (record: DownloadRecord) => void) => DownloadRecord | undefined;
    readonly remove: (id: string) => DownloadRecord | undefined;
    // Newest first; one profile's, or every profile's.
    readonly list: (profile?: string) => DownloadRecord[];
}

// `changed` hears which profile's list moved. Progress arrives many times a second on a fast link; it is told at most
// every `throttleMs` per profile, and a finish, a new download or a removal at once.
export const createDownloadTracker = (changed: (profile: string) => void, throttleMs = 250): DownloadTracker => {
    const records = new Map<string, DownloadRecord>();
    const told = new Map<string, number>();
    const pending = new Map<string, ReturnType<typeof setTimeout>>();
    const tellNow = (profile: string): void => {
        clearTimeout(pending.get(profile));
        pending.delete(profile);
        told.set(profile, Date.now());
        changed(profile);
    };
    const tellSoon = (profile: string): void => {
        if (pending.has(profile)) {
            return;
        }
        const wait = Math.max(0, (told.get(profile) ?? 0) + throttleMs - Date.now());
        if (wait === 0) {
            tellNow(profile);
            return;
        }
        pending.set(
            profile,
            setTimeout(() => tellNow(profile), wait),
        );
    };
    return {
        add: (record) => {
            records.set(record.id, record);
            tellNow(record.profile);
        },
        get: (id) => records.get(id),
        update: (id, change) => {
            const record = records.get(id);
            if (record === undefined) {
                return undefined;
            }
            const before = record.state;
            change(record);
            if (record.state !== before) {
                tellNow(record.profile);
            } else {
                tellSoon(record.profile);
            }
            return record;
        },
        remove: (id) => {
            const record = records.get(id);
            if (record !== undefined) {
                records.delete(id);
                tellNow(record.profile);
            }
            return record;
        },
        list: (profile) =>
            [...records.values()].filter((record) => profile === undefined || record.profile === profile).toSorted((left, right) => right.startedAt - left.startedAt),
    };
};
