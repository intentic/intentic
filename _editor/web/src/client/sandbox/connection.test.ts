import {
    applyConnectionSignal,
    classifyFailure,
    type ConnectionSignal,
    type ConnectionState,
    initialConnection,
    isBlocked,
    nextAttemptDelayMs,
    redialsFast,
    watchdogRecoveryDelay,
} from "./connection";

// Drives the machine like the loop does, so a test reads as observations rather than a hand-built state.
const drive = (...signals: readonly ConnectionSignal[]): ConnectionState => signals.reduce(applyConnectionSignal, initialConnection);

const network = (message = `tunnel down`) => classifyFailure({ message });
const watchdog = () => classifyFailure({ watchdog: true, message: `The sandbox stopped responding.` });
const forbidden = () => classifyFailure({ status: 403, message: `not a member` });
const failed = (failure = network(), at = 1_000): ConnectionSignal => ({ kind: `failed`, failure, at });
// Frames carry a clock: how long a stream worked is what a later failure is judged against.
const frame = (at = 0): ConnectionSignal => ({ kind: `frame`, at });

describe(`classifyFailure`, () => {
    it(`separates a refusal from a failure to connect`, () => {
        expect(forbidden().kind).toBe(`forbidden`);
        expect(classifyFailure({ status: 401, message: `unauthorized` }).kind).toBe(`unauthenticated`);
        // A passkey step-up is a sign-in to finish, not an outage to wait out or a box to wake.
        expect(classifyFailure({ status: 428, message: `passkey required` }).kind).toBe(`unauthenticated`);
        expect(classifyFailure({ status: 502, message: `bad gateway` }).kind).toBe(`network`);
    });

    it(`classifies forbidden, unaddressed and gone as blocked`, () => {
        expect(isBlocked(forbidden())).toBe(true);
        expect(isBlocked(classifyFailure({ unaddressed: true, message: `no address` }))).toBe(true);
        expect(isBlocked(classifyFailure({ edge: `unknown-sandbox`, message: `no such sandbox` }))).toBe(true);
        expect(isBlocked(network())).toBe(false);
        expect(isBlocked(watchdog())).toBe(false);
        // A detached box is expected back the moment its container starts; waiting IS the repair.
        expect(isBlocked(classifyFailure({ edge: `no-tunnel`, message: `not connected` }))).toBe(false);
        // 401 stays transient, since a stale Google token is refreshed on the next attempt.
        expect(isBlocked(classifyFailure({ status: 401, message: `unauthorized` }))).toBe(false);
    });

    it(`takes the edge's word over anything it could infer from the break`, () => {
        // Every one of these looks like a plain network failure from the browser; the edge is what saw the request
        // arrive and find no tunnel, so its verdict outranks the local guess.
        expect(classifyFailure({ edge: `no-tunnel`, message: `not connected` }).kind).toBe(`detached`);
        expect(classifyFailure({ edge: `dropped`, watchdog: true, message: `silent` }).kind).toBe(`detached`);
        expect(classifyFailure({ edge: `no-tunnel`, closed: true, message: `stream ended` }).kind).toBe(`detached`);
        expect(classifyFailure({ edge: `unknown-sandbox`, message: `no such sandbox` }).kind).toBe(`gone`);
    });
});

describe(`watchdogRecoveryDelay`, () => {
    it(`a callback delayed by the browser scheduler gets a bounded drain window`, () => {
        expect(watchdogRecoveryDelay(1_000)).toBe(1_000);
        expect(watchdogRecoveryDelay(60_000)).toBe(1_000);
    });
});

