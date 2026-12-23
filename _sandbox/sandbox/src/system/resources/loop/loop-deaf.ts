/* HOW LONG THIS PROCESS COULD NOT LISTEN (2026-12-23). A machine short of memory holds the event loop still for minutes
   (184 s on 2026-12-22, eleven stalls and about nine minutes of the seventeen before it), and a host that sleeps stops it
   whole. Whatever a turn's loop sent meanwhile sits unread, and on waking Node runs the timers that fell due before it
   reads any input: a silence limit read as wall time then ends turns for a silence nobody was there to hear, two of them
   in the same millisecond that night. So the loop watchdog says here each time it ticks (loop-watchdog.ts), and what
   waits on silence leaves this time out (runtimes/decorators/turn-watchdog.ts).
   Read live rather than told by a listener: the timer that asks may run before the watchdog's own late tick does. */

// A tick late by less is ordinary timer slip.
const DEAF_FROM_MS = 1_500;

let armed: { readonly at: number; readonly forMs: number } | undefined;
let total = 0;

const overdueMs = (): number => {
    const lateMs = armed === undefined ? 0 : Date.now() - armed.at - armed.forMs;
    return lateMs >= DEAF_FROM_MS ? lateMs : 0;
};

/** The loop watchdog ticked and looks again in `nextMs`; undefined once it stops, after which nothing is counted. */
export const loopTicked = (nextMs: number | undefined): void => {
    total += overdueMs();
    armed = nextMs === undefined ? undefined : { at: Date.now(), forMs: nextMs };
};

/** Milliseconds since the daemon started in which it could not listen, a stall it is only now coming out of included. */
export const loopDeafMs = (): number => total + overdueMs();
