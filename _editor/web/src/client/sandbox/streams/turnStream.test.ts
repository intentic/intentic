import type { AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type Ref, ref } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { resetStreamBudget, setStreamCapacity, setStreamOverflow } from "../../../lib/streamBudget";
import { ATTACH_SILENCE_MS, followRun, type RunRenderer, type TurnContext } from "./turnStream";

// The daemon's attach, as a suite scripts it: each call takes the next opening off the list.
interface AttachOptions {
    readonly signal?: AbortSignal;
    readonly context?: { readonly heard?: () => void };
}
const attach = jest.fn<(input: unknown, options?: AttachOptions) => Promise<AsyncIterable<AttachFrame>>>();
jest.doMock("../sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        agent: {
            // SAFETY: the suite scripts attach's answer itself; the client's own option and answer types are waived here only.
            attach: ((input: unknown, options?: AttachOptions) => attach(input, options)) as never,
        },
    }),
}));

const TURN: TurnContext = { run: `run-1`, provider: `claude`, account: undefined, harness: `claude-code` };
const renderer: RunRenderer = { attached: () => TURN, entry: () => undefined };

// An attach that engages (its head arrives), delivers `entries` rows, and then drops without the run's `end`.
const engagedThenDropped = async function* (entries = 0): AsyncGenerator<AttachFrame> {
    yield { kind: `attached`, run: `run-1`, startedAt: 0, seq: 0, rows: [] };
    for (let seq = 1; seq <= entries; seq += 1) {
        yield { kind: `patch`, seq, patch: { op: `text`, index: 0, text: `more` } };
    }
    throw new Error(`socket closed`);
};

beforeEach(() => {
    jest.useFakeTimers();
    attach.mockReset();
});

afterEach(() => {
    jest.useRealTimers();
});

describe(`followRun`, () => {
    it(`ends at once when stopped during the backoff after a failed re-attach, not when the wait runs out`, async () => {
        // The first attach delivered a row, so its drop re-attaches at once; that one fails on the network.
        attach.mockResolvedValueOnce(engagedThenDropped(1)).mockRejectedValue(new TypeError(`Failed to fetch`));
        const controller = new AbortController();
        // Widened by the cast: the callback assigns it, which narrowing from the initializer would not see.
        let ended = `pending` as boolean | undefined | `pending`;
        void followRun(`cnv-1`, `run-1`, renderer, controller, undefined).then((end) => {
            ended = end;
        });
        // Engaged, dropped, re-attached into a network failure: now in the ladder's wait (at least its 500ms floor).
        await advanceTimersByTimeAsync(0);
        expect(attach).toHaveBeenCalledTimes(2);
        controller.abort();
        await advanceTimersByTimeAsync(0);
        expect(ended).toBe(true);
        // Nothing is tried after the stop.
        await advanceTimersByTimeAsync(10_000);
        expect(attach).toHaveBeenCalledTimes(2);
    });

    it(`ends at once when stopped during the wait after an attach that delivered nothing`, async () => {
        attach.mockImplementationOnce(async () => engagedThenDropped()).mockImplementation(async () => (async function* () {})());
        const controller = new AbortController();
        // Widened by the cast: the callback assigns it, which narrowing from the initializer would not see.
        let ended = `pending` as boolean | undefined | `pending`;
        void followRun(`cnv-1`, `run-1`, renderer, controller, undefined).then((end) => {
            ended = end;
        });
        await advanceTimersByTimeAsync(0);
        // First attach engaged and dropped; its empty round is waiting out the ladder.
        expect(ended).toBe(`pending`);
        controller.abort();
        await advanceTimersByTimeAsync(0);
        expect(ended).toBe(true);
    });

    // A connection a sleeping laptop or a proxy left half-open: the head arrived, then nothing, not even the daemon's
    // keep-alive bytes, and no close either. It hangs until its signal is cut.
    const engagedThenSilent = (options?: AttachOptions): AsyncIterable<AttachFrame> =>
        (async function* () {
            yield { kind: `attached`, run: `run-1`, startedAt: 0, seq: 0, rows: [] } satisfies AttachFrame;
            await new Promise((_resolve, reject) => options?.signal?.addEventListener(`abort`, () => reject(new Error(`aborted`)), { once: true }));
        })();

    it(`attaches again when a stream goes silent, instead of hanging on its last row`, async () => {
        attach.mockImplementationOnce(async (_input, options) => engagedThenSilent(options)).mockImplementation(async () =>
            (async function* () {
                yield { kind: `attached`, run: `run-1`, startedAt: 0, seq: 0, rows: [] } satisfies AttachFrame;
                yield { kind: `end` } satisfies AttachFrame;
            })(),
        );
        // SAFETY: widened by the cast, since the callback assigns it, which narrowing from the initializer would not see.
        let ended = `pending` as boolean | undefined | `pending`;
        void followRun(`cnv-1`, `run-1`, renderer, new AbortController(), undefined).then((end) => {
            ended = end;
        });
        await advanceTimersByTimeAsync(ATTACH_SILENCE_MS - 1);
        expect(attach).toHaveBeenCalledTimes(1);
        await advanceTimersByTimeAsync(1);
        // Cut, and attached again at once: a silent connection is a dead one, not an empty round.
        expect(attach).toHaveBeenCalledTimes(2);
        expect(ended).toBe(true);
    });

    it(`keeps a quiet turn whose keep-alives still arrive`, async () => {
        const controller = new AbortController();
        attach.mockImplementationOnce(async (_input, options) => {
            // The daemon's keep-alive comment, every 5 s: bytes the stream's frames never show.
            const keepAlive = setInterval(() => options?.context?.heard?.(), 5_000);
            options?.signal?.addEventListener(`abort`, () => clearInterval(keepAlive));
            return engagedThenSilent(options);
        });
        void followRun(`cnv-1`, `run-1`, renderer, controller, undefined);
        await advanceTimersByTimeAsync(5 * ATTACH_SILENCE_MS);
        expect(attach).toHaveBeenCalledTimes(1);
        controller.abort();
        await advanceTimersByTimeAsync(0);
    });
});

