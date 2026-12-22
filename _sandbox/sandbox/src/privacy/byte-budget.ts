// A map of values kept while they fit a budget of bytes, the least recently used dropped first: what the shield remembers
// of the text it masked (masker.ts, gateway/sent-forms.ts).

export interface ByteBudgeted<V> {
    /** The value kept under `key`, which is now the most recently used. */
    readonly get: (key: string) => V | undefined;
    readonly set: (key: string, value: V) => void;
}

// What an entry costs beside its value: its key (a hash in text), its object and its place in the map.
const ENTRY_BYTES = 160;

const PAST_LATIN1 = /[^\u0000-\u00ff]/u;

/** What V8 holds a string in: a byte a character, two once any is past Latin-1, as every token's brackets are. */
export const stringBytes = (text: string): number => (PAST_LATIN1.test(text) ? text.length * 2 : text.length);

export const byteBudgeted = <V>(budget: number, bytesOf: (value: V) => number): ByteBudgeted<V> => {
    const entries = new Map<string, { readonly value: V; readonly bytes: number }>();
    let total = 0;
    const drop = (key: string): void => {
        total -= entries.get(key)?.bytes ?? 0;
        entries.delete(key);
    };
    return {
        get: (key) => {
            const hit = entries.get(key);
            if (hit !== undefined) {
                // Re-inserted, so the order of the map is the order of last use.
                entries.delete(key);
                entries.set(key, hit);
            }
            return hit?.value;
        },
        set: (key, value) => {
            drop(key);
            const bytes = ENTRY_BYTES + bytesOf(value);
            entries.set(key, { value, bytes });
            total += bytes;
            for (const oldest of entries.keys()) {
                if (total <= budget) {
                    break;
                }
                drop(oldest);
            }
        },
    };
};
