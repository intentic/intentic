// ONE STRIP OVER THE COMPOSER AT A TIME: the composerMore rule (../composerMore.ts: a control at its default waits in More)
// carried to the strips that stack above the box. Up to a dozen of them could stand there at once (a gate, the dock, the
// queue, an armed edit, a command's answer…), each its own card, and the box sank under them. Now the one that matters
// most stands alone against the box; the rest wait behind a quiet "2 more" over it, which opens them all above it in the
// same order, the least pressing furthest from the box.
//
// THE ORDER, most pressing first, by the question each strip answers for the reader at the box:
//
// | Strip     | What it is                                              | Why it ranks here                                          |
// | --------- | ------------------------------------------------------- | ---------------------------------------------------------- |
// | `edit`    | An armed edit of a sent message, and its way out        | The reader's own press: the box now means something else    |
// | `unsent`  | Nothing went out before a stop took the turn back       | The answer to the press that put these words back           |
// | `command` | What a `/` command the composer answered says back      | The answer to what the reader just typed                    |
// | `dock`    | The asks, the stopped turn's way on, its land (ChatDock) | What the agent waits on the reader for                      |
// | `gate`    | Whether this chat can send: account, shield, hours        | A send would be refused                                    |
// | `fresh`   | A fresh session's or a branch start's draft             | What the next send opens on                                 |
// | `queue`   | Messages waiting for the next turn                      | What goes in next, already the reader's                    |
// | `fleet`   | Another machine with room for a new chat               | An offer                                                    |
// | `status`  | What the runtime's extensions show while the turn runs  | A reading                                                   |
//
// What stands in the BOX's place is not a strip and is never folded: the subagent bar, a reader's read-only line, and the
// account refusal or wait that replaces the whole footer (ChatPane).

export const STRIP_PRIORITY = [`edit`, `unsent`, `command`, `dock`, `gate`, `fresh`, `queue`, `fleet`, `status`] as const;
export type ComposerStrip = (typeof STRIP_PRIORITY)[number];

/** Top to bottom on the page: the least pressing furthest from the box, so the one standing alone is always against it. */
export const STRIP_SEATS: readonly ComposerStrip[] = STRIP_PRIORITY.toReversed();

export interface StripsDrawn {
    /** The strips drawn now: the most pressing one present, or all of them while the reader has opened the rest. */
    readonly drawn: ReadonlySet<ComposerStrip>;
    /** How many present strips wait behind the affordance; 0 draws none. */
    readonly folded: number;
}

/** Which of the present strips are drawn: the first by priority alone, or every one once opened. */
export const stripsDrawn = (present: Iterable<ComposerStrip>, open: boolean): StripsDrawn => {
    const here = new Set(present);
    const ranked = STRIP_PRIORITY.filter((strip) => here.has(strip));
    if (open || ranked.length <= 1) {
        return { drawn: new Set(ranked), folded: 0 };
    }
    return { drawn: new Set(ranked.slice(0, 1)), folded: ranked.length - 1 };
};
