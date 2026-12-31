import type { WebchatMessage } from "@intentic/sandbox-contract/schemas/automations";
import { type EmbedEndpoint, EmbedError, embedUrl, fetchEmbedJson, type PowChallenge, WEBCHAT_EVENT } from "@intentic/sandbox-contract/embed";
import { createSseParser, type SseEvent } from "@intentic/sandbox-contract/sse";
import type { PartTaken, Refusal, RefusalCode, UploadBegun, WidgetConfig, WidgetPending } from "../widget-wire.js";
import type { WidgetAct, WidgetUpload } from "../wire.js";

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

/** A refusal the door explained: which one it is, and when the same call is worth making again. */
export class DoorError extends EmbedError {
    constructor(
        { error }: Pick<Refusal, "error">,
        status: number,
        readonly code: RefusalCode | undefined,
        readonly retryAfter: number | undefined,
        readonly offset: number | undefined,
    ) {
        super(error, status);
        this.name = "DoorError";
    }
}

const refusalOf = async (response: Response): Promise<DoorError> => {
    // SAFETY: the door's own refusal; anything else in the way of it has none of these fields, which then read as absent.
    const said = (await response.json().catch(() => undefined)) as Partial<Refusal> | undefined;
    // The sandbox's own door counts a caller's minute before the chat is asked, and names no code of the chat's.
    const waits = said?.retryAfter ?? (response.status === 429 && said?.code === undefined ? Number(response.headers.get("retry-after")) || 20 : undefined);
    return new DoorError({ error: typeof said?.error === "string" ? said.error : `request failed (${response.status})` }, response.status, said?.code, waits, said?.offset);
};

// Whether a failed call means nobody was there: no refusal at all, or a tunnel's word (502 to 504, Cloudflare's 520 to 530)
// that the sandbox behind it is off. Any other refusal is the sandbox's own and says why.
export const isUnreachable = (refusal: EmbedError | undefined): boolean =>
    refusal === undefined || (refusal.status >= 502 && refusal.status <= 504) || (refusal.status >= 520 && refusal.status <= 530);

/** Whose conversation a call is about: its id, and the secret that shows it is this browser's. */
export interface Thread {
    readonly conversationId: string;
    readonly key: string;
}

export const fetchConfig = (endpoint: EmbedEndpoint): Promise<WidgetConfig> => fetchEmbedJson<WidgetConfig>(embedUrl(endpoint, DOOR, "config"));

// Challenge is minted for one thread: the sandbox signs the conversation id into the salt, so a solution can't move to
// another.
export const fetchChallenge = (endpoint: EmbedEndpoint, conversationId: string): Promise<PowChallenge> =>
    fetchEmbedJson<PowChallenge>(`${endpoint.base}/${DOOR}/~challenge?caller=${encodeURIComponent(conversationId)}`);

const whose = ({ conversationId, key }: Thread): string => `conversation=${encodeURIComponent(conversationId)}&visitor=${encodeURIComponent(key)}`;

// The conversation past `after`, and what changed in it since the count `rev`, as the sandbox keeps it: all of it for a page
// just loaded, then whatever was written since, a person's answer or one that finished after its stream was gone. Spends no
// challenge and starts no turn, so it is safe to call on a page the visitor is only reading.
export const fetchPending = (endpoint: EmbedEndpoint, thread: Thread, after: number, rev: number): Promise<WidgetPending> =>
    fetchEmbedJson<WidgetPending>(`${embedUrl(endpoint, DOOR, "messages")}?${whose(thread)}&after=${after}&rev=${rev}`);

/** Where a file of the conversation is. Read with the page's `Origin` on the request, or the door turns it away. */
export const fileUrl = (endpoint: EmbedEndpoint, thread: Thread, id: string): string => `${embedUrl(endpoint, DOOR, `file/${id}`)}?${whose(thread)}`;

const post = async <T>(url: string, init: RequestInit): Promise<T> => {
    const response = await fetch(url, { method: "POST", ...init });
    if (!response.ok) {
        throw await refusalOf(response);
    }
    // SAFETY: the caller names the shape its door answers; the bundle carries no schema library to check it with.
    return (await response.json()) as T;
};

// What a route the door checks a solved proof of work on is called with, beside its plain twin.
const proven = (headers: Headers, conversationId: string, powNonce: string): Headers => {
    headers.set(POW_HEADER, powNonce);
    headers.set(POW_CALLER_HEADER, conversationId);
    return headers;
};
const asJson = (): Headers => new Headers({ "content-type": "application/json" });

/** What shows a new conversation is a person's: spent with the first thing it sends. */
export interface Tokens {
    readonly idToken?: string | undefined;
    readonly turnstileToken?: string | undefined;
    readonly powNonce?: string | undefined;
}

/** Room asked for one file, before any of its bytes. */
export const beginUpload = (endpoint: EmbedEndpoint, { powNonce, ...tokens }: Tokens, file: WidgetUpload): Promise<UploadBegun> => {
    const body = JSON.stringify({ ...file, ...tokens });
    return powNonce === undefined
        ? post(embedUrl(endpoint, DOOR, "upload"), { headers: asJson(), body })
        : post(embedUrl(endpoint, DOOR, "upload-proven"), { headers: proven(asJson(), file.conversationId, powNonce), body });
};
// A part has no type of its own, which makes the request one a browser sends without asking the door about it first.
export const sendPart = (endpoint: EmbedEndpoint, id: string, at: number, bytes: Blob, signal: AbortSignal): Promise<PartTaken> =>
    post(`${embedUrl(endpoint, DOOR, `part/${id}`)}?at=${at}`, { body: bytes, signal });

/** A reaction, new words for a message, or being at it. */
export const sendAct = (endpoint: EmbedEndpoint, thread: Thread, act: WidgetAct): Promise<unknown> =>
    post(embedUrl(endpoint, DOOR, "act"), { headers: asJson(), body: JSON.stringify({ ...thread, act }) });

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

/** A message as this widget sends it: the contract's, with what it answers, the files put down for it and its own name. */
export type Outgoing = Omit<WebchatMessage, "history"> & { readonly files?: readonly string[]; readonly answers?: number | undefined; readonly nonce?: string; readonly speaks?: 2 };

// Where one message goes: one carrying a solved proof of work to the route the door checks one on, with the proof in the
// door's headers; every other to the plain route.
const requestOf = (endpoint: EmbedEndpoint, { powNonce, ...message }: Outgoing): { readonly url: string; readonly init: RequestInit } => {
    const body = JSON.stringify(message);
    return powNonce === undefined
        ? { url: embedUrl(endpoint, DOOR, "message"), init: { method: "POST", headers: asJson(), body } }
        : { url: embedUrl(endpoint, DOOR, "proven"), init: { method: "POST", headers: proven(asJson(), message.conversationId, powNonce), body } };
};

// Sends one message and pumps the reply into `sink` until the stream ends; resolves when the turn is over. A thrown
// DoorError means the message never reached an agent.
export const sendMessage = async (endpoint: EmbedEndpoint, message: Outgoing, sink: ReplySink): Promise<void> => {
    const { url, init } = requestOf(endpoint, message);
    const response = await fetch(url, init);
    if (!response.ok || response.body === null) {
        throw await refusalOf(response);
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
