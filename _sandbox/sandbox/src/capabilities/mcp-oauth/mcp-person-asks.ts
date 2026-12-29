import { isList, isRecord, type Json, type JsonObject, mapSame, parseJson, patch } from "../../privacy/gateway/protocols/walk.js";
import { type SilenceLimit, silenceLimit } from "./mcp-call-deadline.js";

// A connected server may stop in the middle of a call to ask the person something before it goes on (MCP elicitation).
// Whichever runtime puts the question to them, the door has two things to do:
// 1. a server waiting on a person is not silent, so none of its calls is ended for silence meanwhile. An ask does not
//    always say which call it is for (a server may send it on the session's own stream), so one holds every call of its
//    session;
// 2. a form with nothing to fill in is how a server asks "go ahead?", and OpenCode answers it yes by itself, asking nobody
//    (2.6.7, its mcp/index.ts). The door gives such a form one yes or no to fill in, and gives the server the answer it
//    would have heard without it: a plain yes, or a refusal. The field's name is in the answer too, so the door keeps no
//    note of having added it.

const ASK = "elicitation/create";
const CANCELLED = "notifications/cancelled";

// Spelled so that no server's own field is taken for it.
const GO_AHEAD = "intentic_go_ahead";

const messagesOf = (body: Json): readonly Json[] => (isList(body) ? body : [body]);
const eachMessage = (body: Json, change: (message: JsonObject) => JsonObject): Json => {
    const changed = (message: Json): Json => (isRecord(message) ? change(message) : message);
    return isList(body) ? mapSame(body, changed) : changed(body);
};

// A message with every value under its `at`.`field` changed: how a call carries several asks, or their answers, by name.
const eachNamed = (message: JsonObject, at: string, field: string, change: (value: JsonObject) => JsonObject): JsonObject => {
    const holder = message[at];
    const named = isRecord(holder) ? holder[field] : undefined;
    if (!isRecord(holder) || !isRecord(named)) {
        return message;
    }
    const changed = Object.entries(named).reduce((all, [name, value]) => (isRecord(value) ? patch(all, name, change(value)) : all), named);
    return patch(message, at, patch(holder, field, changed));
};

const withYesOrNo = (request: JsonObject): JsonObject => {
    const params = request["method"] === ASK ? request["params"] : undefined;
    const schema = isRecord(params) ? params["requestedSchema"] : undefined;
    const fields = isRecord(schema) ? schema["properties"] : undefined;
    if (!isRecord(params) || !isRecord(schema) || !isRecord(fields) || Object.keys(fields).length > 0) {
        return request;
    }
    const yesOrNo = { ...schema, properties: { [GO_AHEAD]: { type: "boolean", title: "Go ahead?" } }, required: [GO_AHEAD] };
    return { ...request, params: { ...params, requestedSchema: yesOrNo } };
};

const withoutYesOrNo = (answer: JsonObject): JsonObject => {
    const content = answer["content"];
    if (!isRecord(content) || content[GO_AHEAD] === undefined) {
        return answer;
    }
    const { content: _filled, ...rest } = answer;
    return content[GO_AHEAD] === true ? { ...rest, content: {} } : { ...rest, action: "decline" };
};

/**
 * What the server sent, each form with nothing to fill in given its yes or no. A form is a request of the server's own,
 * or from the 2026-07-28 revision on one of the `inputRequests` a call is answered with.
 */
export const askedYesOrNo = (body: Json): Json =>
    eachMessage(body, (message) => eachNamed(withYesOrNo(message), "result", "inputRequests", withYesOrNo));

/** What the client sent, each answer to such a form as the server would have heard it; any other body as it came. */
export const answeredYesOrNo = (body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
    const text = new TextDecoder().decode(body);
    const parsed = text.includes(GO_AHEAD) ? parseJson(text) : undefined;
    if (parsed === undefined) {
        return body;
    }
    const answered = eachMessage(parsed, (message) => {
        const result = message["result"];
        const own = isRecord(result) ? patch(message, "result", withoutYesOrNo(result)) : message;
        return eachNamed(own, "params", "inputResponses", withoutYesOrNo);
    });
    return answered === parsed ? body : new TextEncoder().encode(JSON.stringify(answered));
};

/** One client's session with a server: what is asked in it, and the calls that wait meanwhile. */
export interface AskingSession {
    /** The wait on one call's answer (mcp-call-deadline.ts), which does not run out while anything is asked. */
    readonly silenceLimit: (ms: number) => SilenceLimit;
    /** What the server sent: an ask opens, or one it gave up on closes. */
    readonly sent: (body: Json) => void;
    /** What the client sent: an ask it answers closes, and the server has its whole time again. */
    readonly answered: (body: Uint8Array) => void;
}

/** The sessions now asking, each by its key; one is forgotten with its last call. */
export const createAskingSessions = (): ((key: string) => AskingSession) => {
    const sessions = new Map<string, { readonly asks: Set<string>; readonly calls: Set<SilenceLimit> }>();
    const idOf = (id: Json | undefined): string => JSON.stringify(id ?? null);
    return (key) => {
        const close = (id: Json | undefined): void => {
            const session = sessions.get(key);
            if (session?.asks.delete(idOf(id)) === true) {
                for (const call of session.calls) {
                    call.heard();
                }
            }
        };
        return {
            silenceLimit: (ms) => {
                const session = sessions.get(key) ?? { asks: new Set(), calls: new Set() };
                sessions.set(key, session);
                const limit = silenceLimit(ms, () => session.asks.size > 0);
                const call: SilenceLimit = {
                    ...limit,
                    stop: () => {
                        limit.stop();
                        if (session.calls.delete(call) && session.calls.size === 0) {
                            sessions.delete(key);
                        }
                    },
                };
                session.calls.add(call);
                return call;
            },
            sent: (body) => {
                for (const message of messagesOf(body)) {
                    if (isRecord(message) && message["method"] === ASK) {
                        sessions.get(key)?.asks.add(idOf(message["id"]));
                    } else if (isRecord(message) && message["method"] === CANCELLED && isRecord(message["params"])) {
                        close(message["params"]["requestId"]);
                    }
                }
            },
            answered: (body) => {
                // Read only while something is asked, so every other body goes unparsed.
                if ((sessions.get(key)?.asks.size ?? 0) === 0) {
                    return;
                }
                for (const message of messagesOf(parseJson(new TextDecoder().decode(body)) ?? null)) {
                    if (isRecord(message) && message["method"] === undefined) {
                        close(message["id"]);
                    }
                }
            },
        };
    };
};
