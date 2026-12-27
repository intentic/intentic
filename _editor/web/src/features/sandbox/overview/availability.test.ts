import { applyConnectionSignal, classifyFailure, initialConnection, type ConnectionSignal, type ConnectionState } from "../../../client/sandbox/connection";
import { DETACHED_AFTER_MS, SANDBOX_BUSY_AFTER_MS, SANDBOX_QUIET_AFTER_MS, sandboxAvailability, sandboxRequiresGate } from "./availability";

const drive = (...signals: readonly ConnectionSignal[]): ConnectionState => signals.reduce(applyConnectionSignal, initialConnection);
const failed = (at: number): ConnectionSignal => ({ kind: "failed", failure: classifyFailure({ message: "tunnel down" }), at });
// The same break, but with the edge's word on it: nothing is dialled in for this sandbox.
const detached = (at: number): ConnectionSignal => ({
    kind: "failed",
    failure: classifyFailure({ edge: "no-tunnel", message: "not connected" }),
    at,
});

describe(`sandboxAvailability`, () => {
    it(`keeps an established workspace quietly stale through transient retries`, () => {
        const state = drive({ kind: "frame", at: 0 }, failed(1_000), { kind: "connect" }, { kind: "opened" }, failed(2_000));
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS - 1)).toBe("stale");
        // Retry velocity does not move the presentation clock: the first observed failure owns it.
        expect(state.unavailableSince).toBe(1_000);
    });

    // The same wait, told apart by evidence: only a sandbox the diagnosis saw alive is busy; one it saw no sign of life
    // in is not responding, and only that one reads as offline.
    it(`calls the wait busy only when the sandbox was seen alive`, () => {
        const state = drive({ kind: "frame", at: 0 }, failed(1_000));
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS)).toBe("unreachable");
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS, false, 0, false)).toBe("unreachable");
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS, false, 0, true)).toBe("busy");
    });

    // A page that stopped moving is explained as soon as there is a reason to give; silence with none gets longer.
    it(`says busy within seconds of a sandbox seen alive, past a reconnect's own time`, () => {
        const state = drive({ kind: "frame", at: 0 }, failed(1_000));
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_BUSY_AFTER_MS - 1, false, 0, true)).toBe("stale");
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_BUSY_AFTER_MS, false, 0, true)).toBe("busy");
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_BUSY_AFTER_MS, false, 0, false)).toBe("stale");
    });

    // A page hidden overnight wakes to an outage that began before it slept: none of that time was spent waiting.
    it(`does not count the time the page spent hidden toward a wait`, () => {
        const state = drive({ kind: "frame", at: 0 }, failed(1_000));
        const now = 1_000 + 8 * 60 * 60_000;
        expect(sandboxAvailability(state, true, true, now, false, now - 1_000 - 1)).toBe("stale");
        expect(sandboxAvailability(state, true, true, now, false, now - 1_000 - SANDBOX_QUIET_AFTER_MS)).toBe("unreachable");
    });

    it(`treats a restored snapshot as established even before this session receives a frame`, () => {
        const state = drive({ kind: "connect" }, failed(1_000));
        expect(state.everOnline).toBe(false);
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS, false, 0, true)).toBe("busy");
        expect(sandboxAvailability(state, true, false, 1_000 + SANDBOX_QUIET_AFTER_MS, false, 0, true)).toBe("starting");
    });

    it(`surfaces blocked causes immediately and warming separately`, () => {
        const blocked = drive({
            kind: "failed",
            failure: classifyFailure({ unaddressed: true, message: "no address" }),
            at: 1_000,
        });
        expect(sandboxAvailability(blocked, true, true, 1_000)).toBe("blocked");
        expect(sandboxAvailability(drive({ kind: "frame", at: 0 }), false, true, 1_000)).toBe("warming");
    });

    it(`returns live and clears the outage clock on the first recovered frame`, () => {
        const state = drive({ kind: "frame", at: 0 }, failed(1_000), { kind: "frame", at: 0 });
        expect(state.unavailableSince).toBeUndefined();
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS)).toBe("live");
    });

    // A sandbox that never painted and is not dialled in used to read "starting" for as long as the tab stayed open.
    it(`calls an unconnected sandbox detached rather than perpetually starting`, () => {
        const state = drive({ kind: "connect" }, detached(1_000));
        expect(sandboxAvailability(state, true, false, 1_000 + DETACHED_AFTER_MS - 1)).toBe("starting");
        expect(sandboxAvailability(state, true, false, 1_000 + DETACHED_AFTER_MS)).toBe("detached");
    });

    // The gate counts only the time the page was visible (useVisibleOutage); the dot must not call it detached sooner.
    it(`counts only the outage the page was visible for before calling it detached`, () => {
        const state = drive({ kind: "connect" }, detached(1_000));
        expect(sandboxAvailability(state, true, false, 1_000 + DETACHED_AFTER_MS, false, 10 * 60_000)).toBe("starting");
        expect(sandboxAvailability(state, true, false, 1_000 + DETACHED_AFTER_MS + 10 * 60_000, false, 10 * 60_000)).toBe("detached");
    });

    it(`says detached over busy for a workspace that had painted before`, () => {
        const state = drive({ kind: "frame", at: 0 }, detached(1_000));
        expect(sandboxAvailability(state, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS)).toBe("detached");
    });

    it(`reads a reported removal, and the platform's own 404, as removed`, () => {
        const state = drive({ kind: "connect" }, failed(1_000));
        expect(sandboxAvailability(state, true, false, 2_000, true)).toBe("removed");
        const gone = drive({ kind: "failed", failure: classifyFailure({ edge: "unknown-sandbox", message: "no such sandbox" }), at: 1_000 });
        expect(sandboxAvailability(gone, true, true, 2_000)).toBe("removed");
    });
});

