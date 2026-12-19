// ONE NOTICE ON A CARD AT A TIME: the composer's rule for the strips over its box (composerStrips.ts) carried to the
// lines a full card reports under its title. A card could say five things at once (it failed, its landed work was taken
// out, its last turn's work went where nobody lands it, what its land did in the owner's folder, how much disk its
// checkout holds), each its own line, and a card that should read at a glance read as a log. Now the one that matters
// most stands; the rest wait behind a quiet "2 more" at its end, which opens them on that card in the same order.
//
// THE ORDER, most pressing first, by what the reader has to do about it:
//
// | Notice     | What it says                                              | Why it ranks here                                   |
// | ---------- | --------------------------------------------------------- | --------------------------------------------------- |
// | `failure`  | Why its turn or its land stopped (CardFailure)           | It is stuck until somebody acts                     |
// | `away`     | Work it landed is no longer in the tree, and Land again  | The worst wrong to miss: the tree is missing part of it |
// | `reach`    | Its last turn put work where nobody will land it, and the clones' ways out | Work at risk, but not lost      |
// | `delivery` | What its land did in the owner's folder                  | A receipt, warm only when there is something to do  |
// | `disk`     | Its checkout holds more than a gigabyte                  | Housekeeping                                        |
//
// Not notices, and never folded: what the card is read for at a glance (title, standing, when, the facts line, where it
// came from, a loop's goal, the search's evidence) and its way forward (answer the permission, resolve, the owner's hold,
// retry, land), which are presses the card is there to ask for.

export const NOTICE_PRIORITY = [`failure`, `away`, `reach`, `delivery`, `disk`] as const;
export type CardNotice = (typeof NOTICE_PRIORITY)[number];

export interface NoticesDrawn {
    /** The notices drawn now: the most pressing one present, or all of them while the reader has opened the rest. */
    readonly drawn: ReadonlySet<CardNotice>;
    /** How many present notices wait behind the affordance; 0 draws none. */
    readonly folded: number;
}

/** Which of the present notices are drawn: the first by priority alone, or every one once opened. */
export const noticesDrawn = (present: Readonly<Record<CardNotice, boolean>>, open: boolean): NoticesDrawn => {
    const ranked = NOTICE_PRIORITY.filter((notice) => present[notice]);
    if (open || ranked.length <= 1) {
        return { drawn: new Set(ranked), folded: 0 };
    }
    return { drawn: new Set(ranked.slice(0, 1)), folded: ranked.length - 1 };
};