// The wait the loop takes after an attempt: the machine's ladder, stretched for a sandbox that seems alive and hangs, and
// cut short while a wake is expected to bring it back.
describe(`nextAttemptDelayMs`, () => {
    // One state per rung, as the machine reaches it over consecutive transient failures.
    const rungsOf = (fail: ConnectionSignal): ConnectionState[] =>
        [1, 2, 3, 6].map((count) => drive({ kind: `connect` }, ...Array.from({ length: count }, () => fail)));
    const hung = rungsOf(failed(watchdog()));
    const rungs = rungsOf(failed());
    const blocked = drive({ kind: `connect` }, failed(forbidden()));
    const waitsOn = (context: { busy: boolean; waking: boolean }, states = rungs): number[] => states.map((state) => nextAttemptDelayMs(state, context));

    it(`walks the ladder untouched without a wake`, () => {
        expect(waitsOn({ busy: false, waking: false })).toEqual([1000, 2000, 4000, 5000]);
        expect(nextAttemptDelayMs(blocked, { busy: false, waking: false })).toBe(5000);
    });

    it(`stretches every rung to ten seconds for a sandbox that seems alive and left the attempt hanging`, () => {
        expect(waitsOn({ busy: true, waking: false }, hung)).toEqual([10_000, 10_000, 10_000, 10_000]);
        expect(waitsOn({ busy: false, waking: false }, hung)).toEqual([1000, 2000, 4000, 5000]);
    });

    it(`keeps the ladder for a sandbox that seems alive behind a link that broke at once`, () => {
        expect(waitsOn({ busy: true, waking: false })).toEqual([1000, 2000, 4000, 5000]);
    });

    it(`redials a stream that had been working at once when it goes quiet, busy or not`, () => {
        const stalled = drive({ kind: `connect` }, { kind: `opened` }, frame(0), failed(watchdog(), 20_000));
        expect(nextAttemptDelayMs(stalled, { busy: true, waking: false })).toBe(0);
    });

    it(`redials at one quick pace within a wake, whichever rung the failures reached`, () => {
        expect(waitsOn({ busy: false, waking: true })).toEqual([400, 400, 400, 400]);
    });

    it(`ignores the busy stretch within a wake`, () => {
        expect(waitsOn({ busy: true, waking: true }, hung)).toEqual([400, 400, 400, 400]);
    });

    it(`keeps a refusal at its ceiling within a wake, since no wake changes one`, () => {
        expect(nextAttemptDelayMs(blocked, { busy: false, waking: true })).toBe(5000);
        expect(nextAttemptDelayMs(blocked, { busy: true, waking: true })).toBe(5000);
    });

    it(`keeps a settled stream's free repair free within a wake`, () => {
        const repair = drive({ kind: `connect` }, { kind: `opened` }, frame(0), failed(network(), 20_000));
        expect(nextAttemptDelayMs(repair, { busy: false, waking: true })).toBe(0);
    });
});

// Every break asks for a wake, so an ask alone says nothing: one that found the sandbox asleep sets the pace, and one that
// did not gives way to a sandbox seen alive, which each redial would only load further.
it.each([
    [`found it asleep`, { pending: true, slept: true }, true, true],
    [`found nothing asleep, nor any sign of life`, { pending: true, slept: false }, false, true],
    [`found nothing asleep in one seen alive`, { pending: true, slept: false }, true, false],
    [`was never asked for`, { pending: false, slept: false }, false, false],
])(`paces the loop by a wake that %s`, (_, wake, alive, fast) => {
    expect(redialsFast(wake, alive)).toBe(fast);
});

