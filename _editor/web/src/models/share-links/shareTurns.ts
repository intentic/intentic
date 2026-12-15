import type { ShareTurn } from "@intentic/sandbox-contract/schemas/share";

// WHICH TURNS OF A CONVERSATION A SHARE CARRIES, as the Share dialog's list ticks them (ShareTurnPicker.vue). Every turn is
// ticked to begin with, and a draft that keeps them all names none (`undefined`), so a share of the whole conversation
// still takes the turns written after the dialog listed them. Pure: the list draws it, the tests read it.

/** The turns ticked: every one when the draft names none. */
export const pickedSet = (all: readonly ShareTurn[], picked: readonly string[] | undefined): ReadonlySet<string> =>
    new Set(picked ?? all.map((turn) => turn.id));

/** What the draft holds for a set ticked: none named when every turn is, else the ticked ones in the conversation's order. */
export const pickedOf = (all: readonly ShareTurn[], ticked: ReadonlySet<string>): string[] | undefined =>
    all.every((turn) => ticked.has(turn.id)) ? undefined : all.flatMap((turn) => (ticked.has(turn.id) ? [turn.id] : []));

/**
 * One box pressed, `on` being what it turns to. With `from` (the box pressed before it, as a Shift press has one) every
 * turn between the two, both included, turns the same way, as a file list's Shift-click does.
 */
export const tick = (all: readonly ShareTurn[], picked: readonly string[] | undefined, at: number, on: boolean, from?: number): string[] | undefined => {
    const ticked = new Set(pickedSet(all, picked));
    const [low, high] = from === undefined ? [at, at] : [Math.min(from, at), Math.max(from, at)];
    for (const turn of all.slice(low, high + 1)) {
        if (on) {
            ticked.add(turn.id);
        } else {
            ticked.delete(turn.id);
        }
    }
    return pickedOf(all, ticked);
};

/** Every turn, or none: the all-box's press. */
export const tickAll = (all: readonly ShareTurn[], on: boolean): string[] | undefined => (on || all.length === 0 ? undefined : []);
