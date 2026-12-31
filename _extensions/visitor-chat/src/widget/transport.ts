import type { WebchatMessage, WebchatPending, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { embedFailure, type EmbedEndpoint, type EmbedError, embedUrl, fetchEmbedJson, type PowChallenge, WEBCHAT_EVENT } from "@intentic/sandbox-contract/embed";
import { createSseParser, type SseEvent } from "@intentic/sandbox-contract/sse";

// Widget's half of the wire: its calls against the Visitor chat's public door, every one subject to the chat's allowed
// sites. Since 2026-11-26 that door is the visitor-chat extension's (/door/intentic.visitor-chat/…, served by its
// backend behind the sandbox's own protections), where the daemon's /webchat/… was before; the daemon still forwards the
// old paths for a widget loaded before the update. Failures carry the server's own sentence (EmbedError), not a status
// code.
export const DOOR = "door/intentic.visitor-chat";

// The headers the door reads a proof of work from (the sandbox contract's PUBLIC_DOOR_POW_HEADER and
// PUBLIC_DOOR_POW_CALLER_HEADER, spelled here since this bundle imports nothing that would drag zod in).
const POW_HEADER = "x-intentic-pow";
const POW_CALLER_HEADER = "x-intentic-pow-caller";

// Whether a failed call means nobody was there: no refusal at all, or a tunnel's word (502 to 504, Cloudflare's 520 to 530)
// that the sandbox behind it is off. Any other refusal is the sandbox's own and says why.
export const isUnreachable = (refusal: EmbedError | undefined): boolean =>
    refusal === undefined || (refusal.status >= 502 && refusal.status <= 504) || (refusal.status >= 520 && refusal.status <= 530);

export const fetchConfig = (endpoint: EmbedEndpoint): Promise<WebchatPublicConfig> => fetchEmbedJson<WebchatPublicConfig>(embedUrl(endpoint, DOOR, "config"));

// Challenge is minted for one thread: the sandbox signs the conversation id into the salt, so a solution can't move to
// another.
export const fetchChallenge = (endpoint: EmbedEndpoint, conversationId: string): Promise<PowChallenge> =>
    fetchEmbedJson<PowChallenge>(`${endpoint.base}/${DOOR}/~challenge?caller=${encodeURIComponent(conversationId)}`);

// The conversation past `after`, as the sandbox keeps it: all of it for a page just loaded, then whatever was written since,
// a person's answer or one that finished after its stream was gone. Spends no challenge and starts no turn, so it is safe to
// call on a page the visitor is only reading.
export const fetchPending = (endpoint: EmbedEndpoint, { conversationId, key }: { readonly conversationId: string; readonly key: string }, after: number): Promise<WebchatPending> =>
    fetchEmbedJson<WebchatPending>(
        `${embedUrl(endpoint, DOOR, "messages")}?conversation=${encodeURIComponent(conversationId)}&after=${after}&visitor=${encodeURIComponent(key)}`,
    );

export interface ReplySink {
    // Where a message was filed in the conversation: the visitor's own first, then the answer once it is whole.
    readonly seq: (seq: number) => void;
    // One chunk of the agent's answer, as it is written.
    readonly delta: (text: string) => void;
    // Nothing streams: a person answers, or the turn waits for the owner's approval. Carries the server's own wording.
    readonly pending: (notice: string) => void;
    // Turn reached an agent with no answer (errored, skipped, overlapping); unlike EmbedError, it was accepted.
    readonly failed: (notice: string) => void;
    // The stream closed without its `done` (a restart, a proxy's idle timeout, a phone changing networks). The sandbox goes
    // on with the answer and keeps it, so the rest is collected like any message written later.
    readonly cut: () => void;
}

// Where one message goes: a thread's first, carrying a solved proof of work, to the route the door checks one on, with
// the proof in the door's headers; every other to the plain route.
interface DoorRequest {
    readonly url: string;
    readonly init: RequestInit;
}

const requestOf = (endpoint: EmbedEndpoint, message: WebchatMessage): DoorRequest => {
    const { powNonce, ...body } = message;
    const headers = new Headers({ "content-type": "application/json" });
    if (powNonce === undefined) {
        return { url: embedUrl(endpoint, DOOR, "message"), init: { method: "POST", headers, body: JSON.stringify(body) } };
    }
    headers.set(POW_HEADER, powNonce);
    headers.set(POW_CALLER_HEADER, message.conversationId);
    return { url: embedUrl(endpoint, DOOR, "proven"), init: { method: "POST", headers, body: JSON.stringify(body) } };
};

// Sends one message and pumps the reply into `sink` until the stream ends; resolves when the turn is over. A thrown
// EmbedError means the message never reached an agent.
export const sendMessage = async (endpoint: EmbedEndpoint, message: WebchatMessage, sink: ReplySink): Promise<void> => {
    const { url, init } = requestOf(endpoint, message);
    const response = await fetch(url, init);
    if (!response.ok || response.body === null) {
        throw await embedFailure(response);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    // SSE over POST: EventSource only GETs, so the reply is read off the fetch body with the contract's parser, which
    // rejoins a multi-line delta (one `data:` line per source line) with "\n" and takes any line ending a proxy left.
    let ready: SseEvent[] = [];
    const parser = createSseParser((event) => ready.push(event));
    const drain = (): boolean => {
        const events = ready;
        ready = [];
        for (const event of events) {
            // A block with no data line (a keepalive comment) carries nothing for the visitor.
            if (event.data === undefined) {
                continue;
            }
            if (event.event === WEBCHAT_EVENT.seq) {
                sink.seq(Number(event.data));
            }
            if (event.event === WEBCHAT_EVENT.delta) {
                sink.delta(event.data);
            }
            if (event.event === WEBCHAT_EVENT.pending) {
                sink.pending(event.data);
            }
            if (event.event === WEBCHAT_EVENT.error) {
                sink.failed(event.data);
            }
            if (event.event === WEBCHAT_EVENT.done) {
                return true;
            }
        }
        return false;
    };
    for (;;) {
        // A connection dropped mid-answer (a restart, a phone changing networks) ends it like a stream that just closed.
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) {
            break;
        }
        parser.feed(decoder.decode(value, { stream: true }));
        if (drain()) {
            // Turn ended; cancel rather than read to EOF, since the daemon closes the body right after.
            await reader.cancel().catch(() => undefined);
            return;
        }
    }
    parser.feed(decoder.decode());
    parser.end();
    if (!drain()) {
        sink.cut();
    }
};
