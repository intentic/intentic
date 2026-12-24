import { BoundedMap } from "@intentic/base/held";

/* WHETHER A TURN'S REQUEST HAS LEFT FOR ITS PROVIDER, and the one chance to call it back before it does (2026-12-24). A
   turn is prepared for seconds before anything of it goes out: its checkout, its preflight, its plan, its runtime's own
   start. Until then a stop can undo it whole, with nothing spent, and whoever is watching can be told so. Decided once
   and in one synchronous step, whichever side asks first: a request about to go asks `leave`, a stop asks `callBack`,
   and the one that comes second is answered no. */

// The runs called back, by id: their runtimes may still be winding down after a newer run has taken the conversation, and
// a request one of them sends then must not go either (leavesFor).
const REMEMBERED = 256;
const calledBackRuns = new BoundedMap<string, true>(REMEMBERED);

export class Departure {
    private at: "here" | "gone" | "called-back" | "over" = "here";
    private readonly undoing: (() => unknown)[] = [];
    private tell: (gone: boolean) => void = () => undefined;
    /** Resolves true as the request leaves, false once it never will: called back, or the turn over without one. */
    readonly gone = new Promise<boolean>((resolve) => {
        this.tell = resolve;
    });

    constructor(
        private readonly run: string,
        // Hears it leave (true) or be called back (false), for whoever is watching the turn.
        private readonly decided: (gone: boolean) => void,
    ) {}

    get here(): boolean {
        return this.at === "here";
    }

    get calledBack(): boolean {
        return this.at === "called-back";
    }

    /** The request is about to go, or the turn does what cannot be undone. False when it was called back: it must not. */
    leave(): boolean {
        if (this.left()) {
            this.decided(true);
        }
        return this.at !== "called-back";
    }

    /** Its request is known to have left, by what followers see for themselves (an answer), so none is told of it. */
    left(): boolean {
        if (this.at !== "here") {
            return false;
        }
        this.at = "gone";
        this.tell(true);
        return true;
    }

    /** Calls the turn back, or finds it called back already; false when its request has left, or it is over. */
    callBack(): boolean {
        if (this.at === "here") {
            this.at = "called-back";
            calledBackRuns.set(this.run, true);
            this.tell(false);
            this.decided(false);
        }
        return this.at === "called-back";
    }

    /** The turn has ended, whatever it got to: nothing of it can leave any more. */
    over(): void {
        if (this.at === "here") {
            this.at = "over";
            this.tell(false);
        }
    }

    /** What preparing the turn changed that a call back puts as it was; run newest first, once the turn has unwound. */
    whenCalledBack(undo: () => unknown): void {
        this.undoing.push(undo);
    }

    /** Puts back what preparing the turn changed, where it was called back; nothing for any other turn. */
    async undo(failed: (error: unknown) => void): Promise<void> {
        for (const undo of this.calledBack ? this.undoing.splice(0).toReversed() : []) {
            try {
                await undo();
            } catch (error) {
                failed(error);
            }
        }
    }
}

/** Whether a request of `run` may go to its provider, noted as its leaving; `live` is the conversation's run now. */
export const leavesFor = (run: string, live: { readonly id: string; readonly departure?: Departure | undefined } | undefined): boolean =>
    live?.id === run ? (live.departure?.leave() ?? true) : !calledBackRuns.has(run);
