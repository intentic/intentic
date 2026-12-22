/* WHICH SNAPSHOTS STAY. A handful of the newest, so the last few turns can each be undone; the newest of each hour for
 * a day and of each day for a week, so a mistake noticed late still has a point before it; and all of them under a size
 * cap, past which the oldest go first. The newest is never dropped, whatever its size: it is the one a turn in flight
 * may need. Size is counted the way the disk counts it: a file several snapshots share once, by its inode. */

export interface RetentionPolicy {
    readonly recent: number;
    readonly hourlyHours: number;
    readonly dailyDays: number;
    readonly maxBytes: number;
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export const DEFAULT_RETENTION: RetentionPolicy = { recent: 10, hourlyHours: 24, dailyDays: 7, maxBytes: 2 * 1024 ** 3 };

export interface RetainedSnapshot {
    readonly id: string;
    readonly takenAt: number;
    // Each stored file's inode and size; a folder or link among them is 0 of both.
    readonly files: readonly { readonly ino: number; readonly size: number }[];
}

export interface RetentionPlan {
    // Newest first.
    readonly keep: readonly string[];
    readonly drop: readonly string[];
    // What the kept ones use together.
    readonly bytes: number;
}

export const uniqueBytes = (snapshots: readonly RetainedSnapshot[]): number => {
    const sizes = new Map<number, number>();
    for (const snapshot of snapshots) {
        for (const file of snapshot.files) {
            sizes.set(file.ino, file.size);
        }
    }
    let total = 0;
    for (const size of sizes.values()) {
        total += size;
    }
    return total;
};

// The newest snapshot in each `bucketMs` slot within `windowMs` of now.
const newestPerSlot = (newestFirst: readonly RetainedSnapshot[], now: number, bucketMs: number, windowMs: number): Set<string> => {
    const seen = new Set<number>();
    const picked = new Set<string>();
    for (const snapshot of newestFirst) {
        if (now - snapshot.takenAt >= windowMs) {
            break;
        }
        const slot = Math.floor(snapshot.takenAt / bucketMs);
        if (!seen.has(slot)) {
            seen.add(slot);
            picked.add(snapshot.id);
        }
    }
    return picked;
};

export const planRetention = (snapshots: readonly RetainedSnapshot[], now: number, policy: RetentionPolicy = DEFAULT_RETENTION): RetentionPlan => {
    const newestFirst = snapshots.toSorted((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? 1 : -1));
    const wanted = new Set([
        ...newestFirst.slice(0, Math.max(1, policy.recent)).map((snapshot) => snapshot.id),
        ...newestPerSlot(newestFirst, now, HOUR_MS, policy.hourlyHours * HOUR_MS),
        ...newestPerSlot(newestFirst, now, DAY_MS, policy.dailyDays * DAY_MS),
    ]);
    const kept = newestFirst.filter((snapshot) => wanted.has(snapshot.id));
    let bytes = uniqueBytes(kept);
    while (bytes > policy.maxBytes && kept.length > 1) {
        kept.pop();
        bytes = uniqueBytes(kept);
    }
    const keep = new Set(kept.map((snapshot) => snapshot.id));
    return { keep: [...keep], drop: newestFirst.filter((snapshot) => !keep.has(snapshot.id)).map((snapshot) => snapshot.id), bytes };
};
