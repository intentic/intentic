import { Readable, Writable } from "node:stream";
import { within, withTimeout } from "@intentic/base/async";
import { webStream } from "@intentic/base/web-stream";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { endOf } from "../../agent/run/held/said-lines.js";
import { workloadStamp } from "../../seams/workload-stamp.js";
import type { Workload } from "../../workload/workload-class.js";
import { outputTail } from "../stdio/child-output.js";
import type { AcpConnection } from "./acp-connection.js";
import type { TurnHooks } from "./acp-routing.js";
import { acpSdk } from "./acp-sdk.js";
import { type AcpLaunch, type AgentProcess, commandOf, type MessageStream, startAgent, STDERR_TAIL } from "./acp-spawn.js";

// THE AGENT PROCESS OF ONE TURN THAT OUTLIVES THE DAEMON (acp-held.ts), as its connection has it: started through what holds
// it, each of its messages known by where it ends in all the agent said, and ended with its turn.

/** A turn whose agent is held, for the connection it is given one of its own on. */
export interface HeldTurn {
    readonly held: HeldRun;
    /** The session it goes on with, which another process of the agent may have open. */
    readonly sessionId: string | undefined;
    readonly conversationId: string | undefined;
    readonly spawnDepth: number;
}

/**
 * How far the connection is into what the agent said (agent/run/held/held-position.ts). The protocol's client is handed one
 * message at a time and asks for the next once it is done with the last, so what a message draws is drawn while it is the one
 * the client is on.
 */
export class AgentPosition {
    /** Where the message the client is on ends. */
    on: number | undefined;
    private over = 0;
    private answered = 0;
    private tell: (at: number) => void = () => undefined;

    /** The client is handed one more; `answers`, where it answers something the client asked. */
    handed(at: number | undefined, answers: boolean): void {
        this.on = at;
        if (answers && at !== undefined) {
            this.answered = at;
        }
    }

    /** It is done with the one it was on. */
    done(): void {
        if (this.on !== undefined) {
            this.over = this.on;
            this.on = undefined;
            this.tell(this.over);
        }
    }

    /** `tell` hears of each message the client is done with, and of the last one before it listened. Answers the end of that. */
    heardBy(tell: (at: number) => void): () => void {
        this.tell = tell;
        if (this.over > 0) {
            tell(this.over);
        }
        return () => {
            this.tell = () => undefined;
        };
    }

    /** Where all that was handled ends: the answer to a prompt is the message its turn ends on. */
    get reached(): number {
        return Math.max(this.over, this.answered);
    }
}

/** `stream` as its client reads it, with `position` told as it does. */
const positioned = ({ readable, writable }: MessageStream, position: AgentPosition): MessageStream => {
    const reader = readable.getReader();
    return {
        writable,
        // Nothing is read ahead: asked for the next message, the client has handled the last.
        readable: new ReadableStream(
            {
                pull: async (controller) => {
                    position.done();
                    const { done, value } = await reader.read();
                    if (done) {
                        controller.close();
                        return;
                    }
                    const { at: _at, ...message } = value as typeof value & { readonly at?: number };
                    position.handed(endOf(value), !("method" in value));
                    // SAFETY: the message as it came, less the field the holder's reader wrote into its line.
                    controller.enqueue(message as typeof value);
                },
                cancel: (reason) => reader.cancel(reason),
            },
            { highWaterMark: 0 },
        ),
    };
};

/** The turn's agent, started through what holds it; undefined where the turn is not held after all. */
export const heldAgent = (launch: AcpLaunch, cwd: string, { held, conversationId, spawnDepth }: HeldTurn, position: AgentPosition): AgentProcess | undefined => {
    const [command, ...args] = commandOf(launch);
    const workload: Workload = { class: "agentRuntime", spawnDepth };
    // The turn's own, unlike the warm process: what it started is its conversation's, which the boot after a restart reads.
    const env = { ...process.env, ...launch.env, ...(conversationId === undefined ? {} : workloadStamp(conversationId)) };
    const stderr = outputTail(STDERR_TAIL);
    const child = held.spawn({
        workload,
        command,
        args,
        cwd,
        env,
        onStderr: stderr.append,
        dispose: async () => undefined,
        tree: true,
        direct: () => startAgent(workload, launch, cwd, env),
    });
    if (child === undefined) {
        return undefined;
    }
    const stream = acpSdk().ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, webStream<Uint8Array>(Readable.toWeb(child.stdout)));
    return {
        stream: positioned(stream, position),
        stderrTail: stderr.text,
        onExit: (heard) => void child.once("exit", heard),
        // What holds it hands on each thing it prints before it says it is gone.
        drained: Promise.resolve(),
        endInput: () => void child.stdin.end(),
        stop: () => void child.kill(),
    };
};

/**
 * Where an ask waits that no turn is there to answer: made while no daemon was, or before this one had its turn back. The
 * process is that turn's alone, so it is the turn's to answer, one of a subagent's session included. It is never let through
 * for want of one, as on the warm process a late ask is (acp-routing.ts); once the turn is over nobody will come, and
 * undefined says so.
 */
export const turnAwaited = () => {
    let bound: TurnHooks | undefined;
    let over = false;
    const waiting: ((hooks: TurnHooks | undefined) => void)[] = [];
    const answer = (hooks: TurnHooks | undefined): void => {
        for (const resolve of waiting.splice(0)) {
            resolve(hooks);
        }
    };
    return {
        turn: (): Promise<TurnHooks | undefined> => (bound !== undefined || over ? Promise.resolve(bound) : new Promise((resolve) => waiting.push(resolve))),
        bind: (hooks: TurnHooks): (() => void) => {
            bound = hooks;
            answer(hooks);
            return () => {
                bound = bound === hooks ? undefined : bound;
            };
        },
        end: (): void => {
            over = true;
            bound = undefined;
            answer(undefined);
        },
    };
};

// How long an agent may take to put its session away, and to end by itself once nothing more comes: less together than what
// holds it waits before it ends it (held-run.ts).
const CLOSES_WITHIN_MS = 1_000;
const ENDS_WITHIN_MS = 1_000;

/** Ends an agent whose turn is over, its session kept for the next turn's process to load. */
export const windDown = async ({ agent, capabilities }: Pick<AcpConnection, "agent" | "capabilities">, proc: AgentProcess, sessionId: string | undefined): Promise<void> => {
    const exited = new Promise<void>((resolve) => proc.onExit(() => resolve()));
    if (sessionId !== undefined && capabilities.sessionCapabilities?.close != null) {
        // one that refuses to, or takes longer, is ended all the same.
        await withTimeout(agent.request(acpSdk().methods.agent.session.close, { sessionId }), CLOSES_WITHIN_MS).catch(() => undefined);
    }
    proc.endInput();
    await within(exited, ENDS_WITHIN_MS, undefined);
};
