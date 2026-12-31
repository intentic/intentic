import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, request, type Server, type ServerResponse } from "node:http";
import { sleep } from "@intentic/base/async";
import { GATE_SERVER, PRE_TOOL_USE, refusal } from "../../../../guard/gate-words.js";
import { forwardHeaders } from "../../../../http/forward-headers.js";
import { LOCAL_SOCKET_SERVER } from "../../../../http/local-socket-server.js";
import { DOOR_CLOSED, isAskedAgain, UNKNOWN_OUTCOME } from "../asked-again.js";

/* WHAT A HELD AGENT REACHES THE DAEMON'S DOOR THROUGH (`/mcp/<server>`, agent/tools/turn-mounts.routes.ts). An agent that
 * outlives the daemon goes on calling its tools and its hooks while there is none, and a hook nobody answers is one Codex
 * takes for a yes. So its calls go to this program, which outlives the daemon as the agent's holder does (README of
 * _sandbox/run-holder), and each of them waits here until a daemon answers it:
 *
 * - One that never reached a daemon is made once there is one. So is one the daemon did not know the caller of: a daemon
 *   that has not come to this turn yet, whose gate and cards are not there to ask either.
 * - One that was with the daemon as it went is made again where that is the same call twice (asked-again.ts, and every
 *   question to the policy gate). Any other is answered that nobody knows what it did. A daemon that stops in order says so
 *   itself, of each call it leaves (DOOR_CLOSED), and that is no answer either.
 * - A question to the gate is only ever answered with a decision. Where none is to be had, the call it is about does not run.
 *
 * It imports nothing of the daemon but words: it runs for as long as one agent does, beside every other one.
 */

/** As long as an agent nobody comes for goes on (holder-client.ts NOBODY_CAME_MS): what waits longer has nobody to wait for. */
const PATIENCE_MS = 10 * 60_000;
// How long the gate may go without a decision while the daemon is there: one that is stopping answers what it cannot finish.
const UNDECIDED_MS = 60_000;
const AGAIN_MS = 250;
// A call that was with the daemon for this long was being answered, so the wait for the next daemon starts anew.
const WAS_THERE_MS = 5_000;

// What netd says for a daemon that is not there (_sandbox/netd, src/answer.blood and src/proxy.blood): the first of a request
// it never handed on, the second of one it had.
export const NETD_AWAY = { status: 503, says: "the sandbox daemon is restarting" } as const;
export const NETD_CUT = { status: 502, says: "the daemon did not answer" } as const;

const TOO_LONG = "The sandbox has been restarting for too long, so nothing could check this call against your owner's rules and it did not run.";
const NOT_MADE = "The sandbox has been restarting for too long, so this call was not made.";

interface RelayTimes {
    readonly patienceMs?: number;
    readonly undecidedMs?: number;
    readonly againMs?: number;
}

interface Call {
    readonly id: string | number | null;
    readonly tool: string;
}

// One request of the agent's, whole.
interface Asked {
    readonly method: string;
    readonly path: string;
    readonly headers: IncomingHttpHeaders;
    readonly body: Buffer;
    readonly server: string;
    readonly calls: readonly Call[];
    readonly batch: boolean;
}

type Came =
    | { readonly kind: "answer"; readonly status: number; readonly headers: IncomingHttpHeaders; readonly body: Buffer }
    // An answer its client reads as it comes.
    | { readonly kind: "stream"; readonly response: IncomingMessage }
    // Never handed to a daemon.
    | { readonly kind: "away" }
    // Handed to one that went before it answered.
    | { readonly kind: "cut" };

// The body goes on whole and as it is, so only its length is said anew.
const passedOn = (headers: IncomingHttpHeaders): Headers =>
    forwardHeaders(
        new Headers(Object.entries(headers).flatMap(([name, value]) => (value === undefined ? [] : [value].flat().map((one): [string, string] => [name, one])))),
        ["host", "content-length"],
    );

const whole = async (message: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of message) {
        chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
};

const jsonIn = (text: string): unknown => {
    try {
        return JSON.parse(text);
    } catch {
        // not ours to judge: the daemon says what it makes of it.
        return undefined;
    }
};

