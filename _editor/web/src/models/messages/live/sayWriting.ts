import { S2S_TYPING_EVERY_MS } from "@intentic/sandbox-contract/schemas/s2s";
import { onScopeDispose } from "vue";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useMessagesApi } from "../messagesApi";

// TELLING A CONTACT THE READER IS WRITING TO IT, while they are: said as they start and again every few seconds they go on
// (the far side forgets it by itself), and once that they stopped: the box emptied, left, or untouched for a while. A
// message sent says it for them. Nothing here is waited for or told when it fails: it is worth nothing a moment later.

// Untouched this long, what is in the box is a draft rather than writing.
const PAUSED_MS = 5_000;

export const useSayWriting = (contact: string) => {
    const api = useMessagesApi();
    let saidAt: number | undefined;
    let pause: ReturnType<typeof setTimeout> | undefined;

    const say = (on: boolean): void => {
        // allow(silent-catch): a contact not told is a contact that sees no dots, which nobody here needs to hear.
        void api.tellTyping(contact, on).catch(() => undefined);
    };
    const forget = (): void => {
        clearTimeout(pause);
        saidAt = undefined;
    };
    const stopped = (): void => {
        const told = saidAt !== undefined;
        forget();
        if (told) {
            say(false);
        }
    };
    /** A key changed what is in the box, which now holds `words`. */
    const wrote = (words: string): void => {
        if (!supportsRoute(`messages.tellTyping`)) {
            return;
        }
        if (words.trim() === ``) {
            stopped();
            return;
        }
        clearTimeout(pause);
        pause = setTimeout(stopped, PAUSED_MS);
        const now = Date.now();
        if (saidAt === undefined || now - saidAt >= S2S_TYPING_EVERY_MS) {
            saidAt = now;
            say(true);
        }
    };
    onScopeDispose(stopped);
    return { wrote, stopped, /** What was written went, which ends the writing over there by itself. */ sent: forget };
};
