import { ONE_SHOT_OWNER } from "../../../seams/workload-stamp.js";
import type { ScannedProcess } from "../../resources/process-scan.js";
import { DEADLINE_SLACK_MS } from "../generation-sweep.js";

/* WHEN THE REAPER LOOKS AGAIN (2026-12-07). It looked every minute whatever there was, listing tmux twice each time: 120
   processes an idle hour on a sandbox holding nothing to reap. Now a pass runs on the events that make something
   reapable (a run beginning or settling, tmux saying a session, pane or client changed, an archive or discard), and the
   next is due only for what the last one left on a clock of its own, which no event announces coming due:
   - a minute on, as before, while work is in flight (what it starts announces nothing: a browser, a detached process),
     a session of an agent's is left (its idle and stop clocks), a browser runs, a leftover waits out its grace or a
     forced reap's survivors their SIGKILL, a one-shot helper of its group runs (its parent may die unannounced), or a holder outside
     tmux (a dev preview, whose idle stop rides the pass);
   - at the soonest instant one is due, for a detached child's deadline and a young process an untagged pane shields;
   - never, on a sandbox holding none of these. */

// What one pass left behind, as the clock reads it.
export interface PassLeft {
    // Something above that keeps the minute's look.
    readonly held: boolean;
    // The soonest instant something comes due, when one does.
    readonly dueAt: number | undefined;
}

export const NOTHING_LEFT: PassLeft = { held: false, dueAt: undefined };

const soonest = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined ? b : b === undefined ? a : Math.min(a, b));

/** Two passes' worth (or a pass's parts) as one: held if either is, due at the sooner. */
export const bothLeft = (a: PassLeft, b: PassLeft): PassLeft => ({ held: a.held || b.held, dueAt: soonest(a.dueAt, b.dueAt) });

/**
 * What the scanned processes leave on a clock: a one-shot helper in the daemon's process group, the only kind the sweep
 * can reap, holds the minute; a detached child anywhere is due past its deadline, which the sweep ends whoever started it.
 */
export const processesLeft = (scanned: readonly Pick<ScannedProcess, "owner" | "pgrp" | "stamps">[], group: number): PassLeft => {
    let dueAt: number | undefined;
    let held = false;
    for (const { owner, pgrp, stamps } of scanned) {
        held ||= owner === ONE_SHOT_OWNER && pgrp === group;
        if (stamps?.deadlineAt !== undefined && stamps.detached !== undefined) {
            dueAt = soonest(dueAt, stamps.deadlineAt + DEADLINE_SLACK_MS + 1);
        }
    }
    return { held, dueAt };
};

/** When the next pass is due: a minute on while anything holds, else the soonest due instant, else never. */
export const nextPassAt = (left: PassLeft, now: number, everyMs: number): number | undefined =>
    soonest(left.held ? now + everyMs : undefined, left.dueAt === undefined ? undefined : Math.max(left.dueAt, now));

export interface PassClock {
    /** The next pass at `at`, replacing any armed; none when undefined. */
    readonly set: (at: number | undefined) => void;
    /** The next pass no later than `at`: an armed one due by then stands. */
    readonly sooner: (at: number) => void;
    readonly stop: () => void;
}

export const createPassClock = (run: () => void): PassClock => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let armedFor: number | undefined;
    const clear = (): void => {
        clearTimeout(timer);
        timer = undefined;
        armedFor = undefined;
    };
    const set = (at: number | undefined): void => {
        clear();
        if (at === undefined) {
            return;
        }
        armedFor = at;
        // allow(product-polling): armed only for what a pass left on a clock of its own (work in flight, an agent's session, a browser, a leftover in its grace, a deadline), none of which announces coming due; on a sandbox holding none it is not armed.
        timer = setTimeout(() => {
            clear();
            run();
        }, Math.max(0, at - Date.now()));
        // The reaper must never be what keeps the daemon alive.
        timer.unref();
    };
    return {
        set,
        sooner: (at) => {
            if (armedFor === undefined || at < armedFor) {
                set(at);
            }
        },
        stop: clear,
    };
};

/** The passes that changes ask for, at most one every `spacingMs`. */
export interface SpacedPasses {
    /** A pass is beginning: what changed until now, it sees. */
    readonly began: () => void;
    /** Something changed: a pass now, or once the last one is `spacingMs` old. */
    readonly changed: () => void;
    readonly ended: () => void;
    /** When the next pass is due, given the instant the last one left: sooner if something changed while it ran. */
    readonly nextAt: (at: number | undefined) => number | undefined;
}

// The first change after a quiet spell is looked at at once, and the last of a burst when the spacing is up: none goes unseen.
export const spacedPasses = (clock: PassClock, spacingMs: number, run: () => void): SpacedPasses => {
    let beganAt = Number.NEGATIVE_INFINITY;
    let running = false;
    let missed = false;
    return {
        began: () => {
            beganAt = Date.now();
            running = true;
            missed = false;
        },
        changed: () => {
            if (running) {
                missed = true;
            } else if (Date.now() - beganAt >= spacingMs) {
                run();
            } else {
                clock.sooner(beganAt + spacingMs);
            }
        },
        ended: () => {
            running = false;
        },
        nextAt: (at) => (missed ? soonest(at, beganAt + spacingMs) : at),
    };
};
