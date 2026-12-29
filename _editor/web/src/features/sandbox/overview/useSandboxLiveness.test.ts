// The connection loop holds one `/events` stream and reconnects on failure. These pin what a stop, a switch and the
// watchdog end: a stop ends the backoff with it and opens nothing after itself, a switch mid-failure is not reported
// against the box switched to, and the watchdog speaks only for the stream it watches; and how fast it redials, and how
// often it asks for the list, while a wake is pending and outside one.
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";

type Signal = { readonly kind: string; readonly failure?: { readonly kind: string } };

const signals: Signal[] = [];
const daemonUrl = ref<string | undefined>(`https://daemon.test`);
const connection = ref<{ phase: string; failure?: { kind: string }; retryDelayMs: number }>({ phase: `connecting`, retryDelayMs: 0 });
const activeSandboxId = ref<string | undefined>(`sb-1`);
const refresh = jest.fn(async (): Promise<void> => {});
const daemonBase = ref<string | undefined>(`https://daemon.test`);
const usingLocal = ref(false);
const demoteIfUnreachable = jest.fn(async (_sandboxId: string): Promise<boolean> => false);
// The daemon refusing the stream with a status, as its typed errors carry one.
class Refused extends Error {
    constructor(readonly status: number) {
        super(`refused (${status})`);
    }
}
// What the diagnosis last made of the sandbox: alive (its netd answering) stretches the loop's waits.
let seemsAlive = false;
const events = jest.fn(async (_input: { clientId: string }, _options: { signal: AbortSignal }): Promise<AsyncIterable<unknown>> => {
    throw new Error(`no stream scripted`);
});

jest.doMock("../../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ daemonUrl, connection, activeSandboxId, refresh }),
    signalConnection: (signal: Signal) => signals.push(signal),
}));
jest.doMock("../../../client/endpoint/useEndpoint", () => ({
    useEndpoint: () => ({
        daemonBase,
        usingLocal,
        resolve: async () => undefined,
        demoteIfUnreachable,
        reset: () => undefined,
        recheckAfterWake: () => undefined,
    }),
}));
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: { system: { events } },
    daemonErrorStatus: (error: unknown) => (error instanceof Refused ? error.status : undefined),
    daemonErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
// Thrown by the authenticated fetch when the reader was asked to sign in and did not.
class SignInMissing extends Error {}
jest.doMock("../../../client/sandbox/sandboxAuthFetch", () => ({ SandboxUnaddressedError: class extends Error {}, SandboxSignInError: SignInMissing }));
jest.doMock("../../../client/session/sandboxSession", () => ({ useSandboxSession: () => ({ invalidateSession: () => undefined }) }));
jest.doMock("../../../client/sandbox/edgeVerdict", () => ({ forgetEdgeVerdict: () => undefined, lastEdgeVerdict: () => undefined }));
// What the loop asked to hear when the page comes back from a sleep; a case calls it as the page would.
const wakeHandlers: (() => void)[] = [];
jest.doMock("../../../client/sandbox/pageWake", () => ({
    watchPageWake: (woke: () => void) => {
        wakeHandlers.push(woke);
        return () => wakeHandlers.splice(wakeHandlers.indexOf(woke), 1);
    },
    refVisibility: () => undefined,
}));
jest.doMock("../../../app/hotReload", () => ({ reloadOnHotUpdate: () => undefined }));
jest.doMock("../../../lib/queryPersistence", () => ({ queryClient: { removeQueries: () => undefined } }));
jest.doMock("../../../workbench/presence/usePresence", () => ({ clearPresence: () => undefined, presenceStreamOpened: () => undefined }));
jest.doMock("../../../models/fleet/useAgents", () => ({ desyncAgents: () => undefined }));
// Every frame the loop applied, and for which sandbox.
const applied: { readonly frame: unknown; readonly sandboxId: string }[] = [];
jest.doMock("../live/systemEvents", () => ({ applySystemEvent: (frame: unknown, sandboxId: string) => applied.push({ frame, sandboxId }) }));
jest.doMock("../live/systemEventRouting", () => ({ sandboxQueryPredicate: () => () => false }));
jest.doMock("../diagnosis/useDiagnosis", () => ({ sandboxSeemsAlive: () => seemsAlive, startDiagnosis: () => undefined, stopDiagnosis: () => undefined }));