describe(`followRun where the transport rations streams`, () => {
    // Plain-HTTP loopback: no tunnel to overflow to, so a full pool used to make the chat on screen wait behind chats
    // nobody was looking at for as long as their turns ran (2026-11-22: a new agent's question, unseen until a reload).
    beforeEach(() => {
        resetStreamBudget();
        setStreamCapacity(() => 1);
        setStreamOverflow(() => false);
    });

    afterEach(() => {
        resetStreamBudget();
    });

    // A run's attach that engages and then stays open on keep-alives until its connection is cut.
    const heldOpen = (conversationId: string, options?: AttachOptions): AsyncIterable<AttachFrame> =>
        (async function* () {
            yield { kind: `attached`, run: `run-${conversationId}`, startedAt: 0, seq: 0, rows: [] } satisfies AttachFrame;
            const keepAlive = setInterval(() => options?.context?.heard?.(), 5_000);
            try {
                await new Promise((_resolve, reject) => options?.signal?.addEventListener(`abort`, () => reject(new Error(`aborted`)), { once: true }));
            } finally {
                clearInterval(keepAlive);
            }
        })();

    // What the daemon has been asked to attach, by conversation, and which of those attaches are open right now.
    const daemon = () => {
        const opened: string[] = [];
        const open = new Set<string>();
        attach.mockImplementation(async (input, options) => {
            // SAFETY: every attach this suite makes names its conversation (attachInput).
            const { conversationId } = input as { readonly conversationId: string };
            opened.push(conversationId);
            open.add(conversationId);
            options?.signal?.addEventListener(`abort`, () => open.delete(conversationId), { once: true });
            return heldOpen(conversationId, options);
        });
        return { opened, open };
    };
    const follower = (conversationId: string, shown: Ref<boolean>) => ({
        ...renderer,
        attached: jest.fn(() => ({ ...TURN, run: `run-${conversationId}` })),
        watched: () => shown.value,
    });

    it(`holds no stream for a run nobody is watching, and attaches it with its rows as they stand once shown`, async () => {
        const { opened, open } = daemon();
        const behindShown = ref(false);
        const behind = follower(`behind`, behindShown);
        const behindStop = new AbortController();
        let behindEnded = false;
        void followRun(`behind`, `run-behind`, behind, behindStop, undefined).then(() => (behindEnded = true));
        await advanceTimersByTimeAsync(60_000);
        // Not a stream, and not an end either: it waits, holding nothing, for somebody to look.
        expect(opened).toEqual([]);
        expect(behindEnded).toBe(false);

        behindShown.value = true;
        await advanceTimersByTimeAsync(0);
        expect(opened).toEqual([`behind`]);
        expect(behind.attached).toHaveBeenCalledTimes(1);
        expect([...open]).toEqual([`behind`]);
        behindStop.abort();
        await advanceTimersByTimeAsync(0);
        expect(behindEnded).toBe(true);
    });

    it(`closes the stream of a chat looked away from, and attaches again from its next head when it is shown`, async () => {
        const { opened, open } = daemon();
        const shown = ref(true);
        const chat = follower(`chat`, shown);
        const stop = new AbortController();
        void followRun(`chat`, `run-chat`, chat, stop, undefined);
        await advanceTimersByTimeAsync(0);
        expect([...open]).toEqual([`chat`]);

        // A glance at another tab and back keeps the stream.
        shown.value = false;
        await advanceTimersByTimeAsync(4_000);
        shown.value = true;
        await advanceTimersByTimeAsync(30_000);
        expect(opened).toEqual([`chat`]);

        // Looked away for good: its stream closes and nothing attaches again while nobody looks.
        shown.value = false;
        await advanceTimersByTimeAsync(5_000);
        expect([...open]).toEqual([]);
        await advanceTimersByTimeAsync(60_000);
        expect(opened).toEqual([`chat`]);

        // Shown again: one attach, whose head carries the rows whole.
        shown.value = true;
        await advanceTimersByTimeAsync(0);
        expect(opened).toEqual([`chat`, `chat`]);
        expect(chat.attached).toHaveBeenCalledTimes(2);
        stop.abort();
        await advanceTimersByTimeAsync(0);
    });

    it(`gives the stream of a chat just looked away from to the chat now on screen`, async () => {
        const { opened, open } = daemon();
        const leftShown = ref(true);
        const nextShown = ref(false);
        const left = follower(`left`, leftShown);
        const next = follower(`next`, nextShown);
        const stops = [new AbortController(), new AbortController()];
        void followRun(`left`, `run-left`, left, stops[0]!, undefined);
        void followRun(`next`, `run-next`, next, stops[1]!, undefined);
        await advanceTimersByTimeAsync(0);
        expect(opened).toEqual([`left`]);

        // The pane switches tabs: the chat now shown takes the permit within the hand-off look, not after the hold.
        leftShown.value = false;
        nextShown.value = true;
        await advanceTimersByTimeAsync(500);
        expect(opened).toEqual([`left`, `next`]);
        expect([...open]).toEqual([`next`]);
        for (const stop of stops) {
            stop.abort();
        }
        await advanceTimersByTimeAsync(0);
    });

    it(`streams only the chat on screen when five agents run in tabs nobody shows`, async () => {
        // Plain HTTP's attach pool, as streamBudget.ts sizes it.
        setStreamCapacity(() => 2);
        const starved = jest.fn(() => false);
        setStreamOverflow(starved);
        const { opened, open } = daemon();
        const tabs = [`a`, `b`, `c`, `d`].map((id) => ({ id, shown: ref(false) }));
        const stops: AbortController[] = [];
        for (const { id, shown } of tabs) {
            const stop = new AbortController();
            stops.push(stop);
            void followRun(id, `run-${id}`, follower(id, shown), stop, undefined);
        }
        const onScreen = new AbortController();
        stops.push(onScreen);
        void followRun(`open`, `run-open`, follower(`open`, ref(true)), onScreen, undefined);
        await advanceTimersByTimeAsync(60_000);
        // One attach stream for the window, the chat on screen's; before, both permits were held and three tabs kept
        // asking, each ask past five seconds reading as a starved pool.
        expect([...open]).toEqual([`open`]);
        expect(opened).toEqual([`open`]);
        expect(starved).not.toHaveBeenCalled();

        // Opening one of the tabs beside it attaches that one too, on the second permit.
        tabs[0]!.shown.value = true;
        await advanceTimersByTimeAsync(0);
        expect([...open].sort()).toEqual([`a`, `open`]);
        for (const stop of stops) {
            stop.abort();
        }
        await advanceTimersByTimeAsync(0);
    });
});
