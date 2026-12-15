import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { z } from "zod";
import { opt } from "../../../opt.js";
import { cacheFile } from "../../../store/open-document.js";
import type { JsonFile } from "../../../store/json-file.js";
import type { UsageFrame } from "../turn/turn-usage.js";

/* WHAT A RUNNER TURN SPENT UP TO WHERE IT WAS CUT (2026-12-15). A Claude Code turn reports its spend in the usage frame of
   its result, once per request round, and a stream that ends without a result says what it counted in an owed frame
   (spend/message-tally.ts). A runner's turn reaches this sandbox only as relayed frames, and a runner that restarts,
   loses its Docker engine or never comes back ends the turn with neither: sub-rose-aqv9's first turn ran 2244 s and 167
   tool calls on omen and was filed at no tokens and $0.00 (2026-12-14), and shinobi-society's four 5-hour turns cut on
   2026-12-08 the same way. The runner now relays what each stream counted as it counted it (`spend` frames, cumulative,
   one id per stream, sent to a parent whose dispatch sets RunnerTurn.relaySpend), and this book turns what no usage frame accounted for into one owed usage frame, which goes on as
   the turn's own frames do: onto its ledger row, its conversation's totals and its transcript. Tokens only: no price is
   known before the result, so the row reads as unpriced (costKnown false), as a local turn's owed frame does.

   COUNTED ONCE, however the frames arrive. A dispatch can relay several runner runs (a turn the runner held from before,
   a turn sent there again after a restart cut it): each stream is booked on its own, and one stream's owed spend goes on
   as soon as the next stream starts, the earlier one being over. A turn the parent stopped following can finish on the
   runner and come home with the next dispatch, its result then accounting for what was already booked here: what was
   booked of each stream is remembered, and a later usage frame for that stream goes on less what was booked of it (its
   cost stands whole, since nothing booked carried one). Remembered for as long as the runner keeps a turn's frames, and
   on disk (openRunnerSpend), since the common way to lose a relay is this sandbox restarting: every runner link drops
   with it, each relayed turn books what it owes as its dispatch unwinds, and the runner finishes the turn and hands its
   result to the dispatch after the restart, whose usage frame would otherwise count the booked tokens twice. A cache
   file: one this build cannot read only costs that netting, never a turn. */

type SpendFrame = Extract<AgentEvent, { kind: "spend" }>;

interface Tokens {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
}

const ZERO: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const each = (left: Tokens, right: Tokens, pick: (a: number, b: number) => number): Tokens => ({
    input: pick(left.input, right.input),
    output: pick(left.output, right.output),
    cacheRead: pick(left.cacheRead, right.cacheRead),
    cacheWrite: pick(left.cacheWrite, right.cacheWrite),
});
const plus = (a: number, b: number): number => a + b;
const less = (a: number, b: number): number => Math.max(0, a - b);
const isEmpty = (tokens: Tokens): boolean => tokens.input === 0 && tokens.output === 0 && tokens.cacheRead === 0 && tokens.cacheWrite === 0;

const tokensOf = (frame: SpendFrame): Tokens => ({
    input: frame.inputTokens,
    output: frame.outputTokens,
    cacheRead: frame.cacheReadTokens,
    cacheWrite: frame.cacheCreationTokens,
});

// How long what was booked of a stream waits for the usage frame that accounts for it: the runner keeps a finished
// turn's frames a day (runners/held-turns/remote-turns.ts), and a turn that finishes after that never comes home.
const BOOKED_KEPT_MS = 25 * 60 * 60_000;
// A bound for streams whose turns never come home within that.
const BOOKED_MAX = 1_000;

// What this sandbox booked of a stream that no usage frame has accounted for yet: the tokens, and the stream's running
// total they reach, which its later `spend` frames are read from.
interface Booked {
    readonly tokens: Tokens;
    readonly through: Tokens;
    readonly at: number;
}

const booked = new Map<string, Booked>();

const TokensSchema = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() });
const BookedFileSchema = z.array(z.tuple([z.string(), z.object({ tokens: TokensSchema, through: TokensSchema, at: z.number() })]));
type BookedFile = z.infer<typeof BookedFileSchema>;

// The file the book is kept in once openRunnerSpend named it, and the load that fills the book from it.
let file: JsonFile<BookedFile> | undefined;
let loaded: Promise<void> | undefined;

// The book as it stands, written after each change; oldest first, as the map holds it. A write that fails costs only
// the netting of a turn that finishes after a restart, so it is not waited on.
const save = (): void => {
    const entries: BookedFile = [...booked];
    // allow(silent-catch): the book stays right in memory; only a restart before the next write would miss this change.
    void file?.update(() => entries).catch(() => undefined);
};

const keep = (stream: string, entry: Booked): void => {
    booked.delete(stream);
    booked.set(stream, entry);
    for (const [key, value] of booked) {
        if (booked.size <= BOOKED_MAX && entry.at - value.at < BOOKED_KEPT_MS) {
            break;
        }
        booked.delete(key);
    }
    save();
};

const settle = (stream: string): void => {
    if (booked.delete(stream)) {
        save();
    }
};

