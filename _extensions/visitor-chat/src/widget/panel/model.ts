import type { VisitorFile, WidgetMessage } from "../../widget-wire.js";
import type { Upload } from "./uploads.js";

/* THE CONVERSATION AS THIS PAGE HAS IT: what the sandbox handed over, and what it has not taken yet. A message keeps its id
   for as long as the page shows it, whatever else becomes of it, so it is one thing on screen from the press of Send to the
   tick under it. */

/** A file of a message: kept by the sandbox once it has an id, this browser's own until then. */
export type ShownFile = Omit<VisitorFile, "id"> & { readonly id?: string | undefined; readonly upload?: Upload | undefined };

export type Standing =
    /** The agent is writing it. */
    | "live"
    /** On its way. */
    | "sending"
    /** Waiting for the sandbox, or for its turn, and sent by itself then. */
    | "held"
    /** Not taken, and sent again only by a press. */
    | "failed"
    /** The sandbox has it. */
    | "kept";

export interface Message extends Omit<WidgetMessage, "seq" | "files"> {
    readonly id: string;
    readonly seq?: number | undefined;
    readonly files: readonly ShownFile[];
    readonly standing: Standing;
    /** Why it was not taken. */
    readonly why?: string | undefined;
}

export const isOwn = ({ from }: Pick<Message, "from">): boolean => from === "visitor";
/** Written here and not in the sandbox yet. */
export const isOut = ({ standing }: Pick<Message, "standing">): boolean => standing === "sending" || standing === "held";

const kept = (reply: WidgetMessage, before: Message | undefined): Message => ({
    ...reply,
    id: before?.id ?? `m${reply.seq}`,
    // What this page already has of a file (its picture, drawn) stands beside what the sandbox says of it.
    files: (reply.files ?? []).map((file) => ({ ...file, upload: before?.files.find((mine) => (mine.id ?? mine.upload?.id) === file.id)?.upload })),
    standing: "kept",
});

/** The one here that a message handed over is: by its number, by the name this browser gave it, or the answer it was hearing. */
const sameAs = (messages: readonly Message[], reply: WidgetMessage): Message | undefined =>
    messages.find((message) => message.seq === reply.seq) ??
    (reply.from === "visitor"
        ? messages.find((message) => reply.nonce !== undefined && message.nonce === reply.nonce && message.seq === undefined)
        : reply.from === "agent"
          ? messages.find((message) => message.standing === "live")
          : undefined);

/** What the sandbox handed over, taken in where its number puts it. What is on screen already keeps its place. */
export const taken = (messages: readonly Message[], replies: readonly WidgetMessage[]): readonly Message[] => {
    const next = [...messages];
    for (const reply of replies) {
        const before = sameAs(next, reply);
        const message = kept(reply, before);
        if (before === undefined) {
            const after = next.findLastIndex((each) => each.seq !== undefined && each.seq < reply.seq);
            next.splice(after + 1, 0, message);
        } else {
            next[next.indexOf(before)] = message;
        }
    }
    return next;
};

/** The same conversation with one message in it changed. */
export const amended = (messages: readonly Message[], id: string, change: Partial<Message>): readonly Message[] =>
    messages.map((message) => (message.id === id ? { ...message, ...change } : message));

/** Whether its words may still be changed by whoever wrote it: nobody has answered it, and nobody is about to. */
export const isOpen = (messages: readonly Message[], message: Message, isAnswering: boolean): boolean =>
    isOwn(message) && message.standing === "kept" && message.text !== "" && !isAnswering && !messages.slice(messages.indexOf(message) + 1).some((later) => !isOwn(later));

export interface Placed {
    readonly message: Message;
    /** It opens a run by the same writer, which names who. */
    readonly opens: boolean;
    /** It ends one, which says when. */
    readonly ends: boolean;
    /** The first of its day, which a heading over it names. */
    readonly day: boolean;
}

// A pause this long starts a run anew, so a time stands over what came back to after it.
const PAUSE_MS = 10 * 60_000;
const dayOf = (at: number): string => new Date(at).toDateString();

/** Whose run each message is in, and where a day turns. */
export const placed = (messages: readonly Message[]): readonly Placed[] =>
    messages.map((message, index) => {
        const [before, after] = [messages[index - 1], messages[index + 1]];
        const breaks = (a: Message, b: Message): boolean => a.from !== b.from || dayOf(a.at) !== dayOf(b.at) || b.at - a.at > PAUSE_MS;
        return {
            message,
            day: before === undefined ? dayOf(message.at) !== dayOf(Date.now()) : dayOf(before.at) !== dayOf(message.at),
            opens: before === undefined || breaks(before, message),
            ends: after === undefined || breaks(message, after),
        };
    });
