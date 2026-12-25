import { embedded, nativeAsks, tellNative } from "../../../../app/environments/nativeApp";
import { openConversation, startAgent } from "../../../../models/fleet/agentActions";

// A file handed to an agent from the phone's Files: a new conversation with the file named in its box and nothing sent, so
// the reader says what they want of it. In the Android app the box is the app's own New agent sheet.

/** Whether this window has a box to put the file in: not an app build from before it took words from a page. */
export const canAskAboutFile = (): boolean => !embedded() || nativeAsks();

export const askAboutFile = (path: string): void => {
    // The composer's own form of a mentioned file (features/chat useMentions.ts `fileMention`), its trailing space ending it.
    const words = `@${path} `;
    if (tellNative({ kind: `ask`, text: words })) {
        return;
    }
    const conversation = openConversation(startAgent());
    if (conversation !== undefined && conversation.draft.value.trim() === ``) {
        conversation.draft.value = words;
    }
};
