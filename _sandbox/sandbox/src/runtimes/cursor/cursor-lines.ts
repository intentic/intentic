import { endOf, LineCutter, messageIn } from "../../agent/run/held/said-lines.js";
import type { HostMessage, RuntimeMessage } from "./cursor-runtime-protocol.js";

// The Cursor runtime's wire (cursor-runtime-protocol.ts) as lines on plain pipes, for a runtime that is held outside the
// daemon and so has no IPC channel: one JSON message each. Every call and every answer carries its name as `id`, whichever
// side asks, which is what lets the next daemon tell them apart and rename its own (agent/run/held/request-lines.ts).

/** What starts a runtime on its pipes rather than on an IPC channel, as its second argument. */
export const ON_LINES = "lines";

type Message = HostMessage | RuntimeMessage;

/** A message as its line, the newline left out. */
export const lineOf = (message: Message): string => {
    if (message.kind === "call" || message.kind === "reply") {
        const { seq: id, ...rest } = message;
        return JSON.stringify({ id, ...rest });
    }
    if (message.kind === "tool" || message.kind === "tool-reply") {
        const { call: id, ...rest } = message;
        return JSON.stringify({ id, ...rest });
    }
    return JSON.stringify(message);
};

/** A message read off its line, and where that line ends in all its runtime said, for one that came by its holder. */
export interface Heard<M extends Message> {
    readonly message: M;
    readonly at: number | undefined;
}

const readLine = <M extends Message>(line: Buffer): Heard<M> | undefined => {
    const said = messageIn(line);
    if (said === undefined) {
        return undefined;
    }
    // SAFETY: the other end of these pipes is this package's own (lineOf), and a line that is not one of its messages has a
    // kind neither side acts on.
    const { id, ...rest } = said as { readonly id?: unknown; readonly kind?: unknown };
    const named = rest.kind === "call" || rest.kind === "reply" ? { ...rest, seq: id } : rest.kind === "tool" || rest.kind === "tool-reply" ? { ...rest, call: id } : rest;
    return { message: named as unknown as M, at: endOf(said) };
};

/** Reads the messages off what a pipe says. Cut at newlines alone: a JSON string may hold the other characters a line reader breaks at. */
export const lineReader = <M extends Message>(heard: (said: Heard<M>) => void): ((bytes: Buffer) => void) => {
    const cutter = new LineCutter();
    return (bytes) => {
        for (const { line } of cutter.take(bytes)) {
            const said = readLine<M>(line);
            if (said !== undefined) {
                heard(said);
            }
        }
    };
};
