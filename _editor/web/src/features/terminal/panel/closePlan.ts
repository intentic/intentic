import { t } from "@intentic/ui/i18n";
import { KINDS } from "../../../models/terminal/terminalMeta";
import type { TerminalTab } from "../useTerminal";

// What closing terminals says. A close asks nothing first: it takes the tabs off the strip at once and ends their
// sessions a few seconds later unless taken back (closeLedger.ts), and the receipt it raises names what went, with Undo.
// `command`, never `running`, says busy: a user's shell is always running.

// A session with work in it; a process tab's × closes a view, not a session, so it is never busy.
export const hasWork = (tab: TerminalTab | undefined): boolean => tab !== undefined && !KINDS[tab.kind].logs && tab.command !== undefined;

/** The sessions among `names` a close ends, in strip order; a process's log view only hides, so it is none of them. */
export const sessionsIn = (order: readonly TerminalTab[], names: readonly string[]): TerminalTab[] =>
    order.filter((tab) => names.includes(tab.name) && !KINDS[tab.kind].logs);

// A command can be long; the receipt is one line.
const WHAT_CHARS = 40;

/** The receipt's sentence: what the one terminal ran, else what its pill calls it; how many, for several. */
export const closedTitle = (closed: readonly TerminalTab[], called: (tab: TerminalTab) => string): string => {
    const [only] = closed;
    if (closed.length === 1 && only !== undefined) {
        return t(`terminal.closePlan.closedOne`, { what: (only.command ?? called(only)).slice(0, WHAT_CHARS) });
    }
    return t(`terminal.closePlan.closedMany`, { count: closed.length }, closed.length);
};
