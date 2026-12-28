import { type Periodic, startPeriodic, within } from "@intentic/base/async";
import { HELD_STATUS_FIELD } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";

/* AN ANSWER THAT MAY TAKE MINUTES. A route that waits on something (a run's verdict, a subagent's end, a person's yes)
   and says nothing meanwhile is cut off on the way: an edge proxy (Cloudflare) gives up on an origin silent for 125 s and
   answers 524 in its place, and Node's fetch gives up after 300 s without headers or between chunks. On 2026-12-28 a
   runner's `wait` on its child, offered for up to 30 minutes, came back after 125 s as "it answered 524" while the child
   was fine. So the headers leave early and a space goes out every beat until the answer is known: whitespace is allowed
   before a JSON value, so a caller that reads the whole body parses it as ever, one of an older build included. */

/** Under both of those limits. */
export const HEARTBEAT_MS = 30_000;

// no-transform: compressing means reading the body whole, which would hold the headers and every heartbeat until the
// answer, here (compress-responses.ts) and at an edge proxy alike.
const HELD_HEADERS = { "content-type": "application/json; charset=UTF-8", "cache-control": "no-store, no-transform" };

const encoder = new TextEncoder();

/** `json` over a 200 that starts at once, a space now and every beat until it is known; `hungUp` hears a caller that left first. */
export const heldJson = (json: Promise<string>, { beatMs = HEARTBEAT_MS, hungUp }: { readonly beatMs?: number; readonly hungUp?: () => void } = {}): Response => {
    let beat: Periodic | undefined;
    let open = true;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            // allow(product-polling): a keepalive the edge proxy's idle limit requires on an open response, cleared at the answer.
            beat = startPeriodic({ warmupMs: 0, everyMs: beatMs, run: () => controller.enqueue(encoder.encode(" ")) });
            void json
                .then((text) => () => {
                    controller.enqueue(encoder.encode(text));
                    controller.close();
                })
                // Too late for a status of its own: a body cut short is what tells the caller there was no answer.
                .catch((error: unknown) => () => controller.error(error))
                .then((end) => {
                    beat?.dispose();
                    if (open) {
                        end();
                    }
                });
        },
        cancel() {
            open = false;
            beat?.dispose();
            hungUp?.();
        },
    });
    return new Response(body, { status: 200, headers: HELD_HEADERS });
};

// A late answer's body. Its 200 has gone out by then, so a status that is not one travels in the body (HELD_STATUS_FIELD).
const lateBody = async (answer: Promise<Response>): Promise<string> => {
    const response = await answer;
    const text = await response.text();
    // SAFETY: every route held this way answers a JSON object, its refusals too.
    return response.status === 200 ? text : JSON.stringify({ ...(JSON.parse(text) as object), [HELD_STATUS_FIELD]: response.status });
};

/**
 * A JSON route's answer as it stands when it comes within a beat, which nearly every one does; past that, held open
 * (heldJson). A caller that hangs up aborts the request's own signal, which is what ends the work behind it.
 */
export const heldAnswer = async (answer: Promise<Response>, beatMs = HEARTBEAT_MS): Promise<Response> => {
    const prompt = await within(answer, beatMs, undefined, { unref: true });
    return prompt ?? heldJson(lateBody(answer), { beatMs });
};
