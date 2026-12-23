import { inject, type InjectionKey, provide } from "vue";
import { useMessagesApi } from "../messagesApi";

// A CONVERSATION'S FILES WHOLE, READ ONCE. A picture over the whole window, a sound, a file's first lines, its hover and its
// whole text are all the same bytes, and the daemon is asked for them once: the conversation keeps what it read while it is
// open, up to a budget past which the ones read longest ago are let go (and read again if asked for). What the timeline
// draws of a picture is a smaller one, kept apart (messageStills.ts).

export interface MessageBytes {
    readonly read: (message: string, name: string) => Promise<Blob>;
}

const BUDGET = 64 * 1024 * 1024;

export const keepBytes = (fetch: MessageBytes[`read`], budget = BUDGET): MessageBytes => {
    // Oldest use first: a file read again is put back at the end.
    const kept = new Map<string, { readonly blob: Promise<Blob>; size: number }>();
    const trim = (): void => {
        let held = [...kept.values()].reduce((sum, each) => sum + each.size, 0);
        for (const [key, each] of kept) {
            if (held <= budget || kept.size === 1) {
                return;
            }
            kept.delete(key);
            held -= each.size;
        }
    };
    return {
        read: (message, name) => {
            const key = `${message}/${name}`;
            const known = kept.get(key);
            kept.delete(key);
            const entry = known ?? { blob: fetch(message, name), size: 0 };
            kept.set(key, entry);
            if (known === undefined) {
                entry.blob.then(
                    (blob) => {
                        entry.size = blob.size;
                        trim();
                    },
                    // A read that failed is not kept: the next one to ask tries again, and hears for itself why.
                    () => kept.get(key) === entry && kept.delete(key),
                );
            }
            return entry.blob;
        },
    };
};

const MESSAGE_BYTES: InjectionKey<MessageBytes> = Symbol(`message-bytes`);

/** Called by the conversation, for everything drawn in it. */
export const provideMessageBytes = (): void => provide(MESSAGE_BYTES, keepBytes(useMessagesApi().file));

/** The conversation's kept files; a message drawn outside one reads them itself. */
export const useMessageBytes = (): MessageBytes => {
    const api = useMessagesApi();
    return inject(MESSAGE_BYTES, () => keepBytes(api.file), true);
};

// How long a saved file's address is held after the press: the browser reads it a moment later.
const HOLD_MS = 10_000;

/** Saves bytes already here under their own name. */
export const saveBlob = (blob: Blob, name: string): void => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement(`a`);
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), HOLD_MS);
};
