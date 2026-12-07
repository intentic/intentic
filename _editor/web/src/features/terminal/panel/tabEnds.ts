import type { TerminalSession } from "../terminalSession";
import { UNDO_MS } from "../../../models/terminal/terminalsQuery";
import { closingTabs } from "./closeLedger";
import { noteForceQuit } from "./terminalStops";

// HOW A TAB'S WORK ENDS, beside useTerminal's tab state. A close asks nothing: the tab leaves the strip at once and its
// session is ended only once the undo window passes (closeLedger.ts), so the receipt's Undo brings it back still
// running, its screen repainted by the far end on reattach. After a Ctrl+C the program is slow to honour, Force quit
// kills what runs in front and keeps the shell (terminalStops.ts holds what the pill says meanwhile).

export interface EndingSource {
    // Ends a session now (a restart's old shell). Resolves once the shared list has settled; never rejects, since a
    // failed kill is the source's to reconcile.
    readonly kill?: (name: string) => Promise<void>;
    // Closes with a way back: off every list now, what it runs left running, and ended by the source at the deadline it
    // answers (epoch ms) unless `reopen` comes first. Rejects when refused, and the tab comes back. Absent, a close is
    // the kill, with no way back.
    readonly close?: (name: string) => Promise<number>;
    // Takes a close back: true while the source still held the session, false once it has been ended.
    readonly reopen?: (name: string) => Promise<boolean>;
    // Kills what a session runs in front, its shell kept, for a tab whose door cannot say so on its own socket.
    readonly forceQuit?: (name: string) => Promise<void>;
}

export interface TabEnds {
    // Closes sessions, one or a whole selection, with no question; answers the ones `reopenTabs` can bring back. A
    // process's log view only hides, since stopping the process is the popover's job.
    readonly closeTabs?: (names: string[]) => string[];
    // Takes closes back while their window is open; answers the ones that came back, relisted.
    readonly reopenTabs?: (names: string[]) => Promise<string[]>;
    // Kills what a tab runs in front after a Ctrl+C it is slow to honour; its shell stays.
    readonly forceQuit?: (name: string) => void;
}

export interface TabEndsHost {
    readonly source: EndingSource & Required<Pick<EndingSource, `kill`>>;
    // Drops a tab's client state and refocuses; `closing` keeps what the source holds of it (a computer's tab), for Undo.
    readonly endSession: (name: string, closing?: boolean) => void;
    readonly refresh: () => Promise<void>;
    // The process log views open as tabs.
    readonly viewing: ReadonlySet<string>;
    readonly sessionOf: (name: string) => Pick<TerminalSession, `door`> | undefined;
}

export const tabEnds = ({ source, endSession, refresh, viewing, sessionOf }: TabEndsHost): Required<TabEnds> => {
    // A relist that fails leaves the strip as it stands; the next list event mends it.
    const relist = async (): Promise<void> => {
        try {
            await refresh();
        } catch (error) {
            console.warn(`terminal: relist failed`, error);
        }
    };

    // Held out of every list from the press, before the source has answered its own deadline; a refused close lets the
    // tab back on the next list.
    const closeOne = async (name: string): Promise<void> => {
        const ledger = closingTabs.value;
        if (source.close === undefined) {
            ledger.hold(name, Date.now());
            await source.kill(name);
            return;
        }
        ledger.hold(name, Date.now() + UNDO_MS);
        try {
            ledger.hold(name, await source.close(name));
        } catch (error) {
            console.error(`terminal ${name}: close failed`, error);
            ledger.release(name, Date.now());
            await relist();
        }
    };

    const closeTabs = (names: string[]): string[] => {
        const closed = names.filter((name) => !viewing.has(name));
        for (const name of names) {
            const session = !viewing.has(name);
            if (session) {
                void closeOne(name);
            }
            endSession(name, session && source.close !== undefined);
        }
        return source.close === undefined ? [] : closed;
    };

    // One close taken back at the source; a refusal is logged, and the session ends at its deadline as it would have.
    const reopenOne = async (name: string): Promise<boolean> => {
        try {
            return (await source.reopen?.(name)) === true;
        } catch (error) {
            console.error(`terminal ${name}: reopen failed`, error);
            return false;
        }
    };

    const reopenTabs = async (names: string[]): Promise<string[]> => {
        const ledger = closingTabs.value;
        const now = Date.now();
        const held = names.filter((name) => ledger.release(name, now));
        const answers = await Promise.all(held.map(reopenOne));
        const back = held.filter((_, at) => answers[at] === true);
        if (back.length > 0) {
            await relist();
        }
        return back;
    };

    const quitAtSource = async (name: string): Promise<void> => {
        try {
            await source.forceQuit?.(name);
        } catch (error) {
            console.error(`terminal ${name}: force quit failed`, error);
        }
    };

    // Said on the tab's own socket where its far end takes it there (a computer's terminal), else asked of the source.
    const forceQuit = (name: string): void => {
        noteForceQuit(name);
        const door = sessionOf(name)?.door;
        if (door?.forceQuit === undefined) {
            void quitAtSource(name);
            return;
        }
        door.forceQuit();
    };

    return { closeTabs, reopenTabs, forceQuit };
};
