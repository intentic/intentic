import type { Tip } from "@intentic/ui";

/** The usage column's one mark: everything it has to say that no bar draws, on one hover card. */
export interface CapacityMark {
    readonly tip: Tip;
    /** The card as one sentence, for the screen reader. */
    readonly spoken: string;
    /** Something on the card can't run or couldn't be re-read; otherwise it only lists providers with no limits to draw. */
    readonly warns: boolean;
    /** Readings the age beside it leaves out, drawn as a figure; 0 draws the mark alone. */
    readonly count: number;
}
