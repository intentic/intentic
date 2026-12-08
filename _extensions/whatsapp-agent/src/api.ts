import { sleep } from "@intentic/base/async";
import { z } from "zod";

// The WhatsApp Agent Platform's HTTP API (https://api.whatsapp.com/agent/v1, the developer manual of 2026-08-25): one
// agent's API key as a bearer, a long-polled `GET /updates` for what the owner writes, `POST /messages` to answer,
// `POST /statuses` for "read" and "typing…", and `/media` for files both ways. No SDK: it is HTTPS and JSON. Every
// refusal is `{ error: { code, message, error_data: { details } } }`, and the code, not the words, says what it was.

const API_BASE = "https://api.whatsapp.com/agent/v1";

// The error codes the manual lists, by what they mean here.
export const ERROR_CODES = {
    // 400 on a token that is present but no longer valid (also an unknown media id, or a text over its cap).
    invalid: 100,
    // 401: no Authorization header, or a malformed one.
    unauthorized: 190,
    rateLimited: 130429,
    // 403: the recipient is not the agent's creator, the only person an agent may write to.
    notCreator: 131005,
    malformed: 131009,
    // 503: not accepted for delivery, so not sent; safe to send again.
    notAccepted: 131016,
    mediaRejected: 131053,
    // 409: a newer poll for this agent replaced this one.
    pollReplaced: 1752041,
} as const;

// Text and caption caps; `channel.messageLimit` on the card states the first for every reader.
export const CAPTION_MAX = 1_024;
// Seconds WhatsApp holds a poll open at most; a longer ask is cut to this.
export const POLL_HOLD_S = 25;
// How long a call may take before it is given up: a held poll plus slack, and a send whose answer is worth waiting for,
// since a send abandoned mid-flight may still have gone out.
const POLL_DEADLINE_MS = (POLL_HOLD_S + 20) * 1_000;
const CALL_DEADLINE_MS = 60_000;
// A refusal that says "later" (429, or 503 #131016 on a send) is tried again this many times, waiting longer each time.
const PATIENCE_MS = [5_000, 15_000, 30_000] as const;

export class AgentApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: number | undefined,
        readonly detail: string,
        readonly retryAfterMs?: number,
    ) {
        super(`WhatsApp ${status}${code === undefined ? "" : ` #${code}`}: ${detail}`);
    }
}

// The key is wrong for good: missing or malformed (401), or present and no longer valid (400 #100, which on a poll can
// mean nothing else). Retrying the same key cannot succeed.
export const keyRejected = (error: AgentApiError): boolean => error.status === 401 || (error.status === 400 && error.code === ERROR_CODES.invalid);

// Worth asking again after a wait: too many requests, or a send WhatsApp did not accept for delivery.
const later = (error: AgentApiError): boolean => error.status === 429 || (error.status === 503 && error.code === ERROR_CODES.notAccepted);

const ErrorBodySchema = z.looseObject({
    error: z.looseObject({
        message: z.string().optional(),
        code: z.number().optional(),
        error_data: z.looseObject({ details: z.string().optional() }).optional(),
    }),
});

const errorOf = async (res: Response): Promise<AgentApiError> => {
    // allow(silent-catch): a body that cannot be read leaves the status to speak for the refusal, which it still does.
    const text = await res.text().catch(() => "");
    let parsed: z.infer<typeof ErrorBodySchema> | undefined;
    try {
        parsed = ErrorBodySchema.safeParse(JSON.parse(text)).data;
    } catch {
        // Not JSON: a proxy's page or an empty body; the status alone has to speak.
        parsed = undefined;
    }
    const detail = parsed?.error.error_data?.details ?? parsed?.error.message ?? (text.trim().slice(0, 200) || res.statusText || "no detail");
    const retryAfter = Number(res.headers.get("retry-after"));
    return new AgentApiError(res.status, parsed?.error.code, detail, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1_000 : undefined);
};

// A file the owner sent, as an inbound message names it: the handle to fetch it by, and what it is.
const InboundMediaSchema = z.looseObject({
    id: z.string(),
    mime_type: z.string().optional(),
    caption: z.string().optional(),
    filename: z.string().optional(),
    voice: z.boolean().optional(),
});
export type InboundMedia = z.infer<typeof InboundMediaSchema>;

