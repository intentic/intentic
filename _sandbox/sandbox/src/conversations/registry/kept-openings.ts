import type { TurnQueue } from "../actor/conversation-queue.js";
import type { AgentsStore, PersistedAgent } from "./agents-store.js";

/* A CONVERSATION'S OPENING, ON DISK AHEAD OF THE CONVERSATION. Its first message is on its way for as long as its turn
   takes to be let in, and until that turn begins there is no conversation: no entry, no card, nothing a reader of the
   fleet finds. So the words' one place on disk is a row of their own making here, the entry a scheduled send would open
   with the words in its queue, which this process shows to nobody. A restart ahead of the turn loads it as it loads any
   entry, and sends what waits in it. The turn's own entry takes its place, or it goes with words that opened nothing. */

// Every change is written by the registry's own `persist`, in the one transaction that writes the entries.
export interface KeptOpenings {
    readonly keep: (opening: PersistedAgent) => void;
    // What waits for the conversation now, onto the row kept for it; nothing where none is.
    readonly queue: (id: string, queue: TurnQueue) => void;
    // Its row comes off the disk.
    readonly drop: (id: string) => void;
    // Its row is somebody else's from here: the entry just opened over it, or a removal of the whole conversation.
    readonly opened: (id: string) => void;
    readonly owing: () => boolean;
    readonly write: () => void;
    // The write committed; one that failed is owed to the next.
    readonly written: () => void;
}

export const keptOpenings = (store: Pick<AgentsStore, "has" | "remove" | "save">): KeptOpenings => {
    const rows = new Map<string, PersistedAgent>();
    // Changed since the last write: saved as it now stands in `rows`, or removed where it no longer does.
    const owed = new Set<string>();
    return {
        keep: (opening) => {
            // A row this process never loaded is one this build cannot read, kept as it was written (agents-store.ts load).
            if (rows.has(opening.id) || !store.has(opening.id)) {
                rows.set(opening.id, opening);
                owed.add(opening.id);
            }
        },
        queue: (id, queue) => {
            const row = rows.get(id);
            if (row !== undefined) {
                rows.set(id, { ...row, queue });
                owed.add(id);
            }
        },
        drop: (id) => {
            if (rows.delete(id)) {
                owed.add(id);
            }
        },
        opened: (id) => {
            rows.delete(id);
            owed.delete(id);
        },
        owing: () => owed.size > 0,
        write: () => {
            const kept = [...owed].flatMap((id) => rows.get(id) ?? []);
            if (kept.length > 0) {
                store.save(kept);
            }
            if (kept.length < owed.size) {
                store.remove([...owed].filter((id) => !rows.has(id)));
            }
        },
        written: () => owed.clear(),
    };
};
