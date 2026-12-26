import { forgetTurnWaits, noteTurnWait, turnWaitsSince } from "./turn-waits.js";

test("a turn takes what was noted for its conversation since it started, by kind, and older notes are forgotten", () => {
    noteTurnWait("tw-1", "memory", 30_000, 1_000);
    noteTurnWait("tw-1", "memory", 5_000, 10_000);
    noteTurnWait("tw-1", "callHooks", 40, 11_000);
    noteTurnWait("tw-1", "turnHooks", 900, 12_000);
    noteTurnWait("tw-2", "memory", 7_000, 12_000);
    // A wait of no time is not a note.
    noteTurnWait("tw-1", "memory", 0, 12_000);
    expect(turnWaitsSince("tw-1", 5_000)).toEqual({ memory: 5_000, callHooks: 40, turnHooks: 900 });
    // The one before the turn started belonged to an earlier turn, and is gone once a later one asked.
    expect(turnWaitsSince("tw-1", 0)).toEqual({ memory: 5_000, callHooks: 40, turnHooks: 900 });
    expect(turnWaitsSince("tw-2", 0)).toEqual({ memory: 7_000, callHooks: 0, turnHooks: 0 });
    expect(turnWaitsSince("tw-3", 0)).toEqual({ memory: 0, callHooks: 0, turnHooks: 0 });
});

test("a run's end forgets its conversation's notes and nobody else's", () => {
    noteTurnWait("tw-4", "callHooks", 40, 1_000);
    noteTurnWait("tw-5", "callHooks", 60, 1_000);
    forgetTurnWaits("tw-4");
    expect(turnWaitsSince("tw-4", 0)).toEqual({ memory: 0, callHooks: 0, turnHooks: 0 });
    expect(turnWaitsSince("tw-5", 0)).toEqual({ memory: 0, callHooks: 60, turnHooks: 0 });
});