interface Rpc {
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: { readonly name?: unknown };
    readonly result?: { readonly isError?: unknown; readonly content?: readonly { readonly text?: unknown }[] };
    readonly error?: { readonly message?: unknown };
}

const PREFIX = "/mcp/";
// The privacy shield's proxy before a server (privacy/gateway/mcp-route.ts), where a runtime whose answers nothing else reads
// makes its calls (runtimes/cursor/cursor-shield.ts). Its address names no server, so no call there is known for one to repeat.
const SHIELDED_PREFIX = "/privacy/mcp/";

const messagesIn = (said: unknown): Rpc[] => (Array.isArray(said) ? said : [said]).filter((message): message is Rpc => typeof message === "object" && message !== null);

const askedOf = async (incoming: IncomingMessage): Promise<Asked> => {
    const body = await whole(incoming);
    const said = jsonIn(body.toString("utf8"));
    const path = incoming.url ?? "/";
    return {
        method: incoming.method ?? "GET",
        path,
        headers: incoming.headers,
        body,
        server: path.startsWith(PREFIX) ? decodeURIComponent(path.slice(PREFIX.length).split(/[/?]/u)[0] ?? "") : "",
        calls: messagesIn(said).flatMap(({ id, method, params }) => (method === "tools/call" ? [{ id: id ?? null, tool: String(params?.name) }] : [])),
        batch: Array.isArray(said),
    };
};

const leavesIt = (answered: string): boolean => answered.includes(DOOR_CLOSED) && messagesIn(jsonIn(answered)).some(({ error }) => error?.message === DOOR_CLOSED);

const ask = (daemon: string, { method, path, headers, body }: Asked, signal: AbortSignal): Promise<Came> =>
    new Promise((resolve) => {
        const cut = (): void => resolve({ kind: "cut" });
        // A connection of its own: one kept from before may have been closed by a daemon that is gone, and would not say which.
        const sent = request(new URL(path, daemon), { method, headers: { ...Object.fromEntries(passedOn(headers)), "content-length": body.length }, agent: false, signal }, (response) => {
            if (String(response.headers["content-type"]).startsWith("text/event-stream")) {
                resolve({ kind: "stream", response });
                return;
            }
            whole(response).then((answered) => {
                const status = response.statusCode ?? 502;
                const says = answered.toString("utf8", 0, 200);
                if (status === NETD_AWAY.status && says === NETD_AWAY.says) {
                    resolve({ kind: "away" });
                } else if (!response.complete || (status === NETD_CUT.status && says === NETD_CUT.says) || leavesIt(answered.toString("utf8"))) {
                    cut();
                } else {
                    resolve({ kind: "answer", status, headers: response.headers, body: answered });
                }
            }, cut);
        });
        sent.on("error", (error: NodeJS.ErrnoException) => resolve({ kind: error.code === "ECONNREFUSED" || error.code === "ConnectionRefused" ? "away" : "cut" }));
        sent.end(body);
    });

// Whether what came is the gate's decision: a hook reads anything else as no objection.
const decides = (came: Extract<Came, { kind: "answer" }>): boolean => {
    const { result } = (jsonIn(came.body.toString("utf8")) ?? {}) as Rpc;
    const decision = result?.isError === true ? undefined : jsonIn(String(result?.content?.[0]?.text));
    return came.status === 200 && typeof decision === "object" && decision !== null;
};

const write = (answer: ServerResponse, status: number, headers: IncomingHttpHeaders, body: Buffer): void => {
    answer.setHeaders(passedOn(headers)).writeHead(status, { "content-length": body.length });
    answer.end(body);
};

const toolSays = (text: string, isError: boolean) => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

const answersTo = ({ calls }: Asked, resultOf: (call: Call) => object): object[] => calls.map((call) => ({ jsonrpc: "2.0", id: call.id, result: resultOf(call) }));

const answerCalls = (answer: ServerResponse, asked: Asked, resultOf: (call: Call) => object): void => {
    const answers = answersTo(asked, resultOf);
    write(answer, 200, { "content-type": "application/json" }, Buffer.from(JSON.stringify(asked.batch ? answers : answers[0]), "utf8"));
};