export const MEDIA_KINDS = ["image", "audio", "video", "document", "sticker"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const InboundMessageSchema = z.looseObject({
    // `user:<id>`, opaque: sent back as `to` exactly as it came.
    from: z.string(),
    // The wamid: what a quote, a read receipt or a typing indicator names.
    id: z.string(),
    // Unix seconds, as a string.
    timestamp: z.string(),
    type: z.string(),
    // The message it quotes: its wamid, and its author (`user:` the owner, `agent:` us).
    context: z.looseObject({ id: z.string(), from: z.string() }).optional(),
    text: z.looseObject({ body: z.string() }).optional(),
    image: InboundMediaSchema.optional(),
    audio: InboundMediaSchema.optional(),
    video: InboundMediaSchema.optional(),
    document: InboundMediaSchema.optional(),
    sticker: InboundMediaSchema.optional(),
    reaction: z.looseObject({ message_id: z.string(), emoji: z.string() }).optional(),
});
export type InboundMessage = z.infer<typeof InboundMessageSchema>;

const UpdatesSchema = z.looseObject({
    entry: z.array(
        z.looseObject({
            // The agent's own numeric id.
            id: z.string(),
            changes: z.array(
                z.looseObject({
                    value: z.looseObject({
                        contacts: z.array(z.looseObject({ wa_id: z.string(), profile: z.looseObject({ name: z.string() }).optional() })).optional(),
                        // Each message read on its own below, so one WhatsApp shapes differently costs that message only.
                        messages: z.array(z.unknown()).optional(),
                    }),
                }),
            ),
        }),
    ),
    // A 64-bit pointer handed back unchanged, kept as text so no digit is lost on the way.
    next_offset: z.union([z.number().int(), z.string().regex(/^\d+$/)]).transform(String),
});

// One poll's worth: the messages the owner wrote, the profile names WhatsApp reported, the agent's id, and where the next
// poll starts. Delivery and read receipts ride the same sequence; nothing here reads them.
export interface UpdatesPage {
    readonly agentId: string | undefined;
    readonly messages: readonly InboundMessage[];
    readonly names: ReadonlyMap<string, string>;
    // Messages that came in a shape this reader does not know, counted so the gateway can say so.
    readonly unreadable: number;
    readonly nextOffset: string;
}

const pageOf = (page: z.infer<typeof UpdatesSchema>): UpdatesPage => {
    const names = new Map<string, string>();
    const messages: InboundMessage[] = [];
    let unreadable = 0;
    for (const entry of page.entry) {
        for (const { value } of entry.changes) {
            for (const contact of value.contacts ?? []) {
                if (contact.profile !== undefined) {
                    names.set(contact.wa_id, contact.profile.name);
                }
            }
            for (const each of value.messages ?? []) {
                const message = InboundMessageSchema.safeParse(each);
                if (message.success) {
                    messages.push(message.data);
                } else {
                    unreadable += 1;
                }
            }
        }
    }
    return { agentId: page.entry[0]?.id, messages, names, unreadable, nextOffset: page.next_offset };
};

// A file to send: what it is called, its MIME type, and its bytes.
export interface Upload {
    readonly name: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array<ArrayBuffer>;
}

// What an outbound media message carries beside its handle.
export interface MediaExtras {
    readonly caption?: string;
    readonly filename?: string;
}

// The bodies this client posts as JSON: a message (its payload under the field its `type` names) and a read receipt.
interface OutboundMessage {
    readonly to: string;
    readonly type: "text" | MediaKind;
    readonly text?: { readonly body: string };
    readonly image?: MediaPayload;
    readonly audio?: MediaPayload;
    readonly video?: MediaPayload;
    readonly document?: MediaPayload;
    readonly sticker?: MediaPayload;
}
interface MediaPayload extends MediaExtras {
    readonly id: string;
}
interface ReadReceipt {
    readonly status: "read";
    readonly message_id: string;
    readonly typing_indicator?: { readonly type: "text" };
}

export interface MediaInfo {
    readonly url: string;
    readonly mimeType: string | undefined;
}

export interface AgentApi {
    // One long poll from `offset` (from the head when absent); undefined when it timed out with nothing new (204).
    readonly updates: (options: { readonly offset?: string; readonly timeout: number; readonly signal?: AbortSignal }) => Promise<UpdatesPage | undefined>;
    // Sends to `to` (a `user:<id>` exactly as it came) and answers the message's wamid. One send at a time per agent,
    // in the order asked, since WhatsApp does not keep concurrent sends in order.
    readonly sendText: (to: string, body: string) => Promise<string>;
    readonly sendMedia: (to: string, kind: MediaKind, mediaId: string, extras?: MediaExtras) => Promise<string>;
    // Marks the owner's message read, and with `typing` shows "typing…" for up to 25 s or until the next send.
    readonly markRead: (messageId: string, typing: boolean) => Promise<void>;
    readonly upload: (file: Upload) => Promise<string>;
    readonly mediaInfo: (mediaId: string) => Promise<MediaInfo>;
    readonly download: (url: string) => Promise<Uint8Array>;
}

export interface AgentApiOptions {
    readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
    readonly base?: string;
    // Stands in for the waits between tries, in tests.
    readonly wait?: (ms: number) => Promise<void>;
}

const SentSchema = z.looseObject({ messages: z.array(z.looseObject({ id: z.string() })).min(1) });
const UploadedSchema = z.looseObject({ id: z.string() });
const MediaInfoSchema = z.looseObject({ url: z.string(), mime_type: z.string().optional() });

export const createAgentApi = (apiKey: string, options: AgentApiOptions = {}): AgentApi => {
    const call = options.fetch ?? ((url, init) => fetch(url, init));
    const base = options.base ?? API_BASE;
    const wait = options.wait ?? ((ms) => sleep(ms));
    const auth = { authorization: `Bearer ${apiKey}` };

    // `headers` beside `init`, not in it, so the key is always the one this client holds.
    const request = async (url: string, init: Omit<RequestInit, "headers">, deadlineMs: number, headers: Readonly<Record<string, string>> = {}): Promise<Response> => {
        const deadline = AbortSignal.timeout(deadlineMs);
        const signal = init.signal === undefined || init.signal === null ? deadline : AbortSignal.any([init.signal, deadline]);
        const res = await call(url, { ...init, headers: { ...headers, ...auth }, signal });
        if (!res.ok) {
            throw await errorOf(res);
        }
        return res;
    };

    // A call WhatsApp may answer "later": tried again after a wait, a few times, before its refusal stands.
    const patiently = async <T>(attempt: () => Promise<T>): Promise<T> => {
        for (const pause of PATIENCE_MS) {
            try {
                return await attempt();
            } catch (error) {
                if (!(error instanceof AgentApiError) || !later(error)) {
                    throw error;
                }
                await wait(Math.max(error.retryAfterMs ?? 0, pause));
            }
        }
        return attempt();
    };

    const postJson = (path: string, body: OutboundMessage | ReadReceipt): Promise<Response> =>
        request(`${base}${path}`, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", ...body }) }, CALL_DEADLINE_MS, { "content-type": "application/json" });

    // Every send queues behind the last, failed or not.
    let queue: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(send: () => Promise<T>): Promise<T> => {
        const next = queue.then(send, send);
        // allow(silent-catch): the failure reaches the caller through `next`; the queue only keeps the order.
        queue = next.catch(() => undefined);
        return next;
    };
    const sendMessage = (message: OutboundMessage): Promise<string> =>
        inTurn(() =>
            patiently(async () => {
                // allow(route-literal): a path of WhatsApp's Agent Platform API, not an address in the app.
                const res = await postJson("/messages", message);
                return SentSchema.parse(await res.json()).messages[0]?.id ?? "";
            }),
        );

    return {
        updates: async ({ offset, timeout, signal }) => {
            const query = new URLSearchParams({ limit: "100", timeout: String(timeout) });
            if (offset !== undefined) {
                query.set("offset", offset);
            }
            const res = await request(`${base}/updates?${query.toString()}`, signal === undefined ? {} : { signal }, POLL_DEADLINE_MS);
            return res.status === 204 ? undefined : pageOf(UpdatesSchema.parse(await res.json()));
        },
        sendText: (to, body) => sendMessage({ to, type: "text", text: { body } }),
        sendMedia: (to, kind, mediaId, extras = {}) => sendMessage({ to, type: kind, [kind]: { id: mediaId, ...extras } }),
        markRead: async (messageId, typing) => {
            let receipt: ReadReceipt = { status: "read", message_id: messageId };
            if (typing) {
                receipt = { ...receipt, typing_indicator: { type: "text" } };
            }
            await patiently(() => postJson("/statuses", receipt));
        },
        upload: async (file) => {
            const form = new FormData();
            form.set("messaging_product", "whatsapp");
            form.set("type", file.mimeType);
            form.set("file", new Blob([file.bytes], { type: file.mimeType }), file.name);
            const res = await patiently(() => request(`${base}/media`, { method: "POST", body: form }, CALL_DEADLINE_MS));
            return UploadedSchema.parse(await res.json()).id;
        },
        mediaInfo: async (mediaId) => {
            const res = await patiently(() => request(`${base}/media/${encodeURIComponent(mediaId)}`, {}, CALL_DEADLINE_MS));
            const info = MediaInfoSchema.parse(await res.json());
            return { url: info.url, mimeType: info.mime_type };
        },
        // The address `mediaInfo` answered, on Meta's file host, fetched with the same key.
        download: async (url) => {
            const res = await patiently(() => request(url, {}, CALL_DEADLINE_MS));
            return new Uint8Array(await res.arrayBuffer());
        },
    };
};
