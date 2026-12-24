import { computed, getCurrentInstance, provide, type Ref, watch } from "vue";
import { useFoundInChat } from "../../transcript/foundInChat";
import { TRANSCRIPT_HOLD, useStickToBottom } from "../../transcript/useStickToBottom";
import { useTranscriptWarmup } from "../../transcript/useTranscriptWarmup";
import { TRANSCRIPT_PARKED } from "./paneWindow";

// Where the pane's scroller stands: at the newest message whenever another transcript comes on screen or a strip that
// withheld its turns shows them, then following new rows unless the reader scrolled up; and the idle-time
// passes after a transcript lands whole, so the scrollbar's height is honest.

export interface PaneScrollHost {
    readonly scroller: Ref<HTMLElement | null>;
    readonly content: Ref<HTMLElement | null>;
    readonly conversationId: () => string;
    // The turns are withheld (the quick bar's strip); a scroller that has just gained them sits at the oldest words.
    readonly bare: () => boolean | undefined;
    readonly messageCount: () => number;
    readonly streaming: Readonly<Ref<boolean>>;
    // Sizes the box, since the chat now on screen may hold another draft.
    readonly grow: () => void;
}

export const usePaneScroll = (pane: PaneScrollHost) => {
    const { pin, follow, leave, hold, parked } = useStickToBottom(pane.scroller, pane.content);
    // The row window (paneWindow.ts, in the turns below) takes rows above it down only while the reader is here, and a
    // fold the reader presses in them holds its place through this scroller. A host that is no component (a test's
    // scope) has no turns below it to tell.
    if (getCurrentInstance() !== null) {
        provide(TRANSCRIPT_PARKED, parked);
        provide(TRANSCRIPT_HOLD, hold);
    }
    useTranscriptWarmup({
        scroller: pane.scroller,
        content: pane.content,
        conversationId: computed(pane.conversationId),
        messageCount: computed(pane.messageCount),
        streaming: pane.streaming,
    });
    // Post-flush, both: the transcript now on screen has to be in the DOM to be scrolled to.
    watch(
        pane.conversationId,
        () => {
            pin();
            pane.grow();
        },
        { flush: `post` },
    );
    watch(
        pane.bare,
        (withheld) => {
            if (withheld !== true) {
                pin();
                pane.grow();
            }
        },
        { flush: `post` },
    );
    // On length and streaming rather than on resize observations, which the browser can coalesce past the layout that
    // produced them.
    watch([pane.messageCount, pane.streaming], follow, { flush: `post` });
    // After the watches above, so a chat opened from a search has gone to its newest message before it goes to what was found.
    useFoundInChat({ scroller: pane.scroller, content: pane.content, conversationId: pane.conversationId, leave });
    return { pin };
};
