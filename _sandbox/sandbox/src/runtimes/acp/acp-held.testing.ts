import { unstubbed } from "@intentic/testing";
import type { HeldLogs } from "../../agent/run/held/held-engine.js";
import { HeldRun, type HeldTakeover } from "../../agent/run/held/held-run.js";
import { programNow } from "../../agent/run/held/program-now.js";
import { messagesIn } from "../../agent/run/held/request-lines.js";
import { createHoldingsIndex, type Share } from "../../conversations/actor/conversation-holdings.js";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { AcpPast, acpHeld } from "./acp-held.js";
import { type AcpConnections, createAcpConnections } from "./acp-connection.js";
import type { AcpLaunch } from "./acp-spawn.js";

/* An ACP agent that outlived its daemon, for the tests of the client that goes on with it: what the daemon before told it and
 * what it said, as its holder keeps both, and a script for what it does from there on. */

export type Message = ReturnType<typeof messagesIn>[number];

// Any program will do: nothing here starts it.
export const LAUNCH: AcpLaunch = { argv: [process.execPath, "acp"], env: {} };
const PROGRAM = { program: { args: ["acp"], version: await programNow(process.execPath) } };

const log = (messages: readonly object[]): string => messages.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join("");

export const acpLogs = (told: readonly object[], said: readonly object[] = [], { notes = [], ended = false }: { readonly notes?: readonly unknown[]; readonly ended?: boolean } = {}): HeldLogs => ({
    input: log(told),
    output: Buffer.from(log(said)),
    notes: [PROGRAM, ...notes],
    ended,
});

const ENGINE = acpHeld("The agent");

export const pastIn = (logs: HeldLogs): AcpPast => {
    const past = ENGINE.past(logs);
    if (!(past instanceof AcpPast)) {
        throw new Error("not" in past ? past.not : "not an ACP agent's past");
    }
    return past;
};

/** Why an agent with these logs is not gone on with. */
export const refusalOf = (logs: HeldLogs): string | undefined => {
    const past = ENGINE.past(logs);
    return "not" in past ? past.not : undefined;
};

export interface HeldAgent {
    readonly held: HeldRun;
    /** All this daemon said to it. */
    readonly heard: readonly Message[];
    /** What it says by itself. */
    readonly say: (...messages: readonly object[]) => void;
    /** What was said of it in the log. */
    readonly warned: readonly unknown[];
    readonly connections: AcpConnections;
}

/** The agent of `logs`, still at work; `live` is what it does on hearing a message. */
export const heldAcp = (logs: HeldLogs, live: (message: Message, say: HeldAgent["say"]) => void = () => undefined): HeldAgent => {
    const heard: Message[] = [];
    const warned: unknown[] = [];
    let output: (bytes: Buffer) => void = () => undefined;
    const say = (...messages: readonly object[]): void => output(Buffer.from(log(messages)));
    const share: Share = new Map();
    const logger = { info: () => undefined, warn: (about: unknown) => void warned.push(about) };
    const nobody = { pid: 1, startTimeTicks: 0 };
    const takeover: HeldTakeover = {
        record: { v: 1, run: "run-1", conversationId: "c1", turnId: "turn-1", runtime: "acp", engine: "acp", carriedCostUsd: 0, tokens: {}, holder: nobody, agent: nobody, logs: "/nowhere", settling: false, taken: [] },
        mark: { at: 0, rows: 0, standing: { writing: false, steerRows: [], steeredRows: [], unplaced: [] }, said: { count: 0, waiting: [] } },
        parked: [],
        cutAt: 0,
        engine: ENGINE,
        past: pastIn(logs),
        notes: logs.notes,
        source: {
            said: logs.output.length,
            open: (events) => {
                output = events.output;
                queueMicrotask(() => {
                    events.output(logs.output);
                    if (logs.ended) {
                        events.exit(0, null);
                    }
                });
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
    };
    const held = new HeldRun({ conversations: createHoldingsIndex(() => share), logger, conversationId: "c1", run: "run-1", logs: "/nowhere" }, takeover);
    held.prepare({ turnId: "turn-1", runtime: "acp", engine: "acp", tokens: {} }, "ns", ENGINE);
    // No command may run here: a test that lets one has none to run it.
    const runner = unstubbed<TerminalRunner>("terminal", { visible: true });
    // SAFETY: a connection says what it does through these two, and nothing else of a logger.
    return { held, heard, say, warned, connections: createAcpConnections(logger as never, runner) };
};
