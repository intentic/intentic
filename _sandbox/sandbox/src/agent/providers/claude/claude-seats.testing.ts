import type { ClaudeSeatStore, SeatRefusal } from "./claude-seats.js";

// Not part of the build.

/** A seat store over a record the test holds and reads back: refuse and clear write into it. */
export const memorySeats = (seats: Record<string, SeatRefusal>): ClaudeSeatStore => ({
    read: async () => ({ ...seats }),
    refuse: async (id, reason) => {
        seats[id] ??= { at: Date.now(), reason };
    },
    clear: async (id) => {
        delete seats[id];
    },
});
