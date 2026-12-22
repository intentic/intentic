import { randomUUID } from "node:crypto";
import { unlessAborted, within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppEnv } from "../../../app-env.js";
import type { RpcMessage } from "../turn-mounts.js";

// A call that outlasts the one HTTP exchange its client allows it, carried over several. For a runtime whose MCP client
// drops any exchange at a fixed age, whatever is said on it, and picks a stream up again by `Last-Event-ID`
// (LeaseOptions.exchangeLimitMs): a call still running after QUIET_MS is answered with an event stream that opens on an
// event id, the door ends that stream before the client would, and the client's GET with the id carries the same call on
// until its answer goes out (MCP's Streamable HTTP, SEP-1699).
// (2026-12-22) Until then the door said nothing before a tool was done. Devin's client dropped the request at 120 s, SENT
// THE CALL AGAIN on a new connection, and at 240 s told its model "Failed to connect to MCP server 'browser'": x-live's
// four-minute watch of a page ran twice and failed, as did every longer wait on a subagent or on a person's answer.
// Rejected: a heartbeat on one long stream, since Devin's limit counts the exchange's age and not its silence (measured
// on 3000.17.27: a stream with a comment every 15 s was dropped at 120.0 s like a silent one).

// Long enough that nearly every call stays one JSON body.
const QUIET_MS = 10_000;
// How far short of the client's limit the door ends a stream: past it the client would take the end for a failure, and a
// stalled event loop has been seen to run timers five seconds late.
const MARGIN_MS = 30_000;
// How long the client is told to wait before it comes back, and how long the call then waits for it before it is stopped.
const RETRY_MS = 250;
const RETURN_MS = 30_000;

export type RpcPayload = RpcMessage | readonly RpcMessage[];

// Whose call it is: a stream is only picked up at the mount, and by the bearer, its call was made with.
export interface CallOwner {
    readonly mount: string;
    readonly bearer: string;
}

interface OpenCall {
    readonly eventId: string;
    readonly owner: CallOwner;
    // Settles with the messages to send, a failure as each request's error: the status has said 200 by then.
    readonly answers: Promise<{ readonly messages: readonly RpcMessage[] }>;
    readonly stop: () => void;
    // The exchange that carries it now, so the end of an earlier one says nothing about the call.
    exchange: number;
    // Runs while no exchange carries it.
    away: NodeJS.Timeout | undefined;
}

export interface ResumableCalls {
    // Answers what a client posted: as JSON when it is done soon, else over as many exchanges as it takes. `start` is
    // handed the call's own signal, which outlives an exchange the door ended and fires once the client has left.
    readonly answer: (
        c: Context<AppEnv>,
        asked: RpcPayload,
        start: (signal: AbortSignal) => Promise<RpcPayload | undefined>,
        owner: CallOwner,
        exchangeLimitMs: number,
    ) => Promise<Response>;
    // The stream a client came back for, or undefined when this owner has no such call.
    readonly resume: (c: Context<AppEnv>, eventId: string | undefined, owner: CallOwner, exchangeLimitMs: number) => Response | undefined;
}

const messagesOf = (payload: RpcPayload | undefined): readonly RpcMessage[] =>
    // SAFETY: Array.isArray does not narrow a readonly array out of the union; what is not one is the single message.
    payload === undefined ? [] : Array.isArray(payload) ? payload : [payload as RpcMessage];

/** An answer as one HTTP body: JSON, or 202 where nothing in what was posted expects one. */
export const answeredAtOnce = (c: Context<AppEnv>, answer: RpcPayload | undefined): Response =>
    messagesOf(answer).length === 0 ? c.body(null, 202) : c.json(answer);

export const createResumableCalls = (): ResumableCalls => {
    const open = new Map<string, OpenCall>();
    const forget = (call: OpenCall): void => {
        clearTimeout(call.away);
        open.delete(call.eventId);
    };
    const abandon = (call: OpenCall): void => {
        forget(call);
        call.stop();
    };
    // One exchange of a call: its event id first, then its answer, or the stream's end after `forMs` with the call running on.
    const carry = (c: Context<AppEnv>, call: OpenCall, forMs: number): Response => {
        clearTimeout(call.away);
        call.exchange += 1;
        const exchange = call.exchange;
        return streamSSE(c, async (sse) => {
            const client = new AbortController();
            sse.onAbort(() => client.abort());
            await sse.write(`id: ${call.eventId}\nretry: ${String(RETRY_MS)}\ndata: \n\n`);
            const ended = await within(unlessAborted(call.answers, client.signal, "left" as const), forMs, "later" as const);
            if (ended === "left") {
                // Before the door ended it, so the client gave the call up; unless a later exchange already carries it.
                if (exchange === call.exchange) {
                    abandon(call);
                }
                return;
            }
            if (ended === "later") {
                call.away = setTimeout(() => abandon(call), RETURN_MS);
                return;
            }
            forget(call);
            for (const message of ended.messages) {
                await sse.writeSSE({ event: "message", data: JSON.stringify(message) });
            }
        });
    };
    return {
        answer: async (c, asked, start, owner, exchangeLimitMs) => {
            const stopped = new AbortController();
            const stop = (): void => stopped.abort();
            const client = c.req.raw.signal;
            client.addEventListener("abort", stop, { once: true });
            const answering = start(stopped.signal);
            const requests = messagesOf(asked).filter((message) => message.method !== undefined && message.id !== undefined);
            if (requests.length === 0 || !(c.req.header("accept") ?? "").includes("text/event-stream")) {
                return answeredAtOnce(c, await answering);
            }
            const soon = await within(
                answering.then((answer) => ({ answer })),
                QUIET_MS,
                undefined,
            );
            if (soon !== undefined) {
                return answeredAtOnce(c, soon.answer);
            }
            // From here an exchange's end is read off its stream (carry), which knows whether the door ended it.
            client.removeEventListener("abort", stop);
            const call: OpenCall = {
                eventId: randomUUID(),
                owner,
                answers: answering.then(
                    (answer) => ({ messages: messagesOf(answer) }),
                    (error: unknown) => ({
                        messages: requests.map(({ id }) => ({
                            jsonrpc: "2.0" as const,
                            id: id ?? null,
                            error: { code: -32603, message: errorMessage(error) },
                        })),
                    }),
                ),
                stop,
                exchange: 0,
                away: undefined,
            };
            open.set(call.eventId, call);
            return carry(c, call, exchangeLimitMs - MARGIN_MS - QUIET_MS);
        },
        resume: (c, eventId, owner, exchangeLimitMs) => {
            const call = eventId === undefined ? undefined : open.get(eventId);
            return call === undefined || call.owner.mount !== owner.mount || call.owner.bearer !== owner.bearer
                ? undefined
                : carry(c, call, exchangeLimitMs - MARGIN_MS);
        },
    };
};
