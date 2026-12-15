import { ON_TIME_LEASE_GRACE_MS } from "../../workload/leases/agent-leases.js";
import { FIRE_ROOM_WAIT_MAX_MS, fireLatestAt } from "./fire-due.js";

const MINUTE = 60_000;

test("a fire waits for memory until a minute before its next slot, and never more than the hour", () => {
    // x-grow, every three hours: the hour.
    expect(fireLatestAt(0, 180 * MINUTE)).toBe(FIRE_ROOM_WAIT_MAX_MS);
    // Every half hour: up to a minute before the next.
    expect(fireLatestAt(0, 30 * MINUTE)).toBe(29 * MINUTE);
    // Every minute: still the leases' grace, past which only real memory holds it.
    expect(fireLatestAt(0, MINUTE)).toBe(ON_TIME_LEASE_GRACE_MS);
});

test("a fire no clock drives, or a one-time wake whose moment has passed, waits the hour", () => {
    expect(fireLatestAt(1_000, undefined)).toBe(1_000 + FIRE_ROOM_WAIT_MAX_MS);
    expect(fireLatestAt(1_000, 500)).toBe(1_000 + FIRE_ROOM_WAIT_MAX_MS);
});