const { useSandboxLiveness } = await import("./useSandboxLiveness");
const { closeAllWakeWindows, openWakeWindow } = await import("../../../client/sandbox/wake/wakeWindow");
const { start, stop } = useSandboxLiveness();

// A connect that never answers, failing only once its signal aborts, as a cancelled fetch does.
const hangs = (signal: AbortSignal): Promise<never> =>
    new Promise((_resolve, reject) => signal.addEventListener(`abort`, () => reject(signal.reason), { once: true }));

// A stream that connected and then went quiet; when cut, it fails, or (as some transports do) just ends.
const silentStream = (signal: AbortSignal, onCut: `throws` | `ends`): AsyncIterable<unknown> => ({
    [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<unknown>> => {
            await (onCut === `throws` ? hangs(signal) : new Promise((resolve) => signal.addEventListener(`abort`, resolve, { once: true })));
            return { done: true, value: undefined };
        },
    }),
});

// A few turns of the event loop, where whatever a stop or a switch left running would act.
const turns = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve));
    }
};

const kinds = (): string[] => signals.map((signal) => signal.kind);
const failures = (): string[] => signals.flatMap((signal) => (signal.failure === undefined ? [] : [signal.failure.kind]));

beforeEach(async () => {
    daemonUrl.value = `https://daemon.test`;
    connection.value = { phase: `connecting`, retryDelayMs: 0 };
    activeSandboxId.value = `sb-1`;
    daemonBase.value = `https://daemon.test`;
    usingLocal.value = false;
    seemsAlive = false;
    refresh.mockReset();
    refresh.mockImplementation(async () => {});
    demoteIfUnreachable.mockImplementation(async () => false);
    events.mockReset();
    events.mockImplementation(async (_input, { signal }) => hangs(signal));
    await nextTick();
    signals.length = 0;
    applied.length = 0;
});

afterEach(async () => {
    stop();
    closeAllWakeWindows();
    jest.useRealTimers();
    // Lets the stopped loop unwind before the next case scripts the mocks it would otherwise read.
    await new Promise((resolve) => setTimeout(resolve));
});

test(`a stop while the address is still being asked for opens no stream after it`, async () => {
    daemonUrl.value = undefined;
    let answer!: () => void;
    refresh.mockImplementation(
        () =>
            new Promise<void>((resolve) => {
                answer = () => {
                    daemonUrl.value = `https://daemon.test`;
                    resolve();
                };
            }),
    );
    start();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    stop();
    answer();
    await turns();

    expect({ streams: events.mock.calls.length, after: kinds().slice(kinds().indexOf(`disconnect`) + 1) }).toEqual({ streams: 0, after: [] });
});

test(`a stop during the backoff ends it, and a start right after runs one loop, not two`, async () => {
    jest.useFakeTimers();
    connection.value = { phase: `connecting`, retryDelayMs: 60_000 };
    events.mockImplementationOnce(async () => {
        throw new Error(`fetch failed`);
    });
    start();
    await waitFor(() => expect(failures()).toEqual([`network`]));
    expect(jest.getTimerCount()).toBe(1);

    stop();
    expect(jest.getTimerCount()).toBe(0);
    start();
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    // Past the first run's backoff, short of the second's (its watchdog's 10s, then 60s): only a loop left over from
    // the first run would dial now.
    await advanceTimersByTimeAsync(65_000);

    expect(events).toHaveBeenCalledTimes(2);
});

test(`a switch during the shortcut's probe is not reported against the box switched to, which is dialled at once`, async () => {
    connection.value = { phase: `connecting`, retryDelayMs: 60_000 };
    usingLocal.value = true;
    let answer!: (demoted: boolean) => void;
    demoteIfUnreachable.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    events.mockImplementationOnce(async () => {
        throw new Error(`fetch failed`);
    });
    start();
    await waitFor(() => expect(demoteIfUnreachable).toHaveBeenCalledWith(`sb-1`));

    activeSandboxId.value = `sb-2`;
    await waitFor(() => expect(kinds()).toContain(`switched`));
    answer(false);

    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    expect(kinds().slice(kinds().indexOf(`switched`))).not.toContain(`failed`);
});

