import { shallowRef } from "vue";

// WHAT THE READER WAS LOOKING FOR WHEN THEY OPENED A CHAT (2026-12-24). A chat opened off a filtered board used to open at
// its newest message like any other, so the reader who had just found a conversation by its words searched it again by hand.
// The board says here which chat it opened and for what; that chat's pane goes to the words and lights them
// (features/chat/transcript/foundInChat.ts). One at a time, this window's own, and over with the query.

export interface LookedFor {
    readonly conversationId: string;
    // As the filter reads them: folded unless `matchCase`.
    readonly words: string;
    readonly matchCase: boolean;
    // The line the board quoted under the card, where it found the words in what was said; without one (the title held them)
    // the words are lit and the chat still opens at its newest message.
    readonly quote?: string | undefined;
}

export const lookedFor = shallowRef<LookedFor | undefined>(undefined);