/**
 * The book kept under `historyRoot`, read into memory once: what earlier runs of this sandbox booked and no usage frame
 * accounted for yet, past what BOOKED_KEPT_MS keeps. Awaited before a relay's first frame is passed.
 */
export const openRunnerSpend = (historyRoot: string, now: () => number = Date.now): Promise<void> => {
    if (loaded !== undefined) {
        return loaded;
    }
    const opened = cacheFile<BookedFile>(join(historyRoot, "runner-spend-booked.json"), {
        parse: (raw) => BookedFileSchema.safeParse(raw).data,
        fallback: () => [],
        mode: 0o600,
    });
    file = opened;
    loaded = opened.read().then((entries) => {
        const at = now();
        for (const [stream, entry] of entries) {
            if (!booked.has(stream) && at - entry.at < BOOKED_KEPT_MS) {
                booked.set(stream, entry);
            }
        }
    });
    return loaded;
};

/** Forgets every stream booked so far, and the file it was kept in; for tests. */
export const resetRunnerSpend = (): void => {
    booked.clear();
    file = undefined;
    loaded = undefined;
};

// One stream as this dispatch has it: the most its `spend` frames said, and how much of that is on the books (by a usage
// frame, or booked as owed here or by an earlier dispatch).
interface StreamState {
    latest: Tokens;
    accounted: Tokens;
}

// A stream as a frame of it finds it, and what the streams it ended owe, which goes on before that frame.
interface Opened {
    readonly state: StreamState;
    readonly before: readonly AgentEvent[];
}

export interface RunnerSpend {
    /** The frames that go on in place of this one, in order: a usage frame net of what was booked of its stream, and
     *  ahead of a new stream's first frame, or of `done`, what the streams before it owe. */
    readonly pass: (event: AgentEvent) => readonly AgentEvent[];
    /** What every stream counted that nothing accounted for, as one usage frame, booked as it is answered; undefined
     *  when nothing is owed. For a relay that ended without its `done`. */
    readonly owed: () => UsageFrame | undefined;
}

/** The book for one dispatch's relayed frames; `account` is the one its frames were attributed to, read when owed spend
 *  goes on. */
export const runnerSpend = (account: () => string | undefined, now: () => number = Date.now): RunnerSpend => {
    const streams = new Map<string, StreamState>();

    // What the given streams owe, booked, as one usage frame.
    const owedBy = (keys: readonly string[]): UsageFrame | undefined => {
        let total = ZERO;
        for (const key of keys) {
            const state = streams.get(key);
            if (state === undefined) {
                continue;
            }
            const owed = each(state.latest, state.accounted, less);
            if (isEmpty(owed)) {
                continue;
            }
            total = each(total, owed, plus);
            keep(key, { tokens: each(booked.get(key)?.tokens ?? ZERO, owed, plus), through: state.latest, at: now() });
            state.accounted = state.latest;
        }
        if (isEmpty(total)) {
            return undefined;
        }
        return {
            kind: "usage",
            ...opt("account", account()),
            inputTokens: total.input,
            outputTokens: total.output,
            cacheReadTokens: total.cacheRead,
            cacheCreationTokens: total.cacheWrite,
        };
    };

    // The stream's state, opened where an earlier dispatch's booking left it; a stream seen for the first time ends
    // every stream before it, whose owed spend comes back to go on first.
    const opened = (stream: string): Opened => {
        const kept = streams.get(stream);
        if (kept !== undefined) {
            return { state: kept, before: [] };
        }
        const earlier = owedBy([...streams.keys()]);
        const from = booked.get(stream)?.through ?? ZERO;
        const state: StreamState = { latest: from, accounted: from };
        streams.set(stream, state);
        return { state, before: earlier === undefined ? [] : [earlier] };
    };

    // A usage frame for a stream, less what was booked of it and not yet accounted for.
    const net = (frame: UsageFrame, stream: string): UsageFrame => {
        const prior = booked.get(stream);
        if (prior === undefined) {
            return frame;
        }
        settle(stream);
        const minus = (value: number | undefined, by: number): number | undefined => (value === undefined ? undefined : less(value, by));
        return {
            ...frame,
            ...opt("inputTokens", minus(frame.inputTokens, prior.tokens.input)),
            ...opt("outputTokens", minus(frame.outputTokens, prior.tokens.output)),
            ...opt("cacheReadTokens", minus(frame.cacheReadTokens, prior.tokens.cacheRead)),
            ...opt("cacheCreationTokens", minus(frame.cacheCreationTokens, prior.tokens.cacheWrite)),
        };
    };

    return {
        pass: (event) => {
            if (event.kind === "spend") {
                const { state, before } = opened(event.stream);
                state.latest = each(state.latest, tokensOf(event), Math.max);
                return [...before, event];
            }
            if (event.kind === "usage" && event.stream !== undefined) {
                const { state, before } = opened(event.stream);
                const netted = net(event, event.stream);
                state.accounted = each(state.accounted, state.latest, Math.max);
                return [...before, netted];
            }
            if (event.kind === "done") {
                const owed = owedBy([...streams.keys()]);
                return owed === undefined ? [event] : [owed, event];
            }
            return [event];
        },
        owed: () => owedBy([...streams.keys()]),
    };
};
