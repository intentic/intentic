import { parseJsonOr } from "@intentic/base/json";
import { isList, type Json } from "@intentic/sandbox-contract/protocol/tool-schemas/json";

// The JSON-RPC messages of an HTTP answer, each one changed on its way back: for a door that forwards an MCP exchange
// whole (a remote server's, an extension's own endpoint) and still answers for what the server said, by masking a secret
// it echoed (capabilities/mcp-oauth/mcp-remote.ts) or writing a tool listing in the turn's dialect
// (agent/tools/dialect/listing-dialect.ts). A JSON body is read whole and an event stream event by event as it comes, so a stream
// still streams. Anything else (an empty 202, an error page) carries no message and goes as it came.

type ChangeMessage = (message: Json) => Promise<Json>;

// Where one event of a stream ends: a blank line, in any of the three line endings the format allows.
const EVENT_END = /\r\n\r\n|\n\n|\r\r/;
const LINE_END = /\r\n|\n|\r/;

// One event with its data changed: its other fields kept in order, its data lines (one message, split however the server
// split it) replaced by one. An event with no data, or data that is not JSON, goes as it came.
const changedEvent = async (event: string, change: ChangeMessage): Promise<string> => {
    const lines = event.split(LINE_END);
    const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(line.startsWith("data: ") ? 6 : 5));
    const parsed = data.length === 0 ? undefined : parseJsonOr(data.join("\n"), undefined);
    if (parsed === undefined) {
        return event;
    }
    const changed = await change(parsed);
    if (JSON.stringify(changed) === JSON.stringify(parsed)) {
        return event;
    }
    return [...lines.filter((line) => !line.startsWith("data:")), `data: ${JSON.stringify(changed)}`].join("\n");
};

const changedEvents = (change: ChangeMessage): TransformStream<Uint8Array, Uint8Array> => {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let held = "";
    return new TransformStream<Uint8Array, Uint8Array>({
        transform: async (chunk, controller) => {
            held += decoder.decode(chunk, { stream: true });
            for (let end = EVENT_END.exec(held); end !== null; end = EVENT_END.exec(held)) {
                const event = held.slice(0, end.index);
                held = held.slice(end.index + end[0].length);
                controller.enqueue(encoder.encode(`${await changedEvent(event, change)}${end[0]}`));
            }
        },
        flush: async (controller) => {
            held += decoder.decode();
            if (held !== "") {
                controller.enqueue(encoder.encode(await changedEvent(held, change)));
            }
        },
    });
};

/** What the server answered, every message in it changed; the body to answer with in its place. */
export const changedAnswer = async (upstream: Response, change: ChangeMessage): Promise<BodyInit | null> => {
    const type = upstream.headers.get("content-type") ?? "";
    if (upstream.body === null) {
        return null;
    }
    if (type.includes("text/event-stream")) {
        return upstream.body.pipeThrough(changedEvents(change));
    }
    if (!type.includes("json")) {
        return upstream.body;
    }
    const text = await upstream.text();
    const parsed = parseJsonOr(text, undefined);
    if (parsed === undefined) {
        return text;
    }
    const changed = isList(parsed) ? await Promise.all(parsed.map(change)) : await change(parsed);
    return JSON.stringify(changed) === JSON.stringify(parsed) ? text : JSON.stringify(changed);
};
