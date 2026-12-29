import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { chunkMessage } from "./chunks.js";
import type { DaemonClient } from "./daemon.js";
import { PartlyPosted, postFailureOf } from "./post-failure.js";
import { type PostOrKeep, postOrKeep } from "./post-or-keep.js";

// What every chat gateway does the same way once it has decided a message is for us: deliver a message outside a turn
// in chunks, and paint a turn's reply back into the chat. Each platform still decides what "for us" means.

// Recent delivery keys a listener remembers to drop a redelivered or shared-room duplicate; a restart forgets them,
// at worst one duplicate wake.
export const RECENT_KEYS_MAX = 500;
// Prior messages handed to the model with a mention (Discord's own fetch caps at 100).
export const HISTORY_LIMIT = 20;
// How long a "typing…" indicator may be held for one turn, so a stalled turn can't leak it forever.
export const TYPING_MAX_MS = 300_000;

// Posts `text` through the first target that takes it, at most `max` characters per message, cut where chunkMessage cuts
// (a paragraph or line when one is near, a code block closed and reopened across the cut). A target that fails before
// its first chunk lands is passed over for the next, unless that chunk may have arrived; once a chunk landed, a failure is
// thrown instead (PartlyPosted), so a partial spill is never posted twice. Returns what each chunk's send returned, in order. With no target, throws `none()`; when
// every target failed, the last failure.
export const deliverChunked = async <TTarget, TSent>(
    targets: Iterable<TTarget>,
    send: (target: TTarget, chunk: string) => Promise<TSent>,
    text: string,
    max: number,
    none: () => Error,
): Promise<TSent[]> => {
    let failure: unknown;
    let tried = false;
    for (const target of targets) {
        tried = true;
        const sent: TSent[] = [];
        try {
            for (const chunk of chunkMessage(text, max)) {
                sent.push(await send(target, chunk));
            }
            return sent;
        } catch (error) {
            if (sent.length > 0) {
                throw new PartlyPosted(error);
            }
            if (postFailureOf(error) === "unconfirmed") {
                throw error;
            }
            failure = error;
        }
    }
    throw tried ? failure : none();
};

// What cannot be sent then is kept for the daemon's outbox (post-or-keep.ts).
export interface ReplyOptions extends PostOrKeep {
    // Where the reply goes: sent whole once the turn ends, for a chat that flags rapid edits as automation (WhatsApp).
    readonly surface: { readonly send: (text: string) => Promise<void> };
    // The platform's one-message ceiling; a longer reply spills into a follow-up, cut where chunkMessage cuts.
    readonly maxChars: number;
    // Runs once the turn(s) ended or the stream broke: retire the typing indicator or acknowledgement.
    readonly settle?: () => void | Promise<void>;
}

// Dispatches a message that addressed us and sends every matched automation's answer back into the chat once its turn
// ends, each automation's text kept apart so two answers to one mention never share a message. A turn that fails says so
// at once, in the daemon's own words, marked as the system speaking.
export const paintReply = async (daemon: Pick<DaemonClient<unknown>, "dispatchStreaming">, payload: ListenerMessage, options: ReplyOptions): Promise<void> => {
    const { surface, maxChars } = options;
    const written = new Map<string, string>();
    // One text at a time, so what is kept is kept in the order it was said.
    let sending: Promise<unknown> = Promise.resolve();
    const send = (chunks: readonly string[]): void => {
        sending = sending.then(() => postOrKeep(chunks, surface.send, options));
    };
    try {
        await daemon.dispatchStreaming(payload, ({ automationId, delta, failed, end }) => {
            if (delta !== undefined) {
                written.set(automationId, (written.get(automationId) ?? "") + delta);
            }
            if (failed !== undefined) {
                send([`⚠️ ${failed}`.slice(0, maxChars)]);
            }
            if (end === true) {
                send(chunkMessage(written.get(automationId) ?? "", maxChars));
                written.delete(automationId);
            }
        });
    } finally {
        await sending;
        await options.settle?.();
    }
};