// One ordinary wake used to walk the badge through every word the projection has as its clocks aged ("Not connected" at
// 20 s, nothing again, "Not responding" at 30 s, "Starting"): while a wake is known to be under way, it is one word.
describe(`a sandbox on its way up`, () => {
    it(`reads starting through every wait a wake explains, at any age, until it answers`, () => {
        const established = drive({ kind: "frame", at: 0 }, detached(1_000));
        expect(sandboxAvailability(established, true, true, 1_000, false, 0, false, true)).toBe("starting");
        expect(sandboxAvailability(established, true, true, 1_000 + DETACHED_AFTER_MS, false, 0, false, true)).toBe("starting");
        const booting = drive({ kind: "frame", at: 0 }, detached(1_000), failed(2_000));
        expect(sandboxAvailability(booting, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS, false, 0, true, true)).toBe("starting");
        // Nothing failed yet: the first dial of a page opened on a sleeping sandbox.
        expect(sandboxAvailability(drive({ kind: "connect" }), true, true, 0, false, 0, false, true)).toBe("starting");
        const answered = applyConnectionSignal(booting, { kind: "frame", at: 3_000 });
        expect(sandboxAvailability(answered, false, true, 3_000, false, 0, false, true)).toBe("warming");
        expect(sandboxAvailability(answered, true, true, 3_000, false, 0, false, true)).toBe("live");
    });

    it(`leaves the causes no wake explains to their own words`, () => {
        const blocked = drive({ kind: "failed", failure: classifyFailure({ unaddressed: true, message: "no address" }), at: 1_000 });
        expect(sandboxAvailability(blocked, true, true, 1_000, false, 0, false, true)).toBe("blocked");
        expect(sandboxAvailability(drive({ kind: "connect" }, failed(1_000)), true, true, 2_000, true, 0, false, true)).toBe("removed");
        const signedOut = drive({ kind: "frame", at: 0 }, { kind: "failed", failure: classifyFailure({ status: 401, message: "who?" }), at: 1_000 });
        expect(sandboxAvailability(signedOut, true, true, 1_000 + SANDBOX_QUIET_AFTER_MS, false, 0, false, true)).toBe("unreachable");
    });
});

it.each([
    // An established workspace stays mounted through what it is expected back from.
    { reachable: false, established: true, availability: `stale`, gated: false },
    { reachable: false, established: true, availability: `busy`, gated: false },
    { reachable: false, established: true, availability: `unreachable`, gated: false },
    { reachable: false, established: true, availability: `warming`, gated: false },
    { reachable: false, established: true, availability: `detached`, gated: false },
    { reachable: false, established: true, availability: `blocked`, gated: true },
    // Files that no longer exist must not stay on screen as though they could still be opened.
    { reachable: false, established: true, availability: `removed`, gated: true },
    { reachable: false, established: false, availability: `starting`, gated: true },
    { reachable: true, established: false, availability: `live`, gated: false },
] as const)(`gates a $availability sandbox (established: $established): $gated`, ({ reachable, established, availability, gated }) => {
    expect(sandboxRequiresGate(reachable, established, availability)).toBe(gated);
});
