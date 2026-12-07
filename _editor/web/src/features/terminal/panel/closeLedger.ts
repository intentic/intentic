import { sandboxValue } from "@intentic/extension-api";
import { pruneTerminalMeta } from "../../../models/terminal/terminalMeta";

// THE UNDO WINDOW OF A CLOSED TAB, as this browser keeps it. A close takes the tab off the strip at once and ends its
// session only at a deadline (the daemon's `closeAt` for the sandbox's own, this browser's timer for a computer's:
// deviceTerminals.ts), so a busy terminal closes on one press with Undo afterwards in place of a question. Until a
// little past that deadline every relist leaves the tab out, so a list read before the close landed cannot put it back.
// Per sandbox: an Undo after a switch finds nothing held, and the old sandbox ends its session on time.

// How long past its deadline a tab stays out of lists: ending a session takes a moment, and a list read meanwhile may
// still name it.
const LINGER_MS = 5_000;

export interface ClosingLedger {
    // Holds `name` closed until `until` (epoch ms); holding it again moves the deadline.
    readonly hold: (name: string, until: number) => void;
    // Takes a close back while its window is open: true then, false once it has lapsed or was never held.
    readonly release: (name: string, now: number) => boolean;
    // Whether a list read at `now` leaves `name` out.
    readonly hides: (name: string, now: number) => boolean;
}

export const closingLedger = (): ClosingLedger => {
    const deadlines = new Map<string, number>();
    return {
        hold: (name, until) => {
            deadlines.set(name, until);
        },
        release: (name, now) => {
            const until = deadlines.get(name);
            deadlines.delete(name);
            return until !== undefined && now < until;
        },
        hides: (name, now) => {
            const until = deadlines.get(name);
            if (until !== undefined && now >= until + LINGER_MS) {
                deadlines.delete(name);
                return false;
            }
            return until !== undefined;
        },
    };
};

// This browser's ledger for the active sandbox, shared by every panel instance (docked, or in a window of its own).
export const closingTabs = sandboxValue(closingLedger);

/**
 * A landed list less the tabs closed moments ago, whatever a list read before the close landed says; their names and
 * colours are spared the prune, for an Undo.
 */
export const unclosed = <T extends { readonly name: string }>(listed: readonly T[], now = Date.now()): T[] => {
    const ledger = closingTabs.value;
    const named = new Set(listed.map((tab) => tab.name));
    pruneTerminalMeta((name) => named.has(name) || ledger.hides(name, now));
    return listed.filter((tab) => !ledger.hides(tab.name, now));
};
