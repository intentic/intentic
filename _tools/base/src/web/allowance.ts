// An allowance per key: so many at once, then one more each `everyMs`. In memory, per process. For a limit that must reopen
// soon: a window of so many shuts until its oldest arrival leaves it, this one opens again after `everyMs`. Kept as the
// time each key's allowance will be whole again, so an entry is one number.

// Keys can be a stranger's to choose, so their total is bounded.
const MAX_KEYS_DEFAULT = 10_000;

export interface Allowance {
    // Whether `key` has one left at `now`; nothing is spent by asking.
    readonly left: (key: string, now: number) => boolean;
    // Spends one if there is one, and says whether there was.
    readonly spend: (key: string, now: number) => boolean;
    readonly size: () => number;
}

export const allowance = (atOnce: number, everyMs: number, maxKeys = MAX_KEYS_DEFAULT): Allowance => {
    // Least recently spent first: a key is taken out before it is put back.
    const wholeAt = new Map<string, number>();
    let nextSweepAt = 0;
    const sweep = (now: number): void => {
        for (const [key, at] of wholeAt) {
            if (at <= now) {
                wholeAt.delete(key);
            }
        }
        nextSweepAt = now + atOnce * everyMs;
    };
    const left = (key: string, now: number): boolean => Math.max(wholeAt.get(key) ?? 0, now) - now <= (atOnce - 1) * everyMs;
    return {
        left,
        spend: (key, now) => {
            if (!left(key, now)) {
                return false;
            }
            if (now >= nextSweepAt) {
                sweep(now);
            }
            const at = Math.max(wholeAt.get(key) ?? 0, now) + everyMs;
            wholeAt.delete(key);
            if (wholeAt.size >= maxKeys) {
                // The key spent from longest ago, whose allowance is the nearest to whole.
                for (const oldest of wholeAt.keys()) {
                    wholeAt.delete(oldest);
                    break;
                }
            }
            wholeAt.set(key, at);
            return true;
        },
        size: () => wholeAt.size,
    };
};
