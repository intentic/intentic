// WHAT A RUN DOES BEYOND ITSELF, declared once by its starter and read off the ledger by the surfaces that say so
// wherever the reader is: the machines it works on (their cards, their sandboxes' lines, the Connections tile:
// models/sandbox/devices/work/deviceWork.ts), and that it ends in a sandbox restarting (the sandbox's tile, the notification
// lane, the gate: models/sandbox/live/sandboxRestart.ts). The hub row a run marks is its starter's context (`hub`).

/** The machines a run works on, by the key their board cards go by (MachineRow.key). */
export interface MachineWork {
    /** Every machine it works on: a move's both ends. Each card turns; the run is counted once everywhere else. */
    readonly on: readonly string[];
    /** The sandboxes it acts on, so their lines turn on the board as their rows do on the page. */
    readonly sandboxes?: readonly string[];
    /** On a machine's own card, which already names the machine: "Stopping work-abc". Elsewhere the run's `what` names it. */
    readonly doing: string;
    /** The call to the machine is over and only its coming back is waited for: its card turns, its buttons are free. */
    readonly returning?: true;
}

/** What the silence means, in the two lines the lane and the gate both draw. */
export interface RestartQuiet {
    /** Names the restart and whose it is. Never a question: nothing here is being asked. */
    readonly title: string;
    /** How long it takes, what survives it, and that it repairs itself. */
    readonly detail: string;
}

/** That a run ends in a sandbox's container being replaced, and what its silence then means. */
export interface RestartEnding {
    /** Platform id of the sandbox it restarts, where that is not the one the run is stamped with. */
    readonly sandbox?: string;
    readonly quiet: RestartQuiet;
    /**
     * The run's task ends at the ask, and the restart it asked for is somebody else's to perform: a task that ended well
     * leaves the restart expected until the sandbox answers again. One that failed asked for nothing (RestartUnsettled
     * where it cannot tell).
     */
    readonly untilAnswered?: boolean;
    /**
     * Said from the press rather than from the silence, while the run goes. For a restart the reader asked for right
     * here whose machine takes a while before the sandbox actually drops (a recreate pulling and creating first):
     * without it the reader's press answers nothing for those seconds.
     */
    readonly fromPress?: boolean;
    /**
     * Finished on its side and held for the owner to let the restart happen, saying what it waits for ("Image built,
     * restart to apply"). A spinner reads as "nothing for you to do", which is exactly wrong while it waits on a press.
     */
    readonly waits?: string | undefined;
    /**
     * The restart cannot happen yet: the work is still being built, or is built and held at its gate. It runs, and the
     * tile says so, but it explains no silence. On 2026-12-22 a rebuild had been held for seven hours when the
     * platform's own dev server went down, and each drop of the tunnel was called "Restarting onto your new build".
     */
    readonly notYet?: boolean | undefined;
    /** What the run's follower (followReturn.ts) goes on from after a reload, as plain data; read back off the restart (operationRestarts.ts). */
    readonly follow?: object | undefined;
}

export interface RunFacts {
    readonly machines?: MachineWork | undefined;
    readonly endsInRestart?: RestartEnding | undefined;
}

/** A task that ended without knowing whether its restart happened: the restart stays expected until the sandbox answers. */
export class RestartUnsettled extends Error {}