const nobodyKnows = (): object => toolSays(UNKNOWN_OUTCOME, true);

// An answer its client reads as it comes. One the daemon went away under ends with what became of its calls.
const stream = async (response: IncomingMessage, asked: Asked, answer: ServerResponse, gone: AbortSignal): Promise<void> => {
    answer.setHeaders(passedOn(response.headers)).writeHead(response.statusCode ?? 200);
    try {
        for await (const chunk of response) {
            if (!answer.write(chunk)) {
                await once(answer, "drain", { signal: gone });
            }
        }
    } catch {
        for (const said of gone.aborted ? [] : answersTo(asked, nobodyKnows)) {
            answer.write(`event: message\ndata: ${JSON.stringify(said)}\n\n`);
        }
    }
    answer.end();
};

// Nobody came: said so that nothing takes it for a yes, or for a call that ran.
const giveUp = (answer: ServerResponse, asked: Asked): void => {
    if (asked.calls.length === 0) {
        write(answer, NETD_AWAY.status, { "content-type": "text/plain; charset=utf-8" }, Buffer.from(NETD_AWAY.says, "utf8"));
        return;
    }
    answerCalls(answer, asked, ({ tool }) =>
        asked.server === GATE_SERVER ? toolSays(JSON.stringify(tool === PRE_TOOL_USE ? refusal(TOO_LONG) : {}), false) : toolSays(NOT_MADE, true),
    );
};

const relay = async (daemon: string, asked: Asked, answer: ServerResponse, gone: AbortSignal, times: Required<RelayTimes>): Promise<void> => {
    const gate = asked.server === GATE_SERVER && asked.calls.length > 0;
    const repeats = gate || asked.calls.every(({ tool }) => isAskedAgain(asked.server, tool));
    // Since when it has gone unanswered, and with the daemon there undecided.
    let waiting: number | undefined;
    let undecided: number | undefined;
    // allow(product-polling): a daemon that starts is no child of this program and says nothing to it, so it is asked until it answers.
    while (!gone.aborted) {
        const began = Date.now();
        const came = await ask(daemon, asked, gone);
        if (gone.aborted) {
            return;
        }
        if (came.kind === "stream") {
            return stream(came.response, asked, answer, gone);
        }
        const now = Date.now();
        // A 401 is a daemon that does not know this turn: not yet, or no more, and then its agent is about to end.
        if (came.kind === "answer" && came.status !== 401) {
            if (!gate || decides(came)) {
                write(answer, came.status, came.headers, came.body);
                return;
            }
            undecided ??= now;
        }
        if (came.kind === "cut" && !repeats) {
            answerCalls(answer, asked, nobodyKnows);
            return;
        }
        waiting = waiting === undefined || now - began > WAS_THERE_MS ? now : waiting;
        if (now - waiting > times.patienceMs || (undecided !== undefined && now - undecided > times.undecidedMs)) {
            giveUp(answer, asked);
            return;
        }
        await sleep(times.againMs, { signal: gone });
    }
};

/** Answers for the door of the daemon at `daemon`, whether one is there or not. */
export const createDoorRelay = (daemon: string, { patienceMs = PATIENCE_MS, undecidedMs = UNDECIDED_MS, againMs = AGAIN_MS }: RelayTimes = {}): Server => {
    const server = createServer(LOCAL_SOCKET_SERVER, (incoming, answer) => {
        // The agent's client that hangs up takes its call with it, at the daemon too.
        const gone = new AbortController();
        answer.on("close", () => {
            if (!answer.writableFinished) {
                gone.abort();
            }
        });
        if (![PREFIX, SHIELDED_PREFIX].some((prefix) => incoming.url?.startsWith(prefix) === true)) {
            write(answer, 404, {}, Buffer.alloc(0));
            return;
        }
        askedOf(incoming)
            .then((asked) => relay(daemon, asked, answer, gone.signal, { patienceMs, undecidedMs, againMs }))
            .catch(() => answer.destroy());
    });
    // The agent's client keeps its connections for later calls, and one closed under it fails the call that takes it.
    server.keepAliveTimeout = 0;
    return server;
};
