/* HOW FAST ONE VISITOR MAY GO, beside the door's own minute for each caller, which counts an office behind one address as one
   caller and lets thirty messages a minute through. A visitor writes in bursts, so the first few go at once and the rest at
   the pace a person types; one over it is told when to come back, which its widget does by itself. */

export interface Pace {
    /** Spends one of `who`'s, and answers 0; or, with none left, the seconds until there is one. */
    readonly spend: (who: string, now: number) => number;
}

/** `burst` at once, then one every `everyMs`. */
export const pace = (burst: number, everyMs: number): Pace => {
    const held = new Map<string, { left: number; at: number }>();
    return {
        spend: (who, now) => {
            // Whoever has been quiet long enough to have it all back is nobody to remember.
            if (held.size > 5_000) {
                for (const [key, { left, at }] of held) {
                    if (left + (now - at) / everyMs >= burst) {
                        held.delete(key);
                    }
                }
            }
            const before = held.get(who) ?? { left: burst, at: now };
            const left = Math.min(burst, before.left + (now - before.at) / everyMs);
            if (left < 1) {
                held.set(who, { left, at: now });
                return Math.max(1, Math.ceil(((1 - left) * everyMs) / 1000));
            }
            held.set(who, { left: left - 1, at: now });
            return 0;
        },
    };
};

/** Who is writing right now, in memory: gone with the last word plus a little. */
export interface Writing {
    readonly say: (id: string, who: `visitor` | `team`, now: number) => void;
    readonly stop: (id: string, who: `visitor` | `team`) => void;
    readonly is: (id: string, who: `visitor` | `team`, now: number) => boolean;
}
export const writing = (forMs: number): Writing => {
    const until = new Map<string, number>();
    return {
        say: (id, who, now) => {
            if (until.size > 2_000) {
                for (const [key, end] of until) {
                    if (end <= now) {
                        until.delete(key);
                    }
                }
            }
            until.set(`${who} ${id}`, now + forMs);
        },
        stop: (id, who) => void until.delete(`${who} ${id}`),
        is: (id, who, now) => (until.get(`${who} ${id}`) ?? 0) > now,
    };
};
