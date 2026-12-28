import { changedAnswer } from "../../http/rpc-answers.js";
import { isList, isRecord, type Json } from "../../privacy/gateway/protocols/walk.js";
import type { SilenceLimit } from "./mcp-call-deadline.js";

// The answer to a tool call as the door waits on it (mcp-call-deadline.ts): each piece that arrives starts the wait again,
// and a server that goes silent has its call ended in words the agent reads, whether its answer had begun or not.

/** One tool call a request carries. */
export interface CalledTool {
    readonly id: Json;
    readonly tool: string;
}

export interface WaitedCall {
    readonly server: string;
    readonly calls: readonly CalledTool[];
    readonly silence: SilenceLimit;
    readonly silenceMs: number;
    // The call's own: a client that left, or a connection cut, is no silence of the server's.
    readonly signal: AbortSignal;
}

/** A call that failed, answered as the tool's own error, the way a server says one did, so the model reads why. */
export const failedCall = (id: Json, why: string): Json => ({
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: why }], isError: true },
});

/** Whether the server's silence is what ended the exchange. */
export const wentSilent = ({ silence, signal }: WaitedCall): boolean => silence.signal.aborted && !signal.aborted;

const spoken = (ms: number): string => (ms < 60_000 ? `${String(ms / 1000)} s` : `${String(Math.round(ms / 60_000))} minutes`);

/** What the agent reads for each call the server went silent on. */
export const silentAnswers = ({ server, silenceMs }: WaitedCall, calls: Iterable<CalledTool>): Json[] =>
    Array.from(calls, ({ id, tool }) =>
        failedCall(
            id,
            `"${server}" sent nothing for ${spoken(silenceMs)} while the ${tool} call ran, so the sandbox stopped waiting. The server may still be working on it: check whether it did before calling again.`,
        ),
    );

// The stream passed through as it comes; where the server's silence ends it, the calls it never answered are answered here.
const endedInWords = (body: ReadableStream<Uint8Array>, waited: WaitedCall, open: ReadonlyMap<string, CalledTool>): ReadableStream<Uint8Array> => {
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) {
                    controller.close();
                } else {
                    controller.enqueue(value);
                }
            } catch (error) {
                if (!wentSilent(waited)) {
                    controller.error(error);
                    return;
                }
                for (const answer of silentAnswers(waited, open.values())) {
                    controller.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify(answer)}\n\n`));
                }
                controller.close();
            }
        },
        cancel: (reason) => reader.cancel(reason),
    });
};

/**
 * The body to answer a tool call with, every message through `mask`. A JSON body is read whole here, so silence in it
 * rejects (`wentSilent`); an event stream goes out event by event, only whole ones, and ends in words if it goes silent.
 */
export const waitedAnswer = async (
    upstream: Response,
    waited: WaitedCall,
    mask: ((message: Json) => Promise<Json>) | undefined,
): Promise<BodyInit | null> => {
    const { silence } = waited;
    silence.heard();
    if (upstream.body === null) {
        return null;
    }
    const heard = upstream.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform: (chunk, controller) => {
                silence.heard();
                controller.enqueue(chunk);
            },
        }),
    );
    const open = new Map(waited.calls.map((call) => [JSON.stringify(call.id), call]));
    const passed = async (message: Json): Promise<Json> => {
        for (const one of isList(message) ? message : [message]) {
            // An answer, not a request or a notification of the server's own.
            if (isRecord(one) && one["method"] === undefined) {
                open.delete(JSON.stringify(one["id"]));
            }
        }
        return mask === undefined ? message : mask(message);
    };
    const body = await changedAnswer(new Response(heard, { status: upstream.status, headers: upstream.headers }), passed);
    return body instanceof ReadableStream ? endedInWords(body, waited, open) : body;
};
