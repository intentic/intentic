import { streamSilent } from "../desktop-sync-ssh.js";

// (2026-10-05) A half-open stream held one of the route's 32 slots for good. One that answered nothing since its last ping
// is dropped at the next; one that is merely quiet still answers pings, and stays.
test("drops a stream that said nothing since its last ping, never one that answered or was not pinged yet", () => {
    expect(streamSilent(1_000, 2_000)).toBe(true);
    expect(streamSilent(2_001, 2_000)).toBe(false);
    expect(streamSilent(0, undefined)).toBe(false);
});