test(`a switch away from an open stream is not reported as a failure of the box switched to`, async () => {
    start();
    await waitFor(() => expect(events).toHaveBeenCalledTimes(1));

    activeSandboxId.value = `sb-2`;
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    expect(kinds()).not.toContain(`failed`);
});

test(`a broken stream is classified by its own error, even when the shortcut's probe outlasts the watchdog`, async () => {
    jest.useFakeTimers();
    usingLocal.value = true;
    let answer!: (demoted: boolean) => void;
    demoteIfUnreachable.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    events.mockImplementationOnce(async () => {
        throw new Refused(403);
    });
    start();
    await waitFor(() => expect(demoteIfUnreachable).toHaveBeenCalledWith(`sb-1`));

    await advanceTimersByTimeAsync(15_000);
    answer(false);

    await waitFor(() => expect(failures()).toEqual([`forbidden`]));
});

test.each([`throws`, `ends`] as const)(`a stream silent past the watchdog is cut and reported as a timeout when the cut %s`, async (onCut) => {
    jest.useFakeTimers();
    let cut: AbortSignal | undefined;
    events.mockImplementationOnce(async (_input, { signal }) => {
        cut = signal;
        return silentStream(signal, onCut);
    });
    start();
    await waitFor(() => expect(kinds()).toContain(`opened`));

    await advanceTimersByTimeAsync(10_000);

    await waitFor(() => expect({ failures: failures(), cut: cut?.aborted }).toEqual({ failures: [`timeout`], cut: true }));
});

// A wake that found the sandbox asleep puts it back within seconds, and until then every attempt is answered at once
// (the edge's 502, netd's 503), so the loop redials every 400 ms instead of waiting out its rung, and asks the platform for
// the list at most every five seconds. One that found nothing asleep is a container that restarted, dialled as fast, unless
// the sandbox is seen alive: that one is too busy to answer, and waits like any busy sandbox. Outside a wake, the rung (here
// the 5 s ceiling, stretched to 10 s for a sandbox seen alive) and a list on every break. Each case dials its own sandbox,
// so the list one case asked for is not the one the next measures from.
test.each([
    [`a wake from sleep`, `slept`, false, { dials: 24, lists: 2 }],
    [`a wake from sleep on a sandbox that seems alive`, `slept`, true, { dials: 24, lists: 2 }],
    [`a wake that found nothing asleep`, `up`, false, { dials: 24, lists: 2 }],
    [`a wake that found nothing asleep on a sandbox that seems alive`, `up`, true, { dials: 1, lists: 1 }],
    [`no wake`, undefined, false, { dials: 2, lists: 2 }],
    [`no wake on a sandbox that seems alive`, undefined, true, { dials: 1, lists: 1 }],
] as const)(`over 9.5 s of failures with %s, the loop dials and lists as the wake allows`, async (_name, wake, alive, expected) => {
    jest.useFakeTimers();
    const sandboxId = `sb-waking-${wake ?? `none`}-${String(alive)}`;
    activeSandboxId.value = sandboxId;
    await nextTick();
    connection.value = { phase: `retrying`, failure: { kind: `timeout` }, retryDelayMs: 5_000 };
    seemsAlive = alive;
    if (wake !== undefined) {
        openWakeWindow(sandboxId, Date.now(), wake === `slept`);
    }
    events.mockImplementation(async () => {
        throw new Error(`fetch failed`);
    });
    start();
    await waitFor(() => expect(events).toHaveBeenCalledTimes(1));

    await advanceTimersByTimeAsync(9_500);

    expect({ dials: events.mock.calls.length, lists: refresh.mock.calls.length }).toEqual(expected);
});

// 2026-12-29: it read as no answer at all, and with the sandbox's netd answering, its page said "busy" for good.
test(`a call that had no session to send is a missing sign-in, not a sandbox that does not answer`, async () => {
    seemsAlive = true;
    events.mockImplementation(async () => {
        throw new SignInMissing(`sign in`);
    });
    start();
    await waitFor(() => expect(failures()).toContain(`unauthenticated`));
    expect(failures()).not.toContain(`network`);
});

