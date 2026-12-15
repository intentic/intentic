import { ON_TIME_LEASE_GRACE_MS } from "../../workload/leases/agent-leases.js";

/* HOW LONG A FIRE WAITS FOR MEMORY (2026-12-15, x-grow). A fire waited the door's ten minutes, like any background turn,
   and was then turned away with nothing filed to send it later: the slot was simply gone, three hours until the next.
   An automation's worth is its timing, so a fire waits for room as long as it is still the fire it was: until shortly
   before its own next slot (that one is the run, not this one late), and never more than an hour, past which a run is
   no longer the one its schedule meant. A fire no clock drives (a watch, a listener, a webhook) waits the hour. */
export const FIRE_ROOM_WAIT_MAX_MS = 60 * 60_000;
// How far ahead of its next slot a fire stops waiting, so the two never run back to back.
const NEXT_SLOT_MARGIN_MS = 60_000;

/** When a fire at `firedAt` stops waiting for memory, given its schedule's next run after it (if any). */
export const fireLatestAt = (firedAt: number, nextRun: number | undefined): number => {
    const cap = firedAt + FIRE_ROOM_WAIT_MAX_MS;
    if (nextRun === undefined || nextRun <= firedAt) {
        return cap;
    }
    // A schedule tighter than the leases' grace still gets the grace: past it, only real memory holds the fire.
    return Math.max(firedAt + ON_TIME_LEASE_GRACE_MS, Math.min(cap, nextRun - NEXT_SLOT_MARGIN_MS));
};
