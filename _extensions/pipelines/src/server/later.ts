import type { Disposable } from "@intentic/extension-api";
import { orElse, type Repair, type Where } from "./repair.js";

/* WHAT MAIN'S REPAIR TRIES AGAIN LATER (2026-12-23): a fix agent set going again (main-fixer.ts), a run the CI runners
   failed re-run (runner-waits.ts). Each is promised to the sandbox (`api.work.at`), so a hosted one asleep is started again
   for it; both had been a timer of this process, which slept through its moment until somebody next visited. The moment is
   on file with whoever books it and booked again at the next activation. */

export interface Later {
    readonly label: string;
    readonly run: () => Promise<void>;
    // What the log says when the run throws, and of what.
    readonly failed: string;
    readonly where: Where;
}

export interface Bookings {
    /** Books what `key` is owed for `at`; one already booked for it is replaced. */
    readonly book: (repair: Pick<Repair, "at" | "logger">, key: string, at: number, later: Later) => void;
    readonly drop: (key: string) => void;
    readonly clear: () => void;
}

export const bookings = (): Bookings => {
    const booked = new Map<string, Disposable>();
    const drop = (key: string): void => {
        booked.get(key)?.dispose();
        booked.delete(key);
    };
    return {
        book: (repair, key, at, later) => {
            drop(key);
            booked.set(
                key,
                repair.at(at, later.label, async () => {
                    // Its run may book the key again, and that booking is not this one's to drop.
                    booked.delete(key);
                    await orElse(repair, later.run(), undefined, later.failed, later.where);
                }),
            );
        },
        drop,
        clear: () => {
            for (const key of [...booked.keys()]) {
                drop(key);
            }
        },
    };
};