describe(`applyConnectionSignal`, () => {
    it(`comes online on the first frame and forgets the previous cause`, () => {
        const state = drive({ kind: `connect` }, failed(), { kind: `connect` }, { kind: `opened` }, frame());
        expect(state.phase).toBe(`online`);
        expect(state.failure).toBeUndefined();
        expect(state.attempt).toBe(0);
        expect(state.everOnline).toBe(true);
        expect(state.unavailableSince).toBeUndefined();
    });

    it(`does not call response headers a recovery before a frame arrives`, () => {
        const state = drive(frame(), failed(network(), 2_000), { kind: `connect` }, { kind: `opened` });
        expect(state.phase).toBe(`connecting`);
        expect(state.failure?.kind).toBe(`network`);
        expect(state.unavailableSince).toBe(2_000);
    });

    it(`returns the identical object for a heartbeat on an already-online connection`, () => {
        // Frames arrive every ~2s for the session's life; minting a new state each time would wake every watcher.
        const online = drive({ kind: `connect` }, { kind: `opened` }, frame());
        expect(applyConnectionSignal(online, frame())).toBe(online);
    });

    it(`sends a stream that barely lived back to the top of the ladder, not past it`, () => {
        // A stream that opened and died almost at once resets the climb but still pays the first rung.
        const fail = failed();
        const state = drive({ kind: `connect` }, fail, fail, fail, { kind: `connect` }, { kind: `opened` }, frame(), { kind: `connect` }, fail);
        expect(state.retryDelayMs).toBe(1000);
        expect(state.attempt).toBe(1);
    });

    it(`reconnects a stream that had been working at once, and charges it no rung`, () => {
        const state = drive({ kind: `connect` }, { kind: `opened` }, frame(0), failed(network(), 60_000));
        expect(state.phase).toBe(`retrying`);
        expect(state.retryDelayMs).toBe(0);
        expect(state.attempt).toBe(0);
    });

    it(`walks the ladder from its top rung when the free reconnect fails too`, () => {
        // Nothing is proved twice: the repair spent no rung, so the failure after it is the ladder's first.
        const state = drive(
            { kind: `connect` },
            { kind: `opened` },
            frame(0),
            failed(network(), 60_000),
            { kind: `connect` },
            failed(network(), 61_000),
        );
        expect(state.retryDelayMs).toBe(1000);
        expect(state.attempt).toBe(1);
        // And the clock a person is shown still runs from the first failure, not from the retry.
        expect(state.unavailableSince).toBe(60_000);
    });

    it(`never lets a daemon that cannot hold a stream up hot-loop`, () => {
        // A daemon that answers 200-then-close resets the ladder each cycle but must never earn a zero-delay retry.
        const flap = (at: number): readonly ConnectionSignal[] => [{ kind: `connect` }, { kind: `opened` }, frame(at), failed(network(), at + 50)];
        for (const state of [drive(...flap(0)), drive(...flap(0), ...flap(1_000)), drive(...flap(0), ...flap(1_000), ...flap(2_000))]) {
            expect(state.retryDelayMs).toBe(1000);
            expect(state.attempt).toBe(1);
        }
    });

    it(`refuses the free reconnect to an optimistic paint, which no daemon has confirmed`, () => {
        // A switch-painted `online` is a guess, not a frame; a failure against it is an ordinary first one.
        const state = drive({ kind: `switched`, lastKnownOnline: true }, { kind: `connect` }, failed(network(), 60_000));
        expect(state.retryDelayMs).toBe(1000);
        expect(state.attempt).toBe(1);
    });

    it(`does not hand a repair to a blocked cause`, () => {
        // A 403 after a long-healthy stream isn't a repair case; retrying at once would hammer a working daemon.
        const state = drive({ kind: `connect` }, { kind: `opened` }, frame(0), failed(forbidden(), 60_000));
        expect(state.phase).toBe(`blocked`);
        expect(state.retryDelayMs).toBe(5000);
    });

    it(`clears the outgoing sandbox's failure on a switch`, () => {
        // A denial on the outgoing sandbox says nothing about the incoming one, so the cause doesn't carry over.
        const state = drive({ kind: `connect` }, failed(forbidden()), { kind: `switched`, lastKnownOnline: false });
        expect(state.failure).toBeUndefined();
        expect(state.phase).toBe(`connecting`);
        expect(state.attempt).toBe(0);
    });

    it(`lets the optimistic paint survive the reconnect it exists to cover`, () => {
        // The driver signals `connect` right after a switch; demoting the paint would blank the workspace for nothing.
        expect(drive({ kind: `switched`, lastKnownOnline: true }, { kind: `connect` }).phase).toBe(`online`);
    });

    it(`bumps the generation on every switch so a stale attempt can be dropped`, () => {
        // The guard against a slow failure landing on the sandbox the user just switched to.
        const state = drive({ kind: `switched`, lastKnownOnline: false }, { kind: `switched`, lastKnownOnline: false });
        expect(state.generation).toBe(2);
    });

    it(`treats a changed ADDRESS as a retry, not an outage, in either direction`, () => {
        // Promotion: the loopback qualified mid-stream; recording the abort as failure would cost a needless backoff.
        const promoted = drive({ kind: `connect` }, { kind: `opened` }, frame(), { kind: `retargeted` });
        expect(promoted.phase).toBe(`connecting`);
        expect(promoted.failure).toBeUndefined();
        expect(promoted.retryDelayMs).toBe(0);

        // Demotion: the shortcut died after real failures; the known-good tunnel doesn't inherit that ladder.
        const demoted = drive(failed(network(), 1_000), failed(network(), 2_000), { kind: `retargeted` });
        expect(demoted.attempt).toBe(0);
        expect(demoted.retryDelayMs).toBe(0);

        // The sandbox did not change, so nothing keyed to it goes stale: unlike a switch, which bumps.
        expect(drive({ kind: `retargeted` }).generation).toBe(0);
    });

    it(`starts the ladder again on a return from a sleep, keeping the cause the reader is shown`, () => {
        // The failures while the computer slept climbed to the ceiling; the next one after waking waits the first rung.
        const away = drive(failed(network(), 1_000), failed(network(), 2_000), failed(network(), 3_000), failed(network(), 4_000));
        const resumed = applyConnectionSignal(away, { kind: `resumed` });
        expect({ attempt: resumed.attempt, retryDelayMs: resumed.retryDelayMs }).toEqual({ attempt: 0, retryDelayMs: 0 });
        expect({ phase: resumed.phase, failure: resumed.failure, unavailableSince: resumed.unavailableSince }).toEqual({
            phase: away.phase,
            failure: away.failure,
            unavailableSince: away.unavailableSince,
        });
        expect(applyConnectionSignal(resumed, failed(network(), 5_000)).retryDelayMs).toBe(1_000);

        // Nothing to forget is the very same state, so a return over a healthy stream wakes no watcher.
        const online = drive({ kind: `connect` }, { kind: `opened` }, frame());
        expect(applyConnectionSignal(online, { kind: `resumed` })).toBe(online);
    });
});
