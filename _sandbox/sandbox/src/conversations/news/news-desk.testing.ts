import type { NewsDeskDeps } from "./news-desk.js";

export interface DeskClock extends Required<Pick<NewsDeskDeps, "now" | "wake">> {
    /** Lets this long go by, with every reading of the desk that falls due in it. */
    readonly pass: (ms: number) => Promise<void>;
    /** Whether the desk is owed a reading. */
    readonly armed: () => boolean;
}

/** A news desk's clock, moved by hand: what a suite lets an ending stand by, rather than wait it out. */
export const deskClock = (from: number): DeskClock => {
    let at = from;
    let due: { readonly at: number; readonly run: () => void } | undefined;
    return {
        now: () => at,
        wake: (afterMs, run) => {
            const armed = { at: at + afterMs, run };
            due = armed;
            return () => {
                due = due === armed ? undefined : due;
            };
        },
        // The reading writes before it tells, so each run is let finish before the clock goes on.
        pass: async (ms) => {
            const until = at + ms;
            while (due !== undefined && due.at <= until) {
                const { at: when, run } = due;
                due = undefined;
                at = Math.max(at, when);
                run();
                await new Promise((resolve) => setImmediate(resolve));
            }
            at = until;
        },
        armed: () => due !== undefined,
    };
};