test(`the loop goes back to its rung once the waking window has passed`, async () => {
    jest.useFakeTimers();
    activeSandboxId.value = `sb-waking-lapses`;
    await nextTick();
    connection.value = { phase: `retrying`, retryDelayMs: 5_000 };
    // Asked long enough ago that the window has two seconds left.
    openWakeWindow(`sb-waking-lapses`, Date.now() - (3 * 60_000 - 2_000), true);
    events.mockImplementation(async () => {
        throw new Error(`fetch failed`);
    });
    start();
    await waitFor(() => expect(events).toHaveBeenCalledTimes(1));

    await advanceTimersByTimeAsync(9_500);

    // Every 400 ms from 0 to 2 s inside the window, six of them; the wait after the last is the rung's 5 s, so the seventh is at 7 s.
    expect(events).toHaveBeenCalledTimes(7);
});

// A computer that slept: the stream died while it was away, and the failures since climbed the ladder. Coming back, the
// next attempt goes at once and the ladder starts again, rather than after the watchdog's grace and the rung.
test(`a page back from a sleep redials at once, past the rung the failures while away climbed to`, async () => {
    jest.useFakeTimers();
    connection.value = { phase: `retrying`, retryDelayMs: 60_000 };
    events.mockImplementationOnce(async () => {
        throw new Error(`fetch failed`);
    });
    start();
    await waitFor(() => expect(failures()).toEqual([`network`]));
    // Past the watchdog's window since the attempt began, as a slept computer's clock is.
    await advanceTimersByTimeAsync(11_000);
    expect(events).toHaveBeenCalledTimes(1);

    for (const woke of wakeHandlers) {
        woke();
    }

    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    expect(kinds()).toContain(`resumed`);
});

// The same return over a stream still talking costs it nothing: no redial, and no new rung.
test(`a page back from a sleep leaves a stream that is still talking alone`, async () => {
    jest.useFakeTimers();
    events.mockImplementationOnce(async (_input, { signal }) => ({
        [Symbol.asyncIterator]: () => {
            let sent = false;
            return {
                next: async (): Promise<IteratorResult<unknown>> => {
                    if (!sent) {
                        sent = true;
                        return { done: false, value: { type: `heartbeat` } };
                    }
                    await hangs(signal);
                    return { done: true, value: undefined };
                },
            };
        },
    }));
    start();
    await waitFor(() => expect(kinds()).toContain(`frame`));

    for (const woke of wakeHandlers) {
        woke();
    }
    await advanceTimersByTimeAsync(1_000);

    expect({ streams: events.mock.calls.length, resumed: kinds().includes(`resumed`) }).toEqual({ streams: 1, resumed: false });
});

// The list a break asks the platform for is only how a moved daemon is found; a platform that never answers (or a
// connection to it that died while the computer slept) must not hold the sandbox's own redial behind it.
test(`a break waits on the platform's list for a few seconds at most before the next attempt`, async () => {
    jest.useFakeTimers();
    refresh.mockImplementation(() => new Promise<void>(() => {}));
    events.mockImplementation(async () => {
        throw new Error(`fetch failed`);
    });
    start();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    // The three seconds, then the first rung's zero: the list still has not answered.
    await advanceTimersByTimeAsync(3_100);

    expect(events).toHaveBeenCalledTimes(2);
});

// 2026-12-08, Intentic OS: a switch away from one sandbox aborted its stream's fetch, but the webview kept the body
// flowing, so that sandbox's frames went on filling the board of the one switched to, and its own stream never opened.
test(`a switch ends a stream whose body outlives its abort, applies none of its frames after it, and dials the box switched to`, async () => {
    let closed = false;
    events.mockImplementationOnce(async () => {
        // Deaf to the signal: a frame a turn until something closes the iterator itself.
        const iterator: AsyncIterator<unknown> & AsyncIterable<unknown> = {
            next: async () => {
                await new Promise((resolve) => setTimeout(resolve));
                return closed ? { done: true, value: undefined } : { done: false, value: { kind: `heartbeat`, rev: 1559 } };
            },
            return: async () => {
                closed = true;
                return { done: true, value: undefined };
            },
            [Symbol.asyncIterator]: () => iterator,
        };
        return iterator;
    });
    start();
    await waitFor(() => expect(applied.length).toBeGreaterThan(0));

    activeSandboxId.value = `sb-2`;
    await nextTick();
    const atSwitch = applied.length;
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    await turns();

    expect({ closed, after: applied.slice(atSwitch) }).toEqual({ closed: true, after: [] });
});
