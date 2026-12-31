import { type RawData, WebSocket } from "ws";
import { isRecord } from "@intentic/base/escape";
import { z } from "zod";
import type { Json, JsonFields } from "./cdp-site-rules.js";

// One DevTools socket the site-filtering proxy speaks on its own behalf (site-filter-proxy.ts): commands answered by id,
// events handed to one listener. The proxy's control line (target discovery and the page marker) is one; every client's
// own line is not, since the proxy relays that one message by message.

// A message's envelope, validated structurally at the socket without cloning params/result on every CDP frame.
export interface CdpMessage {
    readonly id?: number;
    readonly method?: string;
    readonly params?: JsonFields;
    readonly sessionId?: string;
    readonly result?: JsonFields;
    readonly error?: Json;
}

const isJsonFields = (value: Json | CdpMessage): value is JsonFields => isRecord(value);

const isCdpMessage = (value: Json | CdpMessage): value is CdpMessage => {
    if (!isJsonFields(value)) {
        return false;
    }
    const id = value["id"];
    if (id !== undefined && (typeof id !== "number" || !Number.isInteger(id))) {
        return false;
    }
    const method = value["method"];
    if (method !== undefined && typeof method !== "string") {
        return false;
    }
    const sessionId = value["sessionId"];
    if (sessionId !== undefined && typeof sessionId !== "string") {
        return false;
    }
    const params = value["params"];
    if (params !== undefined && !isJsonFields(params)) {
        return false;
    }
    const result = value["result"];
    return result === undefined || isJsonFields(result);
};

// Large enough for a full-page screenshot or an accessibility tree of a long page.
export const CDP_MAX_PAYLOAD = 256 * 1024 * 1024;

const isString = (value: RawData | string): value is string => typeof value === "string";

/** The message `raw` carries, or undefined for anything that is not a DevTools message. */
export const cdpMessageOf = (raw: RawData | string): CdpMessage | undefined => {
    try {
        // SAFETY: JSON.parse output is by definition a JSON value (Json); isCdpMessage validates its envelope shape below.
        const parsed = JSON.parse(isString(raw) ? raw : raw.toString()) as Json;
        return isCdpMessage(parsed) ? parsed : undefined;
    } catch {
        // a frame that is not JSON is no DevTools message, and is dropped as one.
        return undefined;
    }
};

/** One message as sent on a socket: `fields`, and the session it is on when there is one. */
export const cdpFrame = (fields: JsonFields, sessionId: string | undefined): string => JSON.stringify(sessionId === undefined ? fields : { ...fields, sessionId });

/** What a command answered with an `error`, as a sentence. */
const cdpErrorText = (error: Json | undefined): string =>
    z.looseObject({ message: z.string() }).safeParse(error).data?.message ?? JSON.stringify(error ?? "no answer");

export interface CdpLine {
    // A command on the browser's session, or on `sessionId`; rejects with the browser's own error.
    readonly send: (method: string, params?: JsonFields, sessionId?: string) => Promise<JsonFields>;
    // Every event, as parsed.
    readonly onEvent: (listener: (event: CdpMessage) => void) => void;
    readonly onClose: (listener: () => void) => void;
    readonly close: () => void;
}

/** A line on `socket` (a browser's ws://…/devtools/browser/… endpoint), open or refused. */
export const openCdpLine = async (socket: string): Promise<CdpLine> => {
    const ws = new WebSocket(socket, { maxPayload: CDP_MAX_PAYLOAD, perMessageDeflate: false });
    await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
    });
    const pending = new Map<number, { readonly resolve: (result: JsonFields) => void; readonly reject: (error: Error) => void }>();
    const listeners: ((event: CdpMessage) => void)[] = [];
    const closers: (() => void)[] = [];
    let nextId = 1;
    ws.on("message", (raw) => {
        const message = cdpMessageOf(raw);
        if (message === undefined) {
            return;
        }
        if (message.id === undefined) {
            for (const listener of listeners) {
                listener(message);
            }
            return;
        }
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error === undefined) {
            waiting?.resolve(message.result ?? {});
        } else {
            waiting?.reject(new Error(cdpErrorText(message.error)));
        }
    });
    ws.on("close", () => {
        for (const waiting of pending.values()) {
            waiting.reject(new Error("the browser's DevTools socket closed"));
        }
        pending.clear();
        for (const closer of closers) {
            closer();
        }
    });
    // a socket error is followed by its close, which answers everything still waiting.
    ws.on("error", () => undefined);
    return {
        send: (method, params = {}, sessionId) =>
            new Promise((resolve, reject) => {
                if (ws.readyState !== WebSocket.OPEN) {
                    reject(new Error("the browser's DevTools socket is closed"));
                    return;
                }
                const id = nextId++;
                pending.set(id, { resolve, reject });
                ws.send(cdpFrame({ id, method, params }, sessionId));
            }),
        onEvent: (listener) => listeners.push(listener),
        onClose: (listener) => closers.push(listener),
        close: () => ws.close(),
    };
};
