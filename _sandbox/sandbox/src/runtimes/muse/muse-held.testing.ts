import { createHoldingsIndex, type Share } from "../../conversations/actor/conversation-holdings.js";
import type { HeldLogs } from "../../agent/run/held/held-engine.js";
import { HeldRun, type HeldTakeover } from "../../agent/run/held/held-run.js";
import { messagesIn } from "../../agent/run/held/request-lines.js";
import { MUSE_HELD, MusePast } from "./muse-held.js";

/* A Muse host that outlived its daemon, for the tests of the client that goes on with it (muse-host.ts, muse-agent.ts):
 * what the daemon before told it and what it said, as its holder keeps both, and a script for what it does from there on.
 * The messages are Muse Code 1.5.5's, less the fields nobody here reads. */

export type Message = ReturnType<typeof messagesIn>[number];

const log = (messages: readonly object[]): string => messages.map((message) => `${JSON.stringify(message)}\n`).join("");

export const museLogs = (told: readonly object[], said: readonly object[] = [], ended = false): HeldLogs => ({ input: log(told), output: Buffer.from(log(said)), notes: [], ended });

export const pastIn = (logs: HeldLogs): MusePast => {
    const past = MUSE_HELD.past(logs);
    if (!(past instanceof MusePast)) {
        throw new Error("not" in past ? past.not : "not a Muse's past");
    }
    return past;
};

const heldRun = (takeover?: HeldTakeover): HeldRun => {
    const share: Share = new Map();
    const quiet = { info: () => undefined, warn: () => undefined };
    const held = new HeldRun({ conversations: createHoldingsIndex(() => share), logger: quiet, conversationId: "c1", run: "run-1", logs: "/nowhere" }, takeover);
    held.prepare({ turnId: "turn-1", runtime: "muse", engine: "muse", tokens: {} }, "ns", MUSE_HELD);
    return held;
};

/** What holds the host of a turn this daemon starts, for a test whose host is scripted (muse-host.testing.ts). */
export const heldFresh = (): HeldRun => heldRun();

/**
 * The host of `logs`, still at work: `heard` is all this daemon says to it, `live` what it does on hearing it, and `say` what
 * it says by itself. `at` is how far the rows go, and `waiting` what was said into the turn and not to it.
 */
export const heldMuse = (
    logs: HeldLogs,
    live: (message: Message, say: (...messages: readonly object[]) => void) => void = () => undefined,
    { at = 0, waiting = [] }: { readonly at?: number; readonly waiting?: readonly string[] } = {},
): { readonly held: HeldRun; readonly heard: readonly Message[]; readonly say: (...messages: readonly object[]) => void } => {
    const heard: Message[] = [];
    let output: (bytes: Buffer) => void = () => undefined;
    const say = (...messages: readonly object[]): void => output(Buffer.from(log(messages)));
    const past = pastIn(logs);
    const nobody = { pid: 1, startTimeTicks: 0 };
    const held = heldRun({
        record: { v: 1, run: "run-1", conversationId: "c1", turnId: "turn-1", runtime: "muse", engine: "muse", carriedCostUsd: 0, tokens: {}, holder: nobody, agent: nobody, logs: "/nowhere", settling: false, taken: [] },
        mark: { at, rows: 0, standing: { writing: false, steerRows: [], steeredRows: [], unplaced: [] }, said: { count: past.steered + waiting.length, waiting: [...waiting] } },
        parked: [],
        cutAt: 0,
        engine: MUSE_HELD,
        past,
        notes: [],
        source: {
            said: logs.output.length,
            open: (events) => {
                output = events.output;
                queueMicrotask(() => events.output(logs.output));
                return {
                    say: async (bytes) => {
                        for (const message of messagesIn(bytes.toString("utf8"))) {
                            heard.push(message);
                            live(message, say);
                        }
                    },
                    endInput: () => events.exit(0, null),
                    signal: () => events.exit(null, "SIGTERM"),
                    pause: () => undefined,
                    resume: () => undefined,
                };
            },
            close: () => undefined,
        },
    });
    return { held, heard, say };
};
