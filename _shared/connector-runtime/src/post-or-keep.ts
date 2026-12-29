import type { ReplyPlace, UnsentReplies } from "./durable/unsent-replies.js";
import { postFailureOf } from "./post-failure.js";

export interface PostOrKeep {
    readonly place: ReplyPlace;
    readonly unsent: UnsentReplies;
    // Every failed post, and text that could not be kept.
    readonly onError: (error: unknown) => void;
}

// Posts a live answer's messages in order, and answers whether every one was posted or is safely kept. From the first one
// the chat cannot take for now, and while earlier text for it still waits, they are kept by the daemon instead. One that
// may have arrived is never sent again; what comes after it is kept. One the chat refuses ends the answer.
export const postOrKeep = async (chunks: readonly string[], post: (chunk: string, index: number) => Promise<void>, options: PostOrKeep): Promise<boolean> => {
    const { place, unsent, onError } = options;
    const keepFrom = async (index: number): Promise<boolean> => {
        const rest = chunks.slice(index);
        try {
            await unsent.keep(place, rest);
            return true;
        } catch (error) {
            onError(new Error(`${rest.length} unsent message(s) of an answer could not be kept, and are lost`, { cause: error }));
            return false;
        }
    };
    for (const [index, chunk] of chunks.entries()) {
        if (unsent.waiting(place)) {
            return keepFrom(index);
        }
        try {
            await post(chunk, index);
        } catch (error) {
            onError(error);
            // An error that says nothing of the message is no ground to send it twice.
            const failure = postFailureOf(error) ?? "unconfirmed";
            if (failure === "unsent" || failure === "failed") {
                return keepFrom(index);
            }
            if (failure === "unconfirmed") {
                await keepFrom(index + 1);
            }
            return false;
        }
    }
    return true;
};
