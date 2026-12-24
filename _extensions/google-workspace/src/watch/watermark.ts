import { readFile } from "node:fs/promises";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import { join } from "node:path";

// How far the watcher has read, kept on disk per connection. Without it a restart either replays the inbox or silently
// skips what arrived while down. A missing or corrupt file re-baselines: dispatches nothing and starts from now, since a
// flood is worse than a gap the owner can see. A read that failed throws: the baseline would be written over it.

export interface Watermark {
    // Gmail's own cursor; everything since it is what the account hasn't been told about.
    readonly historyId?: string;
    // Mail after that cursor already told, while the rest of its batch is still owed (catchUp).
    readonly told?: readonly string[];
    // Calendar has no cursor: event id to its start, kept only while still inside a polling window.
    readonly announced?: Readonly<Record<string, string>>;
}

// Under the extension's own state directory, one directory per connection; a card id's characters are made filename-safe.
export const watermarkPath = (stateDir: string, name: string): string => join(stateDir, name.replaceAll(/[^a-zA-Z0-9._-]/g, "_"), "watch.json");

// A corrupt file is reported through `onUnreadable`; fields of the wrong type are dropped one by one, as a loose read.
export const readWatermark = async (path: string, onUnreadable: (detail: string) => void): Promise<Watermark> => {
    const raw = await readFile(path, "utf8").catch(undefinedIfMissing);
    if (raw === undefined) {
        return {};
    }
    let parsed: Watermark | null;
    try {
        parsed = JSON.parse(raw) as Watermark | null;
    } catch (error) {
        onUnreadable(`not JSON: ${errorMessage(error)}`);
        return {};
    }
    if (typeof parsed !== "object" || parsed === null) {
        onUnreadable("not a watermark: the file holds no object");
        return {};
    }
    return {
        ...(typeof parsed.historyId === "string" ? { historyId: parsed.historyId } : {}),
        ...(Array.isArray(parsed.told) ? { told: parsed.told.filter((id) => typeof id === "string") } : {}),
        ...(typeof parsed.announced === "object" && parsed.announced !== null ? { announced: parsed.announced } : {}),
    };
};

// Atomic: a crash mid-write must leave the previous mark, not a torn one.
export const writeWatermark = async (path: string, mark: Watermark): Promise<void> => await writeFileAtomic(path, JSON.stringify(mark));

// Forgets announced events once their start is well behind any window that could resurface them; unpruned this map is
// the only unbounded growth in the watcher.
export const pruneAnnounced = (announced: Readonly<Record<string, string>>, now: number, keepMs: number): Record<string, string> =>
    Object.fromEntries(Object.entries(announced).filter(([, start]) => now - new Date(start).getTime() < keepMs));
